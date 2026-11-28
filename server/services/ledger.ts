import crypto from 'node:crypto';
import { assertWritesAllowed, getDb } from '../db.ts';
import { decimalToMinor, getDecimals, minorToDecimal } from '../utils/money.ts';
import { createNotification, recordAudit } from './audit.ts';

export interface PostingInput {
  accountId: string;
  currency: string;
  direction: 'debit' | 'credit';
  amountMinor: bigint;
  balanceBucket: 'available' | 'pending' | 'reserved' | 'locked' | 'settled';
}

export function postDoubleEntryTransaction(params: {
  txType: string;
  reference: string;
  description: string;
  status: 'pending' | 'posted' | 'settled' | 'reversed' | 'failed';
  idempotencyKey?: string;
  authorizedBy: string;
  evidence: Record<string, unknown>;
  postings: PostingInput[];
  applyBalanceMutations?: boolean;
}): { txId: string; duplicate: boolean } {
  assertWritesAllowed();
  const db = getDb();

  if (params.idempotencyKey) {
    const existing = db.prepare('SELECT id FROM ledger_transactions WHERE idempotency_key = ?').get(params.idempotencyKey) as {
      id: string;
    } | undefined;
    if (existing) {
      return { txId: existing.id, duplicate: true };
    }
  }

  // Enforce double-entry invariant: for every currency in the tx, sum(debits) === sum(credits)
  const currencyNets = new Map<string, bigint>();
  for (const p of params.postings) {
    if (p.amountMinor <= 0n) {
      throw new Error(`Posting amount must be positive for account ${p.accountId}`);
    }
    const prev = currencyNets.get(p.currency) ?? 0n;
    currencyNets.set(p.currency, p.direction === 'credit' ? prev + p.amountMinor : prev - p.amountMinor);
  }
  for (const [ccy, net] of currencyNets.entries()) {
    if (net !== 0n) {
      throw new Error(`Double-entry invariant violated for ${ccy}: net imbalance ${net.toString()}`);
    }
  }

  const txId = `tx-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const settledAt = params.status === 'settled' ? now : null;

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`
      INSERT INTO ledger_transactions (id, tx_type, reference, description, status, idempotency_key, evidence_json, authorized_by, created_at, settled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      txId,
      params.txType,
      params.reference,
      params.description,
      params.status,
      params.idempotencyKey ?? null,
      JSON.stringify(params.evidence),
      params.authorizedBy,
      now,
      settledAt
    );

    const insertPosting = db.prepare(`
      INSERT INTO ledger_postings (id, tx_id, account_id, currency, direction, amount_minor, balance_bucket, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const applyMutations = params.applyBalanceMutations !== false;

    for (const p of params.postings) {
      insertPosting.run(
        `pst-${crypto.randomUUID().slice(0, 12)}`,
        txId,
        p.accountId,
        p.currency,
        p.direction,
        p.amountMinor.toString(),
        p.balanceBucket,
        params.status,
        now
      );

      if (applyMutations) {
        const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(p.accountId) as {
          id: string;
          kind: string;
          available_minor: string;
          pending_minor: string;
          reserved_minor: string;
          locked_minor: string;
          settled_minor: string;
        } | undefined;
        if (!acc) throw new Error(`Account not found: ${p.accountId}`);

        const bucketCol = `${p.balanceBucket}_minor` as
          | 'available_minor'
          | 'pending_minor'
          | 'reserved_minor'
          | 'locked_minor'
          | 'settled_minor';

        const currentVal = BigInt(acc[bucketCol]);
        const nextVal = p.direction === 'credit' ? currentVal + p.amountMinor : currentVal - p.amountMinor;

        // Enforce non-negative balances on user-owned accounts (system_contra accounts represent external offset)
        if (acc.kind !== 'system_contra' && nextVal < 0n) {
          throw new Error(`Insufficient ${p.balanceBucket} balance in ${p.accountId}`);
        }

        db.prepare(`UPDATE accounts SET ${bucketCol} = ?, last_reconciled_at = ? WHERE id = ?`).run(
          nextVal.toString(),
          now,
          p.accountId
        );

        // Mirror settled status on available settled funds when depositing directly to settled
        if (p.balanceBucket === 'available' && params.status === 'settled') {
          const curSettled = BigInt(acc.settled_minor);
          const nextSettled = p.direction === 'credit' ? curSettled + p.amountMinor : curSettled - p.amountMinor;
          if (acc.kind === 'system_contra' || nextSettled >= 0n) {
            db.prepare('UPDATE accounts SET settled_minor = ? WHERE id = ?').run(nextSettled.toString(), p.accountId);
          }
        }
      }
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  recordAudit({
    actor: params.authorizedBy,
    action: `LEDGER_${params.txType.toUpperCase()}`,
    entityType: 'ledger_transaction',
    entityId: txId,
    evidenceCategory: 'internal_ledger',
    detail: { reference: params.reference, status: params.status, postingCount: params.postings.length },
  });

  return { txId, duplicate: false };
}

export function fundAccountCapital(params: {
  accountId: string;
  amountDecimal: string;
  reference?: string;
  actor: string;
  idempotencyKey?: string;
}) {
  const db = getDb();
  const acc = db.prepare('SELECT * FROM accounts WHERE id = ? AND kind != ?').get(params.accountId, 'system_contra') as {
    id: string;
    currency: string;
    decimals: number;
    name: string;
  } | undefined;
  if (!acc) throw new Error('Target account not found');

  const amountMinor = decimalToMinor(params.amountDecimal, acc.decimals);
  if (amountMinor <= 0n) throw new Error('Deposit amount must be greater than zero');

  const contraId = `sys-${acc.currency.toLowerCase()}`;
  const ref = params.reference?.trim() || `DEP-${Date.now()}`;

  const result = postDoubleEntryTransaction({
    txType: 'capital_deposit',
    reference: ref,
    description: `Verified capital funding into ${acc.name} (${acc.currency})`,
    status: 'settled',
    idempotencyKey: params.idempotencyKey,
    authorizedBy: params.actor,
    evidence: { rail: 'verified_capital_funding', source: 'principal_deposit', currency: acc.currency },
    postings: [
      { accountId: contraId, currency: acc.currency, direction: 'debit', amountMinor, balanceBucket: 'available' },
      { accountId: acc.id, currency: acc.currency, direction: 'credit', amountMinor, balanceBucket: 'available' },
    ],
  });

  if (!result.duplicate) {
    createNotification({
      category: 'deposit',
      severity: 'success',
      title: `${acc.currency} Account Funded`,
      message: `Credited ${minorToDecimal(amountMinor, acc.decimals)} ${acc.currency} to ${acc.name} (${ref}).`,
      relatedId: result.txId,
    });
  }

  return result;
}

export function transferInternalAccounts(params: {
  sourceAccountId: string;
  destAccountId: string;
  amountDecimal: string;
  note?: string;
  actor: string;
  idempotencyKey?: string;
}) {
  const db = getDb();
  const src = db.prepare('SELECT * FROM accounts WHERE id = ?').get(params.sourceAccountId) as {
    id: string;
    currency: string;
    decimals: number;
    name: string;
  } | undefined;
  const dst = db.prepare('SELECT * FROM accounts WHERE id = ?').get(params.destAccountId) as {
    id: string;
    currency: string;
    decimals: number;
    name: string;
  } | undefined;
  if (!src || !dst) throw new Error('Account not found');
  if (src.currency !== dst.currency) throw new Error('Internal transfers require matching currencies; use FX Convert for cross-currency.');
  if (src.id === dst.id) throw new Error('Source and destination accounts must differ.');

  const amountMinor = decimalToMinor(params.amountDecimal, src.decimals);
  return postDoubleEntryTransaction({
    txType: 'internal_transfer',
    reference: `INT-${Date.now()}`,
    description: params.note || `Internal transfer ${src.name} → ${dst.name}`,
    status: 'settled',
    idempotencyKey: params.idempotencyKey,
    authorizedBy: params.actor,
    evidence: { internal: true },
    postings: [
      { accountId: src.id, currency: src.currency, direction: 'debit', amountMinor, balanceBucket: 'available' },
      { accountId: dst.id, currency: dst.currency, direction: 'credit', amountMinor, balanceBucket: 'available' },
    ],
  });
}

export function reverseLedgerTransaction(params: { txId: string; reason: string; actor: string }) {
  assertWritesAllowed();
  const db = getDb();
  const orig = db.prepare('SELECT * FROM ledger_transactions WHERE id = ?').get(params.txId) as {
    id: string;
    reference: string;
    status: string;
    reversed_tx_id: string | null;
  } | undefined;
  if (!orig) throw new Error('Original transaction not found');
  if (orig.status === 'reversed' || orig.reversed_tx_id) throw new Error('Transaction is already reversed');

  const postings = db.prepare('SELECT * FROM ledger_postings WHERE tx_id = ?').all(params.txId) as Array<{
    account_id: string;
    currency: string;
    direction: 'debit' | 'credit';
    amount_minor: string;
    balance_bucket: 'available' | 'pending' | 'reserved' | 'locked' | 'settled';
  }>;

  const inversePostings: PostingInput[] = postings.map((p) => ({
    accountId: p.account_id,
    currency: p.currency,
    direction: p.direction === 'credit' ? 'debit' : 'credit',
    amountMinor: BigInt(p.amount_minor),
    balanceBucket: p.balance_bucket,
  }));

  const rev = postDoubleEntryTransaction({
    txType: 'linked_reversal',
    reference: `REV-${orig.reference}`,
    description: `Linked reversal of ${orig.id}: ${params.reason}`,
    status: 'settled',
    idempotencyKey: `rev-${orig.id}`,
    authorizedBy: params.actor,
    evidence: { reversedTxId: orig.id, reason: params.reason },
    postings: inversePostings,
  });

  db.prepare('UPDATE ledger_transactions SET status = ?, reversed_tx_id = ?, reversal_reason = ? WHERE id = ?').run(
    'reversed',
    rev.txId,
    params.reason,
    orig.id
  );

  createNotification({
    category: 'ledger',
    severity: 'warning',
    title: 'Ledger Reversal Recorded',
    message: `Transaction ${orig.reference} reversed via linked entry ${rev.txId}.`,
    relatedId: rev.txId,
  });

  return rev;
}

export function verifyLedgerInvariants() {
  const db = getDb();
  const postings = db.prepare('SELECT currency, direction, amount_minor FROM ledger_postings').all() as Array<{
    currency: string;
    direction: string;
    amount_minor: string;
  }>;

  const sums = new Map<string, { debits: bigint; credits: bigint }>();
  for (const p of postings) {
    const entry = sums.get(p.currency) || { debits: 0n, credits: 0n };
    const amt = BigInt(p.amount_minor);
    if (p.direction === 'debit') entry.debits += amt;
    else entry.credits += amt;
    sums.set(p.currency, entry);
  }

  const byCurrency = Array.from(sums.entries()).map(([currency, s]) => {
    const dec = getDecimals(currency);
    return {
      currency,
      totalDebits: minorToDecimal(s.debits, dec),
      totalCredits: minorToDecimal(s.credits, dec),
      balanced: s.debits === s.credits,
    };
  });

  return {
    allBalanced: byCurrency.every((c) => c.balanced),
    totalPostings: postings.length,
    byCurrency,
    checkedAt: new Date().toISOString(),
  };
}
