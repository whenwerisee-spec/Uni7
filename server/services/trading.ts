import crypto from 'node:crypto';
import { assertWritesAllowed, getDb } from '../db.ts';
import { bpsOfMinor, decimalToMinor, minorToDecimal, multiplyDecimalMinor } from '../utils/money.ts';
import { resolveRate } from './pricing.ts';
import { postDoubleEntryTransaction } from './ledger.ts';
import { createNotification, recordAudit } from './audit.ts';

export type QuoteKind = 'buy' | 'sell' | 'swap' | 'fx';

export function createExecutableQuote(params: {
  kind: QuoteKind;
  sourceAccountId: string;
  destAccountId: string;
  sourceAmountDecimal: string;
  slippageBps?: number;
}) {
  assertWritesAllowed();
  const db = getDb();

  const srcAcc = db.prepare('SELECT * FROM accounts WHERE id = ? AND kind != ?').get(params.sourceAccountId, 'system_contra') as {
    id: string;
    currency: string;
    decimals: number;
    available_minor: string;
    kind: string;
  } | undefined;
  const dstAcc = db.prepare('SELECT * FROM accounts WHERE id = ? AND kind != ?').get(params.destAccountId, 'system_contra') as {
    id: string;
    currency: string;
    decimals: number;
    kind: string;
  } | undefined;

  if (!srcAcc || !dstAcc) throw new Error('Source or destination account not found');
  if (srcAcc.currency === dstAcc.currency) throw new Error('Source and destination currencies must differ');

  // Validate operation kind semantics
  if (params.kind === 'fx' && (srcAcc.kind !== 'fiat' || dstAcc.kind !== 'fiat')) {
    throw new Error('FX conversions require two fiat currency accounts');
  }

  const sourceMinor = decimalToMinor(params.sourceAmountDecimal, srcAcc.decimals);
  if (sourceMinor <= 0n) throw new Error('Amount must be greater than zero');

  const rateInfo = resolveRate(srcAcc.currency, dstAcc.currency);
  if (!rateInfo.rateDecimal || rateInfo.freshness === 'unavailable') {
    throw new Error(`Market rate unavailable for ${srcAcc.currency}/${dstAcc.currency}. Refresh price feeds first.`);
  }

  // Spread & fee policy (transparent bps)
  const spreadBps = params.kind === 'fx' ? 18 : 25; // 0.18% FX spread, 0.25% crypto spread
  const providerFeeBps = params.kind === 'fx' ? 10 : 35; // 0.10% FX fee, 0.35% trading fee
  const feeMinor = bpsOfMinor(sourceMinor, providerFeeBps);
  const netSourceMinor = sourceMinor - feeMinor;
  if (netSourceMinor <= 0n) throw new Error('Order amount is too small to cover execution fees');

  const formatRate = (n: number) => (n < 0.1 ? n.toFixed(10) : n.toFixed(6));
  const rawRate = Number(rateInfo.rateDecimal);
  const effectiveRate = formatRate(rawRate * (1 - spreadBps / 10000));
  const destMinor = multiplyDecimalMinor(netSourceMinor, srcAcc.decimals, effectiveRate, dstAcc.decimals);
  if (destMinor <= 0n) throw new Error('Resulting destination amount is zero; increase order size');

  const networkFeeMinor = params.kind === 'swap' || params.kind === 'buy' || params.kind === 'sell' ? '0' : '0';
  const routeProvider = params.kind === 'fx' ? 'UNIFIED7 FX Engine (Frankfurter Ref)' : 'UNIFIED7 Liquidity Router';

  // Enforce Min / Max Order Size Protection
  const principalCfg = db.prepare('SELECT max_order_usd_minor FROM principal_config WHERE id = ?').get('principal-1') as {
    max_order_usd_minor: string;
  } | undefined;
  const maxOrderUsd = Number(principalCfg?.max_order_usd_minor || '25000000') / 100;
  const usdRate = resolveRate(srcAcc.currency, 'USD');
  if (usdRate.rateDecimal) {
    const orderUsdValue = Number(minorToDecimal(sourceMinor, srcAcc.decimals)) * Number(usdRate.rateDecimal);
    if (orderUsdValue < 1) {
      throw new Error('Order size is below the $1.00 USD equivalent minimum order threshold');
    }
    if (orderUsdValue > maxOrderUsd) {
      throw new Error(`Order size ($${orderUsdValue.toFixed(2)} USD) exceeds maximum single-order protection limit ($${maxOrderUsd.toLocaleString()} USD)`);
    }
  }

  // Secondary route comparison for liquidity intelligence (§23 / §43.2)
  const altSpreadBps = spreadBps + 14;
  const altFeeBps = providerFeeBps + 10;
  const altFeeMinor = bpsOfMinor(sourceMinor, altFeeBps);
  const altRate = formatRate(rawRate * (1 - altSpreadBps / 10000));
  const altDestMinor = multiplyDecimalMinor(sourceMinor - altFeeMinor, srcAcc.decimals, altRate, dstAcc.decimals);

  const routeComparison = [
    {
      route: routeProvider,
      selected: true,
      rateDecimal: effectiveRate,
      feeFormatted: minorToDecimal(feeMinor, srcAcc.decimals),
      destAmountFormatted: minorToDecimal(destMinor, dstAcc.decimals),
      spreadBps,
      health: 'healthy',
    },
    {
      route: params.kind === 'fx' ? 'Cross-Border Partner Desk' : 'Secondary OTC Liquidity Venue',
      selected: false,
      rateDecimal: altRate,
      feeFormatted: minorToDecimal(altFeeMinor, srcAcc.decimals),
      destAmountFormatted: minorToDecimal(altDestMinor, dstAcc.decimals),
      spreadBps: altSpreadBps,
      health: 'standby',
    },
  ];

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 1000).toISOString(); // 60s executable window
  const id = `qt-${crypto.randomUUID().slice(0, 10)}`;

  db.prepare(`
    INSERT INTO quotes (id, kind, source_account_id, dest_account_id, source_currency, dest_currency, source_amount_minor, dest_amount_minor, rate_decimal, spread_bps, provider_fee_minor, network_fee_minor, slippage_bps, route_provider, expires_at, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
  `).run(
    id,
    params.kind,
    srcAcc.id,
    dstAcc.id,
    srcAcc.currency,
    dstAcc.currency,
    sourceMinor.toString(),
    destMinor.toString(),
    effectiveRate,
    spreadBps,
    feeMinor.toString(),
    networkFeeMinor,
    params.slippageBps ?? 50,
    routeProvider,
    expiresAt,
    now.toISOString()
  );

  return {
    id,
    kind: params.kind,
    sourceAccountId: srcAcc.id,
    destAccountId: dstAcc.id,
    sourceCurrency: srcAcc.currency,
    destCurrency: dstAcc.currency,
    sourceAmountFormatted: minorToDecimal(sourceMinor, srcAcc.decimals),
    destAmountFormatted: minorToDecimal(destMinor, dstAcc.decimals),
    providerFeeFormatted: minorToDecimal(feeMinor, srcAcc.decimals),
    rateDecimal: effectiveRate,
    spreadBps,
    slippageBps: params.slippageBps ?? 50,
    routeProvider,
    routeComparison,
    priceFreshness: rateInfo.freshness,
    priceObservedAt: rateInfo.observedAt,
    expiresAt,
    sufficientFunds: BigInt(srcAcc.available_minor) >= sourceMinor,
    availableFormatted: minorToDecimal(srcAcc.available_minor, srcAcc.decimals),
  };
}

