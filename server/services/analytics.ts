import { assertWritesAllowed, getDb } from '../db.ts';
import { decimalToMinor, getDecimals, minorToDecimal } from '../utils/money.ts';
import { resolveRate } from './pricing.ts';
import { postDoubleEntryTransaction } from './ledger.ts';
import { createNotification, recordAudit } from './audit.ts';

export function getDigitalCurrencyPolicy() {
  const db = getDb();
  const policy = db.prepare('SELECT * FROM digital_currency_policy WHERE symbol = ?').get('U7D') as {
    symbol: string;
    name: string;
    denomination: string;
    max_supply_minor: string;
    issued_minor: string;
    redeemed_minor: string;
    reserve_currency: string;
    redemption_model: string;
    updated_at: string;
  };
  const u7dAcc = db.prepare('SELECT available_minor, reserved_minor, settled_minor FROM accounts WHERE id = ?').get('acc-u7d') as {
    available_minor: string;
    reserved_minor: string;
    settled_minor: string;
  };
  const usdAcc = db.prepare('SELECT available_minor FROM accounts WHERE id = ?').get('acc-usd') as {
    available_minor: string;
  };

  const circulatingMinor = BigInt(policy.issued_minor) - BigInt(policy.redeemed_minor);
  return {
    symbol: policy.symbol,
    name: policy.name,
    denomination: policy.denomination,
    maxSupplyFormatted: minorToDecimal(policy.max_supply_minor, 2),
    totalIssuedFormatted: minorToDecimal(policy.issued_minor, 2),
    totalRedeemedFormatted: minorToDecimal(policy.redeemed_minor, 2),
    circulatingSupplyFormatted: minorToDecimal(circulatingMinor < 0n ? 0n : circulatingMinor, 2),
    accountBalanceFormatted: minorToDecimal(u7dAcc.available_minor, 2),
    reserveCurrency: policy.reserve_currency,
    reserveAvailableFormatted: minorToDecimal(usdAcc.available_minor, 2),
    redemptionModel: policy.redemption_model,
    updatedAt: policy.updated_at,
  };
}

