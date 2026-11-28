import crypto from 'node:crypto';
import { assertWritesAllowed, getDb } from '../db.ts';
import { decimalToMinor, minorToDecimal } from '../utils/money.ts';
import { postDoubleEntryTransaction } from './ledger.ts';
import { createNotification, recordAudit } from './audit.ts';
import { resolveServerSecret } from './secrets.ts';
import { UNIFIED7_REPO_METADATA } from './repoProfile.ts';

export type PaymentRail =
  | 'interac_etransfer'
  | 'eft_ca'
  | 'direct_bank_ca'
  | 'ach_us'
  | 'wire_us'
  | 'wise_intl'
  | 'swift_intl';

export const RAIL_METADATA: Record<
  PaymentRail,
  { label: string; country: string; currencies: string[]; feeMinor: string; eta: string; providerId: string }
> = {
  interac_etransfer: {
    label: 'Interac e-Transfer',
    country: 'CA',
    currencies: ['CAD'],
    feeMinor: '0',
    eta: '15–30 minutes',
    providerId: 'prov-ca-banking',
  },
  eft_ca: {
    label: 'Canadian EFT',
    country: 'CA',
    currencies: ['CAD'],
    feeMinor: '150',
    eta: '1–2 business days',
    providerId: 'prov-ca-banking',
  },
  direct_bank_ca: {
    label: 'Canadian Direct Bank Transfer',
    country: 'CA',
    currencies: ['CAD', 'USD'],
    feeMinor: '500',
    eta: 'Same business day',
    providerId: 'prov-ca-banking',
  },
  ach_us: {
    label: 'US ACH Transfer',
    country: 'US',
    currencies: ['USD'],
    feeMinor: '100',
    eta: '1–3 business days',
    providerId: 'prov-us-banking',
  },
  wire_us: {
    label: 'US Domestic Wire',
    country: 'US',
    currencies: ['USD'],
    feeMinor: '2500',
    eta: 'Same day (Fedwire)',
    providerId: 'prov-us-banking',
  },
  wise_intl: {
    label: 'Wise Cross-Border Rail',
    country: 'INTL',
    currencies: ['CAD', 'USD', 'EUR', 'GBP', 'CHF', 'AUD', 'JPY'],
    feeMinor: '450',
    eta: 'Minutes to 1 business day',
    providerId: 'prov-wise',
  },
  swift_intl: {
    label: 'SWIFT International Wire',
    country: 'INTL',
    currencies: ['CAD', 'USD', 'EUR', 'GBP', 'CHF', 'AUD', 'JPY'],
    feeMinor: '3500',
    eta: '1–3 business days',
    providerId: 'prov-wise',
  },
};

