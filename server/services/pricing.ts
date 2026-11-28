import { getDb } from '../db.ts';
import { resolveServerSecret } from './secrets.ts';

const STALE_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes

const COINGECKO_IDS: Record<string, string> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  USDC: 'usd-coin',
  USDT: 'tether',
  XAUT: 'tether-gold',
  OP: 'optimism',
  ARB: 'arbitrum',
  LEO: 'leo-token',
  POL: 'polygon-ecosystem-token',
  MATIC: 'matic-network',
};

export interface PriceRecord {
  pair: string;
  baseAsset: string;
  quoteCurrency: string;
  priceDecimal: string;
  source: string;
  freshness: 'fresh' | 'stale' | 'unavailable';
  observedAt: string;
  updatedAt: string;
}

export async function refreshLivePrices(): Promise<{ updated: number; errors: string[] }> {
  const db = getDb();
  const now = new Date().toISOString();
  const errors: string[] = [];
  let updated = 0;

  const upsert = db.prepare(`
    INSERT INTO price_observations (pair, base_asset, quote_currency, price_decimal, source, freshness, observed_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'fresh', ?, ?)
    ON CONFLICT(pair) DO UPDATE SET
      price_decimal = excluded.price_decimal,
      source = excluded.source,
      freshness = 'fresh',
      observed_at = excluded.observed_at,
      updated_at = excluded.updated_at
  `);

  // 1. Live Fiat FX Rates from Frankfurter (ECB reference rates)
  try {
    const res = await fetch('https://api.frankfurter.app/latest?from=USD&to=CAD,EUR,GBP,CHF,AUD,JPY', {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const data = (await res.json()) as { date?: string; rates?: Record<string, number> };
      const rates = data.rates || {};
      upsert.run('USD/USD', 'USD', 'USD', '1.000000', 'unified7_parity', now, now);
      upsert.run('U7D/USD', 'U7D', 'USD', '1.000000', 'unified7_peg_reserve', now, now);
      upsert.run('USDF/USD', 'USDF', 'USD', '1.000000', 'falcon_usd_treasury_peg', now, now);
      updated += 3;
      for (const [ccy, val] of Object.entries(rates)) {
        if (typeof val === 'number' && val > 0) {
          upsert.run(`USD/${ccy}`, 'USD', ccy, val.toFixed(6), 'frankfurter_ecb', now, now);
          upsert.run(`${ccy}/USD`, ccy, 'USD', (1 / val).toFixed(6), 'frankfurter_ecb', now, now);
          updated += 2;
        }
      }
      if (rates.CAD) {
        upsert.run('U7D/CAD', 'U7D', 'CAD', rates.CAD.toFixed(6), 'unified7_peg_reserve', now, now);
        upsert.run('USDF/CAD', 'USDF', 'CAD', rates.CAD.toFixed(6), 'falcon_usd_treasury_peg', now, now);
        updated += 2;
      }
    } else {
      errors.push(`Frankfurter FX HTTP ${res.status}`);
    }
  } catch (err) {
    errors.push(`FX feed error: ${err instanceof Error ? err.message : 'unreachable'}`);
  }

  // 2. Live Crypto Spot Prices from CoinGecko (with optional API key from Secrets Manager)
  try {
    const cgKey = resolveServerSecret('COINGECKO_API_KEY');
    const ids = Object.values(COINGECKO_IDS).join(',');
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd,cad,eur,gbp`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (cgKey) headers['x-cg-demo-api-key'] = cgKey;

    const res = await fetch(url, { headers, signal: AbortSignal.timeout(7000) });
    if (res.ok) {
      const data = (await res.json()) as Record<string, Record<string, number>>;
      for (const [symbol, cgId] of Object.entries(COINGECKO_IDS)) {
        const entry = data[cgId];
        if (!entry) continue;
        for (const quote of ['usd', 'cad', 'eur', 'gbp']) {
          const px = entry[quote];
          if (typeof px === 'number' && px > 0) {
            const qUpper = quote.toUpperCase();
            upsert.run(`${symbol}/${qUpper}`, symbol, qUpper, px.toFixed(6), 'coingecko_spot', now, now);
            updated += 1;
          }
        }
      }
    } else {
      errors.push(`CoinGecko HTTP ${res.status}`);
    }
  } catch (err) {
    errors.push(`Crypto feed error: ${err instanceof Error ? err.message : 'unreachable'}`);
  }

  // Mark any previously cached prices older than threshold as stale
  const allRows = db.prepare('SELECT pair, observed_at FROM price_observations').all() as Array<{ pair: string; observed_at: string }>;
  const markStale = db.prepare("UPDATE price_observations SET freshness = 'stale' WHERE pair = ?");
  for (const r of allRows) {
    if (Date.now() - new Date(r.observed_at).getTime() > STALE_THRESHOLD_MS) {
      markStale.run(r.pair);
    }
  }

  return { updated, errors };
}

export function getAllPrices(): PriceRecord[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM price_observations ORDER BY pair ASC').all() as Array<{
    pair: string;
    base_asset: string;
    quote_currency: string;
    price_decimal: string;
    source: string;
    freshness: 'fresh' | 'stale' | 'unavailable';
    observed_at: string;
    updated_at: string;
  }>;

  const nowMs = Date.now();
  return rows.map((r) => {
    const ageMs = nowMs - new Date(r.observed_at).getTime();
    const freshness = ageMs > STALE_THRESHOLD_MS ? 'stale' : r.freshness;
    return {
      pair: r.pair,
      baseAsset: r.base_asset,
      quoteCurrency: r.quote_currency,
      priceDecimal: r.price_decimal,
      source: r.source,
      freshness,
      observedAt: r.observed_at,
      updatedAt: r.updated_at,
    };
  });
}

export function resolveRate(base: string, quote: string): {
  rateDecimal: string | null;
  source: string;
  freshness: 'fresh' | 'stale' | 'unavailable';
  observedAt: string | null;
} {
  const b = base.toUpperCase();
  const q = quote.toUpperCase();
  if (b === q) {
    return { rateDecimal: '1.000000', source: 'identity_parity', freshness: 'fresh', observedAt: new Date().toISOString() };
  }

  const formatRate = (n: number) => (n < 0.1 ? n.toFixed(10) : n.toFixed(6));

  const prices = getAllPrices();
  const direct = prices.find((p) => p.pair === `${b}/${q}`);
  if (direct) {
    return {
      rateDecimal: direct.priceDecimal,
      source: direct.source,
      freshness: direct.freshness,
      observedAt: direct.observedAt,
    };
  }

  const inverse = prices.find((p) => p.pair === `${q}/${b}`);
  if (inverse && Number(inverse.priceDecimal) > 0) {
    return {
      rateDecimal: formatRate(1 / Number(inverse.priceDecimal)),
      source: `${inverse.source}_inverse`,
      freshness: inverse.freshness,
      observedAt: inverse.observedAt,
    };
  }

  const toUsd = (sym: string) => {
    if (sym === 'USD') {
      return { rate: 1, source: 'identity', freshness: 'fresh' as const, observedAt: new Date().toISOString() };
    }
    const dir = prices.find((p) => p.pair === `${sym}/USD`);
    if (dir && Number(dir.priceDecimal) > 0) {
      return { rate: Number(dir.priceDecimal), source: dir.source, freshness: dir.freshness, observedAt: dir.observedAt };
    }
    const inv = prices.find((p) => p.pair === `USD/${sym}`);
    if (inv && Number(inv.priceDecimal) > 0) {
      return { rate: 1 / Number(inv.priceDecimal), source: `${inv.source}_inv`, freshness: inv.freshness, observedAt: inv.observedAt };
    }
    return null;
  };

  // Triangulate via USD
  const bUsd = toUsd(b);
  const qUsd = toUsd(q);
  if (bUsd && qUsd && qUsd.rate > 0) {
    const combined = bUsd.rate / qUsd.rate;
    if (Number.isFinite(combined) && combined > 0) {
      const freshness = bUsd.freshness === 'stale' || qUsd.freshness === 'stale' ? 'stale' : 'fresh';
      return {
        rateDecimal: formatRate(combined),
        source: `${bUsd.source}+${qUsd.source}`,
        freshness,
        observedAt: bUsd.observedAt < qUsd.observedAt ? bUsd.observedAt : qUsd.observedAt,
      };
    }
  }

  return { rateDecimal: null, source: 'none', freshness: 'unavailable', observedAt: null };
}
