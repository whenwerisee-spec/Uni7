// Exact BigInt minor-unit arithmetic for UNIFIED7 double-entry ledger (zero binary floating point)

export const CURRENCY_DECIMALS: Record<string, number> = {
  CAD: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  CHF: 2,
  AUD: 2,
  JPY: 0,
  U7D: 2,
  USDC: 6,
  USDT: 6,
  USDF: 2,
  XAUT: 4,
  OP: 6,
  ARB: 6,
  LEO: 4,
  POL: 6,
  BTC: 8,
  ETH: 8,
  SOL: 8,
  MATIC: 8,
};

export function getDecimals(currency: string): number {
  return CURRENCY_DECIMALS[currency.toUpperCase()] ?? 2;
}

export function decimalToMinor(decimalStr: string | number, decimals: number): bigint {
  const raw = String(decimalStr).trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid numeric amount: ${raw}`);
  }
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '0'.repeat(decimals)).slice(0, decimals);
  const combined = BigInt(intPart + paddedFrac);
  return negative ? -combined : combined;
}

export function minorToDecimal(minor: bigint | string, decimals: number): string {
  const value = typeof minor === 'string' ? BigInt(minor) : minor;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  if (decimals === 0) {
    return (negative ? '-' : '') + abs.toString();
  }
  const str = abs.toString().padStart(decimals + 1, '0');
  const intPart = str.slice(0, str.length - decimals);
  const fracPart = str.slice(str.length - decimals);
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

export function multiplyDecimalMinor(
  amountMinor: bigint,
  sourceDecimals: number,
  rateDecimalStr: string,
  destDecimals: number
): bigint {
  // Multiply exact integer amountMinor by exact decimal rate string with high precision scaling
  const cleanRate = rateDecimalStr.trim();
  if (!/^\d+(\.\d+)?$/.test(cleanRate)) {
    throw new Error(`Invalid rate string: ${cleanRate}`);
  }
  const [rInt, rFrac = ''] = cleanRate.split('.');
  const rateScale = rFrac.length;
  const rateScaled = BigInt(rInt + rFrac);
  const scaleDivisor = 10n ** BigInt(sourceDecimals + rateScale);
  const destMultiplier = 10n ** BigInt(destDecimals);
  return (amountMinor * rateScaled * destMultiplier) / scaleDivisor;
}

export function bpsOfMinor(amountMinor: bigint, bps: number): bigint {
  return (amountMinor * BigInt(bps)) / 10000n;
}