export function issueInternalDigitalCurrency(params: {
  amountDecimal: string;
  reserveAccountId: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const amountMinor = decimalToMinor(params.amountDecimal, 2);
  if (amountMinor <= 0n) throw new Error('Issuance amount must be positive');

  const policy = db.prepare('SELECT * FROM digital_currency_policy WHERE symbol = ?').get('U7D') as {
    max_supply_minor: string;
    issued_minor: string;
    redeemed_minor: string;
  };
  const nextIssued = BigInt(policy.issued_minor) + amountMinor;
  const nextCirculating = nextIssued - BigInt(policy.redeemed_minor);
  if (nextCirculating > BigInt(policy.max_supply_minor)) {
    throw new Error('Issuance exceeds U7D maximum supply cap');
  }

  // Reserve-backed issuance: lock equivalent USD reserve into reserved bucket, credit U7D available
  const reserveAcc = db.prepare('SELECT id, currency, decimals, available_minor FROM accounts WHERE id = ? AND currency = ?').get(
    params.reserveAccountId,
    'USD'
  ) as { id: string; currency: string; decimals: number; available_minor: string } | undefined;
  if (!reserveAcc) throw new Error('U7D issuance requires a USD reserve account');
  if (BigInt(reserveAcc.available_minor) < amountMinor) {
    throw new Error('Insufficient USD reserve balance to back U7D issuance');
  }

  const ref = `U7D-ISS-${Date.now()}`;
  const txRes = postDoubleEntryTransaction({
    txType: 'u7d_issuance',
    reference: ref,
    description: `Issued ${minorToDecimal(amountMinor, 2)} U7D backed 1:1 by USD reserve`,
    status: 'settled',
    authorizedBy: params.actor,
    evidence: { reserveAccountId: reserveAcc.id, peg: '1:1 USD' },
    postings: [
      { accountId: reserveAcc.id, currency: 'USD', direction: 'debit', amountMinor, balanceBucket: 'available' },
      { accountId: reserveAcc.id, currency: 'USD', direction: 'credit', amountMinor, balanceBucket: 'reserved' },
      { accountId: 'sys-u7d', currency: 'U7D', direction: 'debit', amountMinor, balanceBucket: 'available' },
      { accountId: 'acc-u7d', currency: 'U7D', direction: 'credit', amountMinor, balanceBucket: 'available' },
    ],
  });

  db.prepare('UPDATE digital_currency_policy SET issued_minor = ?, updated_at = ? WHERE symbol = ?').run(
    nextIssued.toString(),
    new Date().toISOString(),
    'U7D'
  );

  recordAudit({
    actor: params.actor,
    action: 'U7D_ISSUED',
    entityType: 'digital_currency',
    entityId: 'U7D',
    evidenceCategory: 'internal_ledger',
    detail: { amount: minorToDecimal(amountMinor, 2), txId: txRes.txId },
  });

  return { txId: txRes.txId, issued: minorToDecimal(amountMinor, 2) };
}

export function redeemInternalDigitalCurrency(params: {
  amountDecimal: string;
  reserveAccountId: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const amountMinor = decimalToMinor(params.amountDecimal, 2);
  if (amountMinor <= 0n) throw new Error('Redemption amount must be positive');

  const u7dAcc = db.prepare('SELECT available_minor FROM accounts WHERE id = ?').get('acc-u7d') as { available_minor: string };
  if (BigInt(u7dAcc.available_minor) < amountMinor) {
    throw new Error('Insufficient U7D balance for redemption');
  }

  const reserveAcc = db.prepare('SELECT id, reserved_minor FROM accounts WHERE id = ? AND currency = ?').get(
    params.reserveAccountId,
    'USD'
  ) as { id: string; reserved_minor: string } | undefined;
  if (!reserveAcc || BigInt(reserveAcc.reserved_minor) < amountMinor) {
    throw new Error('Insufficient reserved USD backing for U7D redemption');
  }

  const policy = db.prepare('SELECT redeemed_minor FROM digital_currency_policy WHERE symbol = ?').get('U7D') as {
    redeemed_minor: string;
  };
  const nextRedeemed = BigInt(policy.redeemed_minor) + amountMinor;

  const ref = `U7D-RED-${Date.now()}`;
  const txRes = postDoubleEntryTransaction({
    txType: 'u7d_redemption',
    reference: ref,
    description: `Redeemed ${minorToDecimal(amountMinor, 2)} U7D back to available USD reserve`,
    status: 'settled',
    authorizedBy: params.actor,
    evidence: { reserveAccountId: reserveAcc.id },
    postings: [
      { accountId: 'acc-u7d', currency: 'U7D', direction: 'debit', amountMinor, balanceBucket: 'available' },
      { accountId: 'sys-u7d', currency: 'U7D', direction: 'credit', amountMinor, balanceBucket: 'available' },
      { accountId: reserveAcc.id, currency: 'USD', direction: 'debit', amountMinor, balanceBucket: 'reserved' },
      { accountId: reserveAcc.id, currency: 'USD', direction: 'credit', amountMinor, balanceBucket: 'available' },
    ],
  });

  db.prepare('UPDATE digital_currency_policy SET redeemed_minor = ?, updated_at = ? WHERE symbol = ?').run(
    nextRedeemed.toString(),
    new Date().toISOString(),
    'U7D'
  );

  createNotification({
    category: 'digital_currency',
    severity: 'success',
    title: 'U7D Redeemed to USD Reserve',
    message: `Redeemed ${minorToDecimal(amountMinor, 2)} U7D into available USD operating funds.`,
    relatedId: txRes.txId,
  });

  return { txId: txRes.txId, redeemed: minorToDecimal(amountMinor, 2) };
}

export function computePortfolioAnalytics(reportingCurrency: string) {
  const db = getDb();
  const reportCcy = reportingCurrency.toUpperCase();

  const accounts = db.prepare("SELECT * FROM accounts WHERE kind != 'system_contra'").all() as Array<{
    id: string;
    name: string;
    kind: string;
    currency: string;
    decimals: number;
    available_minor: string;
    reserved_minor: string;
    pending_minor: string;
  }>;

  const assets = db.prepare('SELECT symbol, network, balance_formatted FROM assets WHERE is_spam = 0').all() as Array<{
    symbol: string;
    network: string;
    balance_formatted: string;
  }>;

  // 1. Asset Allocation & Currency Exposure
  const exposureByBucket = {
    fiat: 0,
    stablecoins: 0,
    crypto: 0,
    internalDigital: 0,
  };
  const allocationItems: Array<{ label: string; currency: string; kind: string; valueReporting: number }> = [];

  for (const a of accounts) {
    const qty = Number(minorToDecimal(a.available_minor, a.decimals)) + Number(minorToDecimal(a.reserved_minor, a.decimals));
    if (qty <= 0) continue;
    const rate = resolveRate(a.currency, reportCcy);
    if (!rate.rateDecimal) continue;
    const val = qty * Number(rate.rateDecimal);
    allocationItems.push({ label: a.name, currency: a.currency, kind: a.kind, valueReporting: val });

    if (a.kind === 'fiat') exposureByBucket.fiat += val;
    else if (a.kind === 'digital_internal') exposureByBucket.internalDigital += val;
    else if (['USDC', 'USDT'].includes(a.currency)) exposureByBucket.stablecoins += val;
    else exposureByBucket.crypto += val;
  }

  for (const wa of assets) {
    const qty = Number(wa.balance_formatted);
    if (qty <= 0) continue;
    const rate = resolveRate(wa.symbol, reportCcy);
    if (!rate.rateDecimal) continue;
    const val = qty * Number(rate.rateDecimal);
    allocationItems.push({ label: `On-chain ${wa.symbol} (${wa.network})`, currency: wa.symbol, kind: 'on_chain', valueReporting: val });
    if (['USDC', 'USDT'].includes(wa.symbol)) exposureByBucket.stablecoins += val;
    else exposureByBucket.crypto += val;
  }

  const totalVal = allocationItems.reduce((acc, item) => acc + item.valueReporting, 0);
  const allocation = allocationItems
    .sort((a, b) => b.valueReporting - a.valueReporting)
    .map((item) => ({
      ...item,
      valueFormatted: item.valueReporting.toFixed(2),
      sharePct: totalVal > 0 ? ((item.valueReporting / totalVal) * 100).toFixed(1) : '0.0',
    }));

  // 2. Cost-Basis & Realized / Unrealized P&L from executed trades
  const trades = db.prepare("SELECT * FROM trades WHERE status = 'settled' ORDER BY created_at ASC").all() as Array<{
    id: string;
    kind: string;
    source_currency: string;
    dest_currency: string;
    filled_source_minor: string;
    filled_dest_minor: string;
    fee_minor: string;
    created_at: string;
  }>;

  const costBasisPool = new Map<string, { qty: number; totalCostReporting: number }>();
  let totalRealizedGainReporting = 0;
  let totalFeesReporting = 0;

  const taxRows: Array<{
    tradeId: string;
    date: string;
    action: string;
    asset: string;
    quantity: string;
    proceedsReporting: string;
    costBasisReporting: string;
    realizedGainReporting: string;
  }> = [];

  for (const t of trades) {
    const srcDec = getDecimals(t.source_currency);
    const dstDec = getDecimals(t.dest_currency);
    const srcQty = Number(minorToDecimal(t.filled_source_minor, srcDec));
    const dstQty = Number(minorToDecimal(t.filled_dest_minor, dstDec));
    const feeQty = Number(minorToDecimal(t.fee_minor, srcDec));
    const srcRate = Number(resolveRate(t.source_currency, reportCcy).rateDecimal || '0');
    const dstRate = Number(resolveRate(t.dest_currency, reportCcy).rateDecimal || '0');

    totalFeesReporting += feeQty * srcRate;

    if (t.kind === 'buy') {
      const costRep = srcQty * srcRate;
      const cur = costBasisPool.get(t.dest_currency) || { qty: 0, totalCostReporting: 0 };
      cur.qty += dstQty;
      cur.totalCostReporting += costRep;
      costBasisPool.set(t.dest_currency, cur);
    } else if (t.kind === 'sell') {
      const proceedsRep = dstQty * dstRate;
      const cur = costBasisPool.get(t.source_currency) || { qty: 0, totalCostReporting: 0 };
      const avgCostPerUnit = cur.qty > 0 ? cur.totalCostReporting / cur.qty : srcRate;
      const disposedCost = Math.min(cur.qty, srcQty) * avgCostPerUnit + Math.max(0, srcQty - cur.qty) * srcRate;
      cur.qty = Math.max(0, cur.qty - srcQty);
      cur.totalCostReporting = Math.max(0, cur.totalCostReporting - Math.min(cur.qty + srcQty, srcQty) * avgCostPerUnit);
      costBasisPool.set(t.source_currency, cur);

      const realized = proceedsRep - disposedCost;
      totalRealizedGainReporting += realized;
      taxRows.push({
        tradeId: t.id,
        date: t.created_at,
        action: 'DISPOSITION_SELL',
        asset: t.source_currency,
        quantity: srcQty.toFixed(srcDec),
        proceedsReporting: proceedsRep.toFixed(2),
        costBasisReporting: disposedCost.toFixed(2),
        realizedGainReporting: realized.toFixed(2),
      });
    } else if (t.kind === 'swap') {
      const proceedsRep = dstQty * dstRate;
      const curSrc = costBasisPool.get(t.source_currency) || { qty: 0, totalCostReporting: 0 };
      const avgCost = curSrc.qty > 0 ? curSrc.totalCostReporting / curSrc.qty : srcRate;
      const disposedCost = srcQty * avgCost;
      curSrc.qty = Math.max(0, curSrc.qty - srcQty);
      curSrc.totalCostReporting = Math.max(0, curSrc.totalCostReporting - disposedCost);
      costBasisPool.set(t.source_currency, curSrc);

      const curDst = costBasisPool.get(t.dest_currency) || { qty: 0, totalCostReporting: 0 };
      curDst.qty += dstQty;
      curDst.totalCostReporting += proceedsRep;
      costBasisPool.set(t.dest_currency, curDst);

      const realized = proceedsRep - disposedCost;
      totalRealizedGainReporting += realized;
      taxRows.push({
        tradeId: t.id,
        date: t.created_at,
        action: 'CRYPTO_SWAP',
        asset: `${t.source_currency}->${t.dest_currency}`,
        quantity: srcQty.toFixed(srcDec),
        proceedsReporting: proceedsRep.toFixed(2),
        costBasisReporting: disposedCost.toFixed(2),
        realizedGainReporting: realized.toFixed(2),
      });
    }
  }

  let totalUnrealizedGainReporting = 0;
  const costBasisPositions: Array<{
    asset: string;
    trackedQty: string;
    avgCostReporting: string;
    currentPriceReporting: string;
    unrealizedGainReporting: string;
  }> = [];

  for (const [asset, pool] of costBasisPool.entries()) {
    if (pool.qty <= 0) continue;
    const spot = Number(resolveRate(asset, reportCcy).rateDecimal || '0');
    const avg = pool.totalCostReporting / pool.qty;
    const unreal = pool.qty * spot - pool.totalCostReporting;
    totalUnrealizedGainReporting += unreal;
    costBasisPositions.push({
      asset,
      trackedQty: pool.qty.toFixed(getDecimals(asset)),
      avgCostReporting: avg.toFixed(2),
      currentPriceReporting: spot.toFixed(2),
      unrealizedGainReporting: unreal.toFixed(2),
    });
  }

  // 3. Reconstruct Historical Activity Timeline from Ledger Transactions
  const recentTxs = db
    .prepare("SELECT id, tx_type, reference, description, status, created_at FROM ledger_transactions ORDER BY created_at DESC LIMIT 20")
    .all() as Array<{ id: string; tx_type: string; reference: string; description: string; status: string; created_at: string }>;

  return {
    reportingCurrency: reportCcy,
    totalEstimatedValue: totalVal.toFixed(2),
    currencyExposure: {
      fiat: exposureByBucket.fiat.toFixed(2),
      stablecoins: exposureByBucket.stablecoins.toFixed(2),
      crypto: exposureByBucket.crypto.toFixed(2),
      internalDigital: exposureByBucket.internalDigital.toFixed(2),
    },
    allocation,
    performance: {
      realizedGainLoss: totalRealizedGainReporting.toFixed(2),
      unrealizedGainLoss: totalUnrealizedGainReporting.toFixed(2),
      totalFeesPaid: totalFeesReporting.toFixed(2),
      costBasisPositions,
      taxEvents: taxRows,
    },
    recentTimeline: recentTxs,
  };
}