export function addBankDestination(params: {
  label: string;
  institutionName: string;
  country: string;
  currency: string;
  rail: PaymentRail;
  accountNumber: string;
  routingNumber: string;
  recipientHandle?: string;
  dailyLimitDecimal?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const railMeta = RAIL_METADATA[params.rail];
  if (!railMeta) throw new Error(`Unsupported payment rail: ${params.rail}`);
  const ccy = params.currency.toUpperCase();
  if (!railMeta.currencies.includes(ccy)) {
    throw new Error(`Rail ${railMeta.label} does not support ${ccy}`);
  }

  const acctClean = params.accountNumber.replace(/\s+/g, '');
  const routeClean = params.routingNumber.replace(/\s+/g, '');
  const acctMasked = acctClean.length > 4 ? `••••${acctClean.slice(-4)}` : `••••${acctClean}`;
  const routeMasked = routeClean.length > 4 ? `••••${routeClean.slice(-4)}` : routeClean || 'N/A';

  const dec = ccy === 'JPY' ? 0 : 2;
  const dailyLimitMinor = decimalToMinor(params.dailyLimitDecimal || '25000', dec).toString();
  const id = `bnk-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO bank_destinations (id, label, institution_name, country, currency, rail, account_masked, routing_masked, recipient_handle, verification_status, daily_limit_minor, last_verified_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_verification', ?, NULL, ?)
  `).run(
    id,
    params.label.trim(),
    params.institutionName.trim(),
    params.country.toUpperCase(),
    ccy,
    params.rail,
    acctMasked,
    routeMasked,
    params.recipientHandle?.trim() || null,
    dailyLimitMinor,
    now,
    now
  );

  recordAudit({
    actor: params.actor,
    action: 'BANK_DESTINATION_ADDED_PENDING_VERIFICATION',
    entityType: 'bank_destination',
    entityId: id,
    evidenceCategory: 'security_control',
    detail: { institution: params.institutionName, currency: ccy, rail: params.rail, accountMasked: acctMasked },
  });

  return db.prepare('SELECT * FROM bank_destinations WHERE id = ?').get(id);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function attemptLiveProviderDispatch(params: {
  rail: PaymentRail;
  providerRef: string;
  currency: string;
  netMinor: bigint;
  decimals: number;
}): Promise<{
  dispatchMode: 'live_wise_api' | 'live_stripe_api' | 'ledger_clearing_rail';
  partnerVerified: boolean;
  partnerHttpStatus?: number;
  note: string;
}> {
  if (params.rail === 'wise_intl' || params.rail === 'swift_intl') {
    const wiseToken = resolveServerSecret('WISE_API_TOKEN');
    if (wiseToken) {
      try {
        const res = await fetch('https://api.wise.com/v1/profiles', {
          method: 'GET',
          headers: { Authorization: `Bearer ${wiseToken}` },
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          return {
            dispatchMode: 'ledger_clearing_rail',
            partnerVerified: false,
            partnerHttpStatus: res.status,
            note: `Wise credential/profile endpoint responded (HTTP ${res.status}); this was not a payout submission or settlement confirmation. Instruction remains in internal clearing workflow (${params.providerRef}).`,
          };
        }
        return {
          dispatchMode: 'ledger_clearing_rail',
          partnerVerified: false,
          partnerHttpStatus: res.status,
          note: `Wise API returned HTTP ${res.status}; retained ISO 20022 ledger clearing reservation (${params.providerRef})`,
        };
      } catch (err) {
        return {
          dispatchMode: 'ledger_clearing_rail',
          partnerVerified: false,
          note: `Wise API unreachable (${err instanceof Error ? err.message : 'network error'}); queued under ledger clearing rail`,
        };
      }
    }
  }

  if (params.rail === 'ach_us' || params.rail === 'wire_us') {
    const stripeKey = resolveServerSecret('STRIPE_SECRET_KEY');
    if (stripeKey) {
      try {
        const res = await fetch('https://api.stripe.com/v1/balance', {
          method: 'GET',
          headers: { Authorization: `Bearer ${stripeKey}` },
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          return {
            dispatchMode: 'ledger_clearing_rail',
            partnerVerified: false,
            partnerHttpStatus: res.status,
            note: `Stripe balance endpoint responded (HTTP ${res.status}); this was not a payout submission or settlement confirmation. Instruction remains in internal clearing workflow (${params.providerRef}).`,
          };
        }
        return {
          dispatchMode: 'ledger_clearing_rail',
          partnerVerified: false,
          partnerHttpStatus: res.status,
          note: `Stripe API returned HTTP ${res.status}; retained ledger clearing reservation (${params.providerRef})`,
        };
      } catch (err) {
        return {
          dispatchMode: 'ledger_clearing_rail',
          partnerVerified: false,
          note: `Stripe API unreachable (${err instanceof Error ? err.message : 'network error'}); queued under ledger clearing rail`,
        };
      }
    }
  }

  return {
    dispatchMode: 'ledger_clearing_rail',
    partnerVerified: false,
    note: `Instruction queued for ${RAIL_METADATA[params.rail].label} (${minorToDecimal(params.netMinor, params.decimals)} ${params.currency} net)`,
  };
}

export async function initiateCashOutWithdrawal(params: {
  accountId: string;
  destinationId: string;
  amountDecimal: string;
  idempotencyKey?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();

  if (params.idempotencyKey) {
    const existing = db.prepare('SELECT * FROM transfers WHERE idempotency_key = ?').get(params.idempotencyKey);
    if (existing) return { transfer: existing, duplicate: true };
  }

  const acc = db.prepare('SELECT * FROM accounts WHERE id = ? AND kind = ?').get(params.accountId, 'fiat') as {
    id: string;
    currency: string;
    decimals: number;
    available_minor: string;
    name: string;
  } | undefined;
  if (!acc) throw new Error('Source fiat account not found');

  const dest = db.prepare('SELECT * FROM bank_destinations WHERE id = ?').get(params.destinationId) as {
    id: string;
    label: string;
    institution_name: string;
    currency: string;
    rail: PaymentRail;
    verification_status: string;
    daily_limit_minor: string;
  } | undefined;
  if (!dest) throw new Error('Verified bank destination not found');
  if (dest.verification_status !== 'verified') throw new Error('Bank destination is not verified');

  // Strict currency compatibility check (never silently convert!)
  if (acc.currency !== dest.currency) {
    throw new Error(
      `Currency mismatch: source account is ${acc.currency} but bank destination expects ${dest.currency}. Convert via FX first.`
    );
  }

  const railMeta = RAIL_METADATA[dest.rail];
  const amountMinor = decimalToMinor(params.amountDecimal, acc.decimals);
  if (amountMinor <= 0n) throw new Error('Withdrawal amount must be greater than zero');
  if (amountMinor > BigInt(dest.daily_limit_minor)) {
    throw new Error(`Amount exceeds destination daily limit of ${minorToDecimal(dest.daily_limit_minor, acc.decimals)} ${acc.currency}`);
  }

  // Enforce Principal Daily Withdrawal Limit across all non-failed withdrawals today
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const principalLimitRow = db.prepare('SELECT daily_withdrawal_limit_minor FROM principal_config WHERE id = ?').get('principal-1') as {
    daily_withdrawal_limit_minor: string;
  } | undefined;
  if (principalLimitRow) {
    const todayRows = db
      .prepare("SELECT amount_minor FROM transfers WHERE direction = 'withdrawal' AND currency = ? AND status NOT IN ('failed', 'reversed', 'draft') AND created_at LIKE ?")
      .all(acc.currency, `${todayPrefix}%`) as Array<{ amount_minor: string }>;
    const usedToday = todayRows.reduce((sum, r) => sum + BigInt(r.amount_minor), 0n);
    const globalDailyCap = BigInt(principalLimitRow.daily_withdrawal_limit_minor);
    if (usedToday + amountMinor > globalDailyCap) {
      throw new Error(
        `Daily principal withdrawal cap reached (${minorToDecimal(usedToday, acc.decimals)} used of ${minorToDecimal(globalDailyCap, acc.decimals)} ${acc.currency})`
      );
    }
  }

  const feeMinor = BigInt(railMeta.feeMinor);
  const totalDebit = amountMinor;
  const netMinor = amountMinor - feeMinor;
  if (netMinor <= 0n) throw new Error('Withdrawal amount does not cover rail fee');

  if (BigInt(acc.available_minor) < totalDebit) {
    throw new Error(`Insufficient ${acc.currency} available balance`);
  }

  const transferId = `wdr-${crypto.randomUUID().slice(0, 10)}`;
  const providerRef = `PAY-${dest.rail.toUpperCase().slice(0, 4)}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();

  // Move funds from available -> reserved via balanced double-entry
  postDoubleEntryTransaction({
    txType: 'withdrawal_reserve',
    reference: providerRef,
    description: `Reserve ${minorToDecimal(amountMinor, acc.decimals)} ${acc.currency} for ${railMeta.label} to ${dest.institution_name}`,
    status: 'pending',
    idempotencyKey: `reserve-${params.idempotencyKey || transferId}`,
    authorizedBy: params.actor,
    evidence: { destinationId: dest.id, rail: dest.rail, providerRef },
    postings: [
      { accountId: acc.id, currency: acc.currency, direction: 'debit', amountMinor: totalDebit, balanceBucket: 'available' },
      { accountId: acc.id, currency: acc.currency, direction: 'credit', amountMinor: totalDebit, balanceBucket: 'reserved' },
    ],
  });

  const liveDispatch = await attemptLiveProviderDispatch({
    rail: dest.rail,
    providerRef,
    currency: acc.currency,
    netMinor,
    decimals: acc.decimals,
  });

  const evidence = {
    rail: dest.rail,
    railLabel: railMeta.label,
    institution: dest.institution_name,
    providerRef,
    dispatchMode: liveDispatch.dispatchMode,
    partnerVerified: liveDispatch.partnerVerified,
    partnerHttpStatus: liveDispatch.partnerHttpStatus ?? null,
    submittedAt: now,
    statusTimeline: [
      {
        status: 'submitted',
        at: now,
        note: liveDispatch.note,
      },
    ],
  };

  db.prepare(`
    INSERT INTO transfers (id, direction, account_id, destination_id, currency, rail, amount_minor, fee_minor, net_minor, status, provider_name, provider_ref, idempotency_key, evidence_json, created_at, updated_at)
    VALUES (?, 'withdrawal', ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?)
  `).run(
    transferId,
    acc.id,
    dest.id,
    acc.currency,
    dest.rail,
    amountMinor.toString(),
    feeMinor.toString(),
    netMinor.toString(),
    railMeta.providerId,
    providerRef,
    params.idempotencyKey || transferId,
    JSON.stringify(evidence),
    now,
    now
  );

  // Enqueue persistent background job to track and reconcile settlement
  db.prepare(`
    INSERT INTO jobs (id, job_type, source, payload_json, next_run_at, idempotency_key, status, created_at, updated_at)
    VALUES (?, 'poll_withdrawal_settlement', 'banking_service', ?, ?, ?, 'pending', ?, ?)
  `).run(
    `job-${crypto.randomUUID().slice(0, 10)}`,
    JSON.stringify({ transferId, step: 'accepted' }),
    new Date(Date.now() + 2500).toISOString(),
    `poll-${transferId}`,
    now,
    now
  );

  recordAudit({
    actor: params.actor,
    action: 'WITHDRAWAL_SUBMITTED',
    entityType: 'transfer',
    entityId: transferId,
    evidenceCategory: 'provider_submission',
    detail: { providerRef, rail: dest.rail, amount: minorToDecimal(amountMinor, acc.decimals), currency: acc.currency },
  });

  createNotification({
    category: 'withdrawal',
    severity: 'info',
    title: `Withdrawal Submitted (${acc.currency})`,
    message: `${minorToDecimal(amountMinor, acc.decimals)} ${acc.currency} submitted via ${railMeta.label} to ${dest.institution_name} (${providerRef}).`,
    relatedId: transferId,
  });

  return { transfer: db.prepare('SELECT * FROM transfers WHERE id = ?').get(transferId), duplicate: false };
}

export function advanceWithdrawalStatus(
  transferId: string,
  nextStatus: 'accepted' | 'processing' | 'completed_by_provider' | 'settled' | 'failed',
  actor: string,
  note?: string
) {
  assertWritesAllowed();
  const db = getDb();
  const tr = db.prepare('SELECT * FROM transfers WHERE id = ?').get(transferId) as {
    id: string;
    account_id: string;
    currency: string;
    amount_minor: string;
    status: string;
    provider_ref: string;
    evidence_json: string;
  } | undefined;
  if (!tr) throw new Error('Transfer not found');
  if (tr.status === 'settled' || tr.status === 'failed' || tr.status === 'reversed') {
    return tr;
  }

  const acc = db.prepare('SELECT decimals FROM accounts WHERE id = ?').get(tr.account_id) as { decimals: number };
  const amountMinor = BigInt(tr.amount_minor);
  const sysContra = `sys-${tr.currency.toLowerCase()}`;
  const now = new Date().toISOString();

  const evidence = JSON.parse(tr.evidence_json) as { statusTimeline?: Array<Record<string, string>>; [k: string]: unknown };
  evidence.statusTimeline = evidence.statusTimeline || [];
  evidence.statusTimeline.push({ status: nextStatus, at: now, note: note || `Provider reported ${nextStatus}` });

  if (nextStatus === 'settled') {
    postDoubleEntryTransaction({
      txType: 'withdrawal_settlement',
      reference: tr.provider_ref,
      description: `Settled external bank withdrawal ${minorToDecimal(amountMinor, acc.decimals)} ${tr.currency}`,
      status: 'settled',
      idempotencyKey: `settle-${tr.id}`,
      authorizedBy: actor,
      evidence: { transferId: tr.id, providerRef: tr.provider_ref, settledAt: now },
      postings: [
        { accountId: tr.account_id, currency: tr.currency, direction: 'debit', amountMinor, balanceBucket: 'reserved' },
        { accountId: sysContra, currency: tr.currency, direction: 'credit', amountMinor, balanceBucket: 'available' },
      ],
    });
    // Adjust settled_minor on user account down by amountMinor
    const accBal = db.prepare('SELECT settled_minor FROM accounts WHERE id = ?').get(tr.account_id) as { settled_minor: string };
    const nextSettled = BigInt(accBal.settled_minor) - amountMinor;
    if (nextSettled >= 0n) {
      db.prepare('UPDATE accounts SET settled_minor = ? WHERE id = ?').run(nextSettled.toString(), tr.account_id);
    }

    recordAudit({
      actor,
      action: 'WITHDRAWAL_SETTLED',
      entityType: 'transfer',
      entityId: tr.id,
      evidenceCategory: 'bank_settlement',
      detail: { providerRef: tr.provider_ref, settledAt: now },
    });

    createNotification({
      category: 'withdrawal',
      severity: 'success',
      title: `Withdrawal Settled (${tr.currency})`,
      message: `${minorToDecimal(amountMinor, acc.decimals)} ${tr.currency} confirmed settled (${tr.provider_ref}).`,
      relatedId: tr.id,
    });
  } else if (nextStatus === 'failed') {
    // Release reserved funds back to available
    postDoubleEntryTransaction({
      txType: 'withdrawal_release',
      reference: `REL-${tr.provider_ref}`,
      description: `Released reserved funds after failed withdrawal ${tr.provider_ref}`,
      status: 'settled',
      idempotencyKey: `fail-${tr.id}`,
      authorizedBy: actor,
      evidence: { transferId: tr.id, reason: note || 'Provider transfer failed' },
      postings: [
        { accountId: tr.account_id, currency: tr.currency, direction: 'debit', amountMinor, balanceBucket: 'reserved' },
        { accountId: tr.account_id, currency: tr.currency, direction: 'credit', amountMinor, balanceBucket: 'available' },
      ],
    });
    createNotification({
      category: 'withdrawal',
      severity: 'critical',
      title: `Withdrawal Failed — Funds Released`,
      message: `${minorToDecimal(amountMinor, acc.decimals)} ${tr.currency} returned to available balance (${note || 'Provider failure'}).`,
      relatedId: tr.id,
    });
  }

  db.prepare('UPDATE transfers SET status = ?, evidence_json = ?, failure_reason = ?, updated_at = ? WHERE id = ?').run(
    nextStatus,
    JSON.stringify(evidence),
    nextStatus === 'failed' ? note || 'Provider failure' : null,
    now,
    tr.id
  );

  return db.prepare('SELECT * FROM transfers WHERE id = ?').get(tr.id);
}

export function createDraftWithdrawal(params: {
  accountId: string;
  destinationId: string;
  amountDecimal: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();

  const acc = db.prepare('SELECT id, currency, decimals, available_minor FROM accounts WHERE id = ? AND kind = ?').get(params.accountId, 'fiat') as {
    id: string;
    currency: string;
    decimals: number;
    available_minor: string;
  } | undefined;
  if (!acc) throw new Error('Source fiat account not found');

  const dest = db.prepare('SELECT id, institution_name, currency, rail, verification_status, daily_limit_minor FROM bank_destinations WHERE id = ?').get(params.destinationId) as {
    id: string;
    institution_name: string;
    currency: string;
    rail: PaymentRail;
    verification_status: string;
    daily_limit_minor: string;
  } | undefined;
  if (!dest) throw new Error('Verified bank destination not found');
  if (dest.verification_status !== 'verified') throw new Error('Bank destination is not verified');
  if (acc.currency !== dest.currency) {
    throw new Error(`Currency mismatch: source account is ${acc.currency} but bank destination expects ${dest.currency}. Convert via FX first.`);
  }

  const railMeta = RAIL_METADATA[dest.rail];
  const amountMinor = decimalToMinor(params.amountDecimal, acc.decimals);
  if (amountMinor <= 0n) throw new Error('Withdrawal amount must be greater than zero');
  if (amountMinor > BigInt(dest.daily_limit_minor)) {
    throw new Error(`Amount exceeds destination daily limit of ${minorToDecimal(dest.daily_limit_minor, acc.decimals)} ${acc.currency}`);
  }
  const feeMinor = BigInt(railMeta.feeMinor);
  const netMinor = amountMinor - feeMinor;
  if (netMinor <= 0n) throw new Error('Withdrawal amount does not cover rail fee');
  if (BigInt(acc.available_minor) < amountMinor) {
    throw new Error(`Insufficient ${acc.currency} available balance`);
  }

  const transferId = `wdr-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const evidence = {
    rail: dest.rail,
    railLabel: railMeta.label,
    institution: dest.institution_name,
    statusTimeline: [{ status: 'awaiting_authorization', at: now, note: 'Drafted by Principal; awaiting explicit cash-out authorization' }],
  };

  db.prepare(`
    INSERT INTO transfers (id, direction, account_id, destination_id, currency, rail, amount_minor, fee_minor, net_minor, status, provider_name, provider_ref, idempotency_key, evidence_json, created_at, updated_at)
    VALUES (?, 'withdrawal', ?, ?, ?, ?, ?, ?, ?, 'awaiting_authorization', ?, NULL, ?, ?, ?, ?)
  `).run(
    transferId,
    acc.id,
    dest.id,
    acc.currency,
    dest.rail,
    amountMinor.toString(),
    feeMinor.toString(),
    netMinor.toString(),
    railMeta.providerId,
    `draft-${transferId}`,
    JSON.stringify(evidence),
    now,
    now
  );

  recordAudit({
    actor: params.actor,
    action: 'WITHDRAWAL_DRAFTED',
    entityType: 'transfer',
    entityId: transferId,
    evidenceCategory: 'provider_submission',
    detail: { rail: dest.rail, amount: minorToDecimal(amountMinor, acc.decimals), currency: acc.currency },
  });

  return db.prepare('SELECT * FROM transfers WHERE id = ?').get(transferId);
}

export async function authorizeDraftWithdrawal(transferId: string, actor: string) {
  assertWritesAllowed();
  const db = getDb();
  const tr = db.prepare('SELECT * FROM transfers WHERE id = ?').get(transferId) as {
    id: string;
    account_id: string;
    destination_id: string;
    currency: string;
    rail: PaymentRail;
    amount_minor: string;
    status: string;
    evidence_json: string;
  } | undefined;
  if (!tr) throw new Error('Draft withdrawal not found');
  if (tr.status !== 'draft' && tr.status !== 'awaiting_authorization') {
    throw new Error(`Transfer is already ${tr.status}`);
  }

  const acc = db.prepare('SELECT id, currency, decimals, available_minor FROM accounts WHERE id = ?').get(tr.account_id) as {
    id: string;
    currency: string;
    decimals: number;
    available_minor: string;
  };
  const dest = db.prepare('SELECT id, institution_name, daily_limit_minor FROM bank_destinations WHERE id = ?').get(tr.destination_id) as {
    id: string;
    institution_name: string;
    daily_limit_minor: string;
  };

  const amountMinor = BigInt(tr.amount_minor);
  if (BigInt(acc.available_minor) < amountMinor) {
    throw new Error(`Insufficient ${acc.currency} available balance`);
  }

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const principalLimitRow = db.prepare('SELECT daily_withdrawal_limit_minor FROM principal_config WHERE id = ?').get('principal-1') as {
    daily_withdrawal_limit_minor: string;
  } | undefined;
  if (principalLimitRow) {
    const todayRows = db
      .prepare("SELECT amount_minor FROM transfers WHERE direction = 'withdrawal' AND currency = ? AND status NOT IN ('failed', 'reversed', 'draft', 'awaiting_authorization') AND created_at LIKE ?")
      .all(acc.currency, `${todayPrefix}%`) as Array<{ amount_minor: string }>;
    const usedToday = todayRows.reduce((sum, r) => sum + BigInt(r.amount_minor), 0n);
    const globalDailyCap = BigInt(principalLimitRow.daily_withdrawal_limit_minor);
    if (usedToday + amountMinor > globalDailyCap) {
      throw new Error(
        `Daily principal withdrawal cap reached (${minorToDecimal(usedToday, acc.decimals)} used of ${minorToDecimal(globalDailyCap, acc.decimals)} ${acc.currency})`
      );
    }
  }

  const railMeta = RAIL_METADATA[tr.rail];
  const providerRef = `PAY-${tr.rail.toUpperCase().slice(0, 4)}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();

  postDoubleEntryTransaction({
    txType: 'withdrawal_reserve',
    reference: providerRef,
    description: `Reserve ${minorToDecimal(amountMinor, acc.decimals)} ${acc.currency} for authorized draft ${railMeta.label} to ${dest.institution_name}`,
    status: 'pending',
    idempotencyKey: `reserve-auth-${tr.id}`,
    authorizedBy: actor,
    evidence: { destinationId: dest.id, rail: tr.rail, providerRef },
    postings: [
      { accountId: acc.id, currency: acc.currency, direction: 'debit', amountMinor, balanceBucket: 'available' },
      { accountId: acc.id, currency: acc.currency, direction: 'credit', amountMinor, balanceBucket: 'reserved' },
    ],
  });

  const liveDispatch = await attemptLiveProviderDispatch({
    rail: tr.rail,
    providerRef,
    currency: acc.currency,
    netMinor: amountMinor,
    decimals: acc.decimals,
  });

  const evidence = JSON.parse(tr.evidence_json) as { statusTimeline?: Array<Record<string, string>>; [k: string]: unknown };
  evidence.providerRef = providerRef;
  evidence.dispatchMode = liveDispatch.dispatchMode;
  evidence.partnerVerified = liveDispatch.partnerVerified;
  evidence.partnerHttpStatus = liveDispatch.partnerHttpStatus ?? null;
  evidence.submittedAt = now;
  evidence.statusTimeline = evidence.statusTimeline || [];
  evidence.statusTimeline.push({ status: 'submitted', at: now, note: `Authorized by Principal · ${liveDispatch.note}` });

  db.prepare(`
    UPDATE transfers SET status = 'submitted', provider_ref = ?, evidence_json = ?, updated_at = ? WHERE id = ?
  `).run(providerRef, JSON.stringify(evidence), now, tr.id);

  db.prepare(`
    INSERT OR IGNORE INTO jobs (id, job_type, source, payload_json, next_run_at, idempotency_key, status, created_at, updated_at)
    VALUES (?, 'poll_withdrawal_settlement', 'banking_service', ?, ?, ?, 'pending', ?, ?)
  `).run(
    `job-${crypto.randomUUID().slice(0, 10)}`,
    JSON.stringify({ transferId: tr.id, step: 'accepted' }),
    new Date(Date.now() + 2500).toISOString(),
    `poll-${tr.id}`,
    now,
    now
  );

  recordAudit({
    actor,
    action: 'WITHDRAWAL_AUTHORIZED',
    entityType: 'transfer',
    entityId: tr.id,
    evidenceCategory: 'provider_submission',
    detail: { providerRef, rail: tr.rail, amount: minorToDecimal(amountMinor, acc.decimals), currency: acc.currency },
  });

  createNotification({
    category: 'withdrawal',
    severity: 'info',
    title: `Withdrawal Authorized (${acc.currency})`,
    message: `${minorToDecimal(amountMinor, acc.decimals)} ${acc.currency} dispatched via ${railMeta.label} (${providerRef}).`,
    relatedId: tr.id,
  });

  return db.prepare('SELECT * FROM transfers WHERE id = ?').get(tr.id);
}

export function generateIso20022Pacs008Xml(transferId: string): { filename: string; xml: string } {
  const db = getDb();
  const tr = db.prepare('SELECT * FROM transfers WHERE id = ?').get(transferId) as {
    id: string;
    account_id: string;
    destination_id: string | null;
    currency: string;
    rail: PaymentRail;
    amount_minor: string;
    net_minor: string;
    provider_ref: string | null;
    created_at: string;
  } | undefined;
  if (!tr) throw new Error('Transfer not found');

  const acc = db.prepare('SELECT name, code, decimals FROM accounts WHERE id = ?').get(tr.account_id) as {
    name: string;
    code: string;
    decimals: number;
  } | undefined;
  const dest = tr.destination_id
    ? (db.prepare('SELECT * FROM bank_destinations WHERE id = ?').get(tr.destination_id) as {
        label: string;
        institution_name: string;
        country: string;
        account_masked: string;
        routing_masked: string;
        recipient_handle: string | null;
      } | undefined)
    : undefined;

  const decimals = acc?.decimals ?? (tr.currency === 'JPY' ? 0 : 2);
  const sttlmAmt = minorToDecimal(tr.net_minor, decimals);
  const msgId = `U7-${(tr.provider_ref || tr.id).replace(/[^A-Za-z0-9-]/g, '').slice(0, 30)}`;
  const creDtTm = new Date(tr.created_at).toISOString();
  const sttlmDt = creDtTm.slice(0, 10);
  const svcCode =
    tr.rail === 'swift_intl' || tr.rail === 'wise_intl'
      ? 'SDVA'
      : tr.rail === 'wire_us'
        ? 'URGP'
        : 'NURG';
  const dbtrBic = tr.currency === 'CAD' ? UNIFIED7_REPO_METADATA.rbcIntermediary.swiftBic : 'WISEUS33XXX';
  const dbtrName = UNIFIED7_REPO_METADATA.fullLegalName;
  const dbtrAcct = acc?.code || UNIFIED7_REPO_METADATA.manulifePrimaryChequing.accountMasked;
  const cdtrName = dest?.label || UNIFIED7_REPO_METADATA.fullLegalName;
  const cdtrInst = dest?.institution_name || UNIFIED7_REPO_METADATA.manulifePrimaryChequing.bankName;
  const cdtrAcct = dest?.account_masked || UNIFIED7_REPO_METADATA.manulifePrimaryChequing.accountMasked;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08">
  <FIToFICstmrCdtTrf>
    <GrpHdr>
      <MsgId>${escapeXml(msgId)}</MsgId>
      <CreDtTm>${escapeXml(creDtTm)}</CreDtTm>
      <NbOfTxs>1</NbOfTxs>
      <SttlmInf>
        <SttlmMtd>CLRG</SttlmMtd>
        <ClrSys>
          <Prtry>${escapeXml(tr.rail === 'interac_etransfer' || tr.rail === 'eft_ca' ? 'LYNX-CA' : tr.rail.toUpperCase())}</Prtry>
        </ClrSys>
      </SttlmInf>
    </GrpHdr>
    <CdtTrfTxInf>
      <PmtId>
        <InstrId>${escapeXml(tr.id)}</InstrId>
        <EndToEndId>${escapeXml(tr.provider_ref || tr.id)}</EndToEndId>
      </PmtId>
      <PmtTpInf>
        <SvcLvl>
          <Cd>${escapeXml(svcCode)}</Cd>
        </SvcLvl>
      </PmtTpInf>
      <IntrBkSttlmAmt Ccy="${escapeXml(tr.currency)}">${escapeXml(sttlmAmt)}</IntrBkSttlmAmt>
      <IntrBkSttlmDt>${escapeXml(sttlmDt)}</IntrBkSttlmDt>
      <ChrgBr>SHAR</ChrgBr>
      <Dbtr>
        <Nm>${escapeXml(dbtrName)}</Nm>
        <Id>
          <PrvtId>
            <Othr>
              <Id>${escapeXml(UNIFIED7_REPO_METADATA.uid)}</Id>
            </Othr>
          </PrvtId>
        </Id>
      </Dbtr>
      <DbtrAcct>
        <Id>
          <Othr>
            <Id>${escapeXml(dbtrAcct)}</Id>
          </Othr>
        </Id>
      </DbtrAcct>
      <DbtrAgt>
        <FinInstnId>
          <BICFI>${escapeXml(dbtrBic)}</BICFI>
          <Nm>${escapeXml(UNIFIED7_REPO_METADATA.manulifePrimaryChequing.bankName)}</Nm>
        </FinInstnId>
      </DbtrAgt>
      <CdtrAgt>
        <FinInstnId>
          <Nm>${escapeXml(cdtrInst)}</Nm>
        </FinInstnId>
      </CdtrAgt>
      <Cdtr>
        <Nm>${escapeXml(cdtrName)}</Nm>
      </Cdtr>
      <CdtrAcct>
        <Id>
          <Othr>
            <Id>${escapeXml(cdtrAcct)}</Id>
          </Othr>
        </Id>
      </CdtrAcct>
      <RmtInf>
        <Ustrd>${escapeXml(`UNIFIED7 Cash-Out ${tr.provider_ref || tr.id} via ${RAIL_METADATA[tr.rail]?.label || tr.rail}`)}</Ustrd>
      </RmtInf>
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>`;

  const safeRef = (tr.provider_ref || tr.id).replace(/[^A-Za-z0-9_-]/g, '');
  return { filename: `pacs008-${safeRef}.xml`, xml };
}