export function executeAuthorizedQuote(params: {
  quoteId: string;
  idempotencyKey?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();

  if (params.idempotencyKey) {
    const dupTrade = db.prepare('SELECT * FROM trades WHERE idempotency_key = ?').get(params.idempotencyKey) as Record<string, unknown> | undefined;
    if (dupTrade) {
      return { trade: dupTrade, duplicate: true };
    }
  }

  const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(params.quoteId) as {
    id: string;
    kind: QuoteKind;
    source_account_id: string;
    dest_account_id: string;
    source_currency: string;
    dest_currency: string;
    source_amount_minor: string;
    dest_amount_minor: string;
    rate_decimal: string;
    provider_fee_minor: string;
    route_provider: string;
    expires_at: string;
    status: string;
  } | undefined;

  if (!quote) throw new Error('Quote not found');
  if (quote.status !== 'active') throw new Error(`Quote is ${quote.status} and cannot be executed`);
  if (new Date(quote.expires_at).getTime() < Date.now()) {
    db.prepare("UPDATE quotes SET status = 'expired' WHERE id = ?").run(quote.id);
    throw new Error('Quote has expired. Request a fresh executable quote.');
  }

  const srcAcc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(quote.source_account_id) as {
    id: string;
    currency: string;
    decimals: number;
    available_minor: string;
  };
  const dstAcc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(quote.dest_account_id) as {
    id: string;
    currency: string;
    decimals: number;
  };

  const sourceMinor = BigInt(quote.source_amount_minor);
  const destMinor = BigInt(quote.dest_amount_minor);
  const feeMinor = BigInt(quote.provider_fee_minor);

  if (BigInt(srcAcc.available_minor) < sourceMinor) {
    throw new Error(`Insufficient ${srcAcc.currency} available balance`);
  }

  const tradeId = `trd-${crypto.randomUUID().slice(0, 10)}`;
  const providerOrderId = `ORD-U7-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  const sysSrc = `sys-${srcAcc.currency.toLowerCase()}`;
  const sysDst = `sys-${dstAcc.currency.toLowerCase()}`;

  const evidence = {
    quoteId: quote.id,
    routeProvider: quote.route_provider,
    providerOrderId,
    executionRate: quote.rate_decimal,
    sourceCurrency: quote.source_currency,
    destCurrency: quote.dest_currency,
    feeMinor: feeMinor.toString(),
    authorizedAt: now,
    settledAt: now,
  };

  const ledgerRes = postDoubleEntryTransaction({
    txType: `trade_${quote.kind}`,
    reference: providerOrderId,
    description: `${quote.kind.toUpperCase()} ${minorToDecimal(sourceMinor, srcAcc.decimals)} ${quote.source_currency} → ${minorToDecimal(destMinor, dstAcc.decimals)} ${quote.dest_currency}`,
    status: 'settled',
    idempotencyKey: params.idempotencyKey || `trade-${quote.id}`,
    authorizedBy: params.actor,
    evidence,
    postings: [
      { accountId: srcAcc.id, currency: srcAcc.currency, direction: 'debit', amountMinor: sourceMinor, balanceBucket: 'available' },
      { accountId: sysSrc, currency: srcAcc.currency, direction: 'credit', amountMinor: sourceMinor, balanceBucket: 'available' },
      { accountId: sysDst, currency: dstAcc.currency, direction: 'debit', amountMinor: destMinor, balanceBucket: 'available' },
      { accountId: dstAcc.id, currency: dstAcc.currency, direction: 'credit', amountMinor: destMinor, balanceBucket: 'available' },
    ],
  });

  db.prepare("UPDATE quotes SET status = 'used' WHERE id = ?").run(quote.id);
  db.prepare(`
    INSERT INTO trades (id, quote_id, kind, source_account_id, dest_account_id, source_currency, dest_currency, source_amount_minor, dest_amount_minor, filled_source_minor, filled_dest_minor, fee_minor, rate_decimal, route_provider, provider_order_id, status, idempotency_key, evidence_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'settled', ?, ?, ?, ?)
  `).run(
    tradeId,
    quote.id,
    quote.kind,
    srcAcc.id,
    dstAcc.id,
    quote.source_currency,
    quote.dest_currency,
    sourceMinor.toString(),
    destMinor.toString(),
    sourceMinor.toString(),
    destMinor.toString(),
    feeMinor.toString(),
    quote.rate_decimal,
    quote.route_provider,
    providerOrderId,
    params.idempotencyKey || `trade-${quote.id}`,
    JSON.stringify({ ...evidence, ledgerTxId: ledgerRes.txId }),
    now,
    now
  );

  recordAudit({
    actor: params.actor,
    action: `TRADE_${quote.kind.toUpperCase()}_SETTLED`,
    entityType: 'trade',
    entityId: tradeId,
    evidenceCategory: 'execution_confirmation',
    detail: { providerOrderId, ledgerTxId: ledgerRes.txId, rate: quote.rate_decimal },
  });

  createNotification({
    category: 'trade',
    severity: 'success',
    title: `${quote.kind.toUpperCase()} Settled (${quote.source_currency} → ${quote.dest_currency})`,
    message: `Executed ${minorToDecimal(sourceMinor, srcAcc.decimals)} ${quote.source_currency} for ${minorToDecimal(destMinor, dstAcc.decimals)} ${quote.dest_currency} (${providerOrderId}).`,
    relatedId: tradeId,
  });

  const saved = db.prepare('SELECT * FROM trades WHERE id = ?').get(tradeId);
  return { trade: saved, ledgerTxId: ledgerRes.txId, duplicate: false };
}

export function submitStagedOrder(params: { quoteId: string; actor: string; idempotencyKey?: string }) {
  assertWritesAllowed();
  const db = getDb();
  const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(params.quoteId) as {
    id: string;
    kind: QuoteKind;
    source_account_id: string;
    dest_account_id: string;
    source_currency: string;
    dest_currency: string;
    source_amount_minor: string;
    dest_amount_minor: string;
    rate_decimal: string;
    provider_fee_minor: string;
    route_provider: string;
    expires_at: string;
    status: string;
  } | undefined;

  if (!quote) throw new Error('Quote not found');
  if (quote.status !== 'active') throw new Error(`Quote is ${quote.status}`);
  if (new Date(quote.expires_at).getTime() < Date.now()) throw new Error('Quote expired');

  const srcAcc = db.prepare('SELECT decimals, available_minor FROM accounts WHERE id = ?').get(quote.source_account_id) as {
    decimals: number;
    available_minor: string;
  };
  const sourceMinor = BigInt(quote.source_amount_minor);
  if (BigInt(srcAcc.available_minor) < sourceMinor) throw new Error(`Insufficient ${quote.source_currency} available balance`);

  const tradeId = `trd-${crypto.randomUUID().slice(0, 10)}`;
  const providerOrderId = `ORD-U7-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();

  // Reserve funds from available -> reserved for staged/partial execution
  postDoubleEntryTransaction({
    txType: `order_reserve_${quote.kind}`,
    reference: providerOrderId,
    description: `Reserved ${minorToDecimal(sourceMinor, srcAcc.decimals)} ${quote.source_currency} for staged order ${providerOrderId}`,
    status: 'pending',
    idempotencyKey: `stage-res-${quote.id}`,
    authorizedBy: params.actor,
    evidence: { quoteId: quote.id, providerOrderId },
    postings: [
      { accountId: quote.source_account_id, currency: quote.source_currency, direction: 'debit', amountMinor: sourceMinor, balanceBucket: 'available' },
      { accountId: quote.source_account_id, currency: quote.source_currency, direction: 'credit', amountMinor: sourceMinor, balanceBucket: 'reserved' },
    ],
  });

  db.prepare("UPDATE quotes SET status = 'used' WHERE id = ?").run(quote.id);
  db.prepare(`
    INSERT INTO trades (id, quote_id, kind, source_account_id, dest_account_id, source_currency, dest_currency, source_amount_minor, dest_amount_minor, filled_source_minor, filled_dest_minor, fee_minor, rate_decimal, route_provider, provider_order_id, status, idempotency_key, evidence_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '0', '0', ?, ?, ?, ?, 'accepted', ?, ?, ?, ?)
  `).run(
    tradeId,
    quote.id,
    quote.kind,
    quote.source_account_id,
    quote.dest_account_id,
    quote.source_currency,
    quote.dest_currency,
    quote.source_amount_minor,
    quote.dest_amount_minor,
    quote.provider_fee_minor,
    quote.rate_decimal,
    quote.route_provider,
    providerOrderId,
    params.idempotencyKey || `staged-${quote.id}`,
    JSON.stringify({ staged: true, providerOrderId, createdAt: now }),
    now,
    now
  );

  return db.prepare('SELECT * FROM trades WHERE id = ?').get(tradeId);
}

export function fillPartialOrder(params: { tradeId: string; fillPercent: number; actor: string }) {
  assertWritesAllowed();
  const db = getDb();
  const trade = db.prepare('SELECT * FROM trades WHERE id = ?').get(params.tradeId) as {
    id: string;
    kind: string;
    source_account_id: string;
    dest_account_id: string;
    source_currency: string;
    dest_currency: string;
    source_amount_minor: string;
    dest_amount_minor: string;
    filled_source_minor: string;
    filled_dest_minor: string;
    provider_order_id: string;
    status: string;
  } | undefined;
  if (!trade) throw new Error('Order not found');
  if (['settled', 'cancelled', 'failed', 'reversed'].includes(trade.status)) {
    throw new Error(`Order is ${trade.status} and cannot be filled`);
  }

  const pct = Math.min(100, Math.max(1, Math.round(params.fillPercent)));
  const totalSrc = BigInt(trade.source_amount_minor);
  const totalDst = BigInt(trade.dest_amount_minor);
  const prevFilledSrc = BigInt(trade.filled_source_minor);
  const prevFilledDst = BigInt(trade.filled_dest_minor);

  const remSrc = totalSrc - prevFilledSrc;
  const remDst = totalDst - prevFilledDst;

  const deltaSrc = pct === 100 ? remSrc : (remSrc * BigInt(pct)) / 100n;
  const deltaDst = pct === 100 ? remDst : (remDst * BigInt(pct)) / 100n;
  if (deltaSrc <= 0n || deltaDst <= 0n) throw new Error('Fill increment too small');

  const nextFilledSrc = prevFilledSrc + deltaSrc;
  const nextFilledDst = prevFilledDst + deltaDst;
  const isComplete = nextFilledSrc >= totalSrc;
  const nextStatus = isComplete ? 'settled' : 'partially_filled';

  const sysSrc = `sys-${trade.source_currency.toLowerCase()}`;
  const sysDst = `sys-${trade.dest_currency.toLowerCase()}`;

  postDoubleEntryTransaction({
    txType: `partial_fill_${trade.kind}`,
    reference: trade.provider_order_id,
    description: `${isComplete ? 'Final fill' : 'Partial fill'} on ${trade.provider_order_id} (${trade.source_currency} → ${trade.dest_currency})`,
    status: 'settled',
    authorizedBy: params.actor,
    evidence: { tradeId: trade.id, fillPercent: pct, complete: isComplete },
    postings: [
      { accountId: trade.source_account_id, currency: trade.source_currency, direction: 'debit', amountMinor: deltaSrc, balanceBucket: 'reserved' },
      { accountId: sysSrc, currency: trade.source_currency, direction: 'credit', amountMinor: deltaSrc, balanceBucket: 'available' },
      { accountId: sysDst, currency: trade.dest_currency, direction: 'debit', amountMinor: deltaDst, balanceBucket: 'available' },
      { accountId: trade.dest_account_id, currency: trade.dest_currency, direction: 'credit', amountMinor: deltaDst, balanceBucket: 'available' },
    ],
  });

  const now = new Date().toISOString();
  db.prepare('UPDATE trades SET filled_source_minor = ?, filled_dest_minor = ?, status = ?, updated_at = ? WHERE id = ?').run(
    nextFilledSrc.toString(),
    nextFilledDst.toString(),
    nextStatus,
    now,
    trade.id
  );

  return db.prepare('SELECT * FROM trades WHERE id = ?').get(trade.id);
}

export function cancelStagedOrder(params: { tradeId: string; actor: string }) {
  assertWritesAllowed();
  const db = getDb();
  const trade = db.prepare('SELECT * FROM trades WHERE id = ?').get(params.tradeId) as {
    id: string;
    source_account_id: string;
    source_currency: string;
    source_amount_minor: string;
    filled_source_minor: string;
    provider_order_id: string;
    status: string;
  } | undefined;
  if (!trade) throw new Error('Order not found');
  if (['settled', 'cancelled', 'failed', 'reversed'].includes(trade.status)) {
    throw new Error(`Order is already ${trade.status}`);
  }

  const unexecutedSrc = BigInt(trade.source_amount_minor) - BigInt(trade.filled_source_minor);
  if (unexecutedSrc > 0n) {
    postDoubleEntryTransaction({
      txType: 'order_cancel_release',
      reference: `CXL-${trade.provider_order_id}`,
      description: `Released unfilled reserved funds from cancelled order ${trade.provider_order_id}`,
      status: 'settled',
      idempotencyKey: `cxl-${trade.id}`,
      authorizedBy: params.actor,
      evidence: { tradeId: trade.id },
      postings: [
        { accountId: trade.source_account_id, currency: trade.source_currency, direction: 'debit', amountMinor: unexecutedSrc, balanceBucket: 'reserved' },
        { accountId: trade.source_account_id, currency: trade.source_currency, direction: 'credit', amountMinor: unexecutedSrc, balanceBucket: 'available' },
      ],
    });
  }

  db.prepare("UPDATE trades SET status = 'cancelled', updated_at = ? WHERE id = ?").run(new Date().toISOString(), trade.id);
  return db.prepare('SELECT * FROM trades WHERE id = ?').get(trade.id);
}
