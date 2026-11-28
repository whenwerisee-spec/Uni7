import crypto from 'node:crypto';
import { assertWritesAllowed, getDb } from '../db.ts';
import { resolveServerSecret } from './secrets.ts';
import { recordAudit } from './audit.ts';

function decodeBase58(value: string): Buffer | null {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const ch of value) {
    const digit = alphabet.indexOf(ch);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  let body = n === 0n ? Buffer.alloc(0) : Buffer.from(n.toString(16).padStart(n.toString(16).length % 2 ? n.toString(16).length + 1 : n.toString(16).length, '0'), 'hex');
  const leading = value.match(/^1*/)?.[0].length ?? 0;
  return Buffer.concat([Buffer.alloc(leading), body]);
}

function validBase58Check(value: string): boolean {
  const decoded = decodeBase58(value);
  if (!decoded || decoded.length < 5) return false;
  const payload = decoded.subarray(0, -4);
  const checksum = decoded.subarray(-4);
  const hash = crypto.createHash('sha256').update(crypto.createHash('sha256').update(payload).digest()).digest();
  return checksum.equals(hash.subarray(0, 4));
}

function bech32Polymod(values: number[]): number {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= generators[i];
  }
  return chk >>> 0;
}

function validBitcoinBech32(value: string): boolean {
  if (value.length < 8 || value.length > 90 || (value !== value.toLowerCase() && value !== value.toUpperCase())) return false;
  const clean = value.toLowerCase();
  const pos = clean.lastIndexOf('1');
  if (pos < 1 || pos + 7 > clean.length || clean.slice(0, pos) !== 'bc') return false;
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const data = [...clean.slice(pos + 1)].map((c) => alphabet.indexOf(c));
  if (data.some((d) => d < 0)) return false;
  const hrpChars = [...clean.slice(0, pos)];
  const hrp = [...hrpChars.map((c) => c.charCodeAt(0) >> 5), 0, ...hrpChars.map((c) => c.charCodeAt(0) & 31)];
  const mod = bech32Polymod([...hrp, ...data]);
  const payload = data.slice(0, -6);
  if (!payload.length || payload[0] > 16) return false;
  return (payload[0] === 0 ? mod === 1 : mod === 0x2bc830a3);
}

export function validateAddressForNetwork(address: string, network: string): boolean {
  const clean = address.trim();
  if (network === 'bitcoin') {
    if (clean.startsWith('bc1')) return validBitcoinBech32(clean);
    if (/^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(clean)) return validBase58Check(clean);
    return false;
  }
  if (network === 'solana') {
    const decoded = decodeBase58(clean);
    return Boolean(decoded && decoded.length === 32);
  }
  if (['ethereum', 'polygon', 'arbitrum', 'optimism', 'base'].includes(network)) {
    return /^0x[a-fA-F0-9]{40}$/.test(clean);
  }
  return false;
}

export function registerWallet(params: {
  label: string;
  address: string;
  network: string;
  walletType: 'watch_only' | 'authorized_signing' | 'custodial' | 'external_provider' | 'pending_verification';
  registrationSource?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const addr = params.address.trim();
  const net = params.network.toLowerCase();

  const netRow = db.prepare('SELECT id FROM blockchain_networks WHERE id = ?').get(net);
  if (!netRow) throw new Error(`Unsupported blockchain network: ${net}`);

  if (!validateAddressForNetwork(addr, net)) {
    throw new Error(`Address format invalid for ${net} network`);
  }

  // Authorization separation: watch-only wallets can NEVER authorize transfers
  const authorizationStatus =
    params.walletType === 'watch_only'
      ? 'monitoring_only'
      : params.walletType === 'authorized_signing'
        ? 'authorized'
        : params.walletType === 'pending_verification'
          ? 'pending'
          : 'authorized';

  const id = `wal-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO wallets (id, label, address, network, wallet_type, registration_source, authorization_status, connection_health, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'healthy', ?)
  `).run(id, params.label.trim(), addr, net, params.walletType, params.registrationSource || 'manual_principal', authorizationStatus, now);

  recordAudit({
    actor: params.actor,
    action: 'WALLET_REGISTERED',
    entityType: 'wallet',
    entityId: id,
    evidenceCategory: 'blockchain_observation',
    detail: { network: net, walletType: params.walletType, authorizationStatus },
  });

  return { id, label: params.label.trim(), address: addr, network: net, walletType: params.walletType, authorizationStatus };
}

export async function checkNetworkHealth(networkId: string) {
  const db = getDb();
  const net = db.prepare('SELECT * FROM blockchain_networks WHERE id = ?').get(networkId) as {
    id: string;
    chain_type: string;
    rpc_url_env: string;
    default_rpc_url: string;
  } | undefined;
  if (!net) throw new Error('Network not found');

  const rpcUrl = resolveServerSecret(net.rpc_url_env) || net.default_rpc_url;
  const start = Date.now();
  const now = new Date().toISOString();

  try {
    let blockHeight = 0;
    if (net.chain_type === 'evm') {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
        signal: AbortSignal.timeout(5000),
      });
      const json = (await res.json()) as { result?: string; error?: { message: string } };
      if (!json.result) throw new Error(json.error?.message || 'Missing eth_blockNumber result');
      blockHeight = parseInt(json.result, 16);
    } else if (net.chain_type === 'svm') {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }),
        signal: AbortSignal.timeout(5000),
      });
      const json = (await res.json()) as { result?: number };
      if (typeof json.result !== 'number') throw new Error('Missing Solana slot');
      blockHeight = json.result;
    } else if (net.chain_type === 'utxo') {
      const res = await fetch(`${rpcUrl}/blocks/tip/height`, { signal: AbortSignal.timeout(5000) });
      const text = await res.text();
      blockHeight = parseInt(text, 10);
      if (!Number.isFinite(blockHeight)) throw new Error('Invalid BTC tip height');
    }

    const latency = Date.now() - start;
    db.prepare(`
      UPDATE blockchain_networks
      SET status = 'connected', latency_ms = ?, last_block = ?, last_checked_at = ?, last_error = NULL
      WHERE id = ?
    `).run(latency, blockHeight, now, networkId);
    return { networkId, status: 'connected', latencyMs: latency, lastBlock: blockHeight };
  } catch (err) {
    const latency = Date.now() - start;
    const msg = err instanceof Error ? err.message : 'RPC unreachable';
    db.prepare(`
      UPDATE blockchain_networks
      SET status = 'degraded', latency_ms = ?, last_checked_at = ?, last_error = ?
      WHERE id = ?
    `).run(latency, now, msg, networkId);
    return { networkId, status: 'degraded', latencyMs: latency, error: msg };
  }
}

export async function syncWalletAssets(walletId: string, actor: string) {
  const db = getDb();
  const wallet = db.prepare('SELECT * FROM wallets WHERE id = ?').get(walletId) as {
    id: string;
    address: string;
    network: string;
  } | undefined;
  if (!wallet) throw new Error('Wallet not found');

  const net = db.prepare('SELECT * FROM blockchain_networks WHERE id = ?').get(wallet.network) as {
    id: string;
    chain_type: string;
    native_symbol: string;
    rpc_url_env: string;
    default_rpc_url: string;
  };
  const rpcUrl = resolveServerSecret(net.rpc_url_env) || net.default_rpc_url;
  const now = new Date().toISOString();

  let nativeFormatted = '0.00000000';
  let nativeRaw = '0';
  let blockHeight = 0;

  try {
    if (net.chain_type === 'evm') {
      const [balRes, blkRes] = await Promise.all([
        fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [wallet.address, 'latest'] }),
          signal: AbortSignal.timeout(6000),
        }),
        fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] }),
          signal: AbortSignal.timeout(6000),
        }),
      ]);
      const balJson = (await balRes.json()) as { result?: string };
      const blkJson = (await blkRes.json()) as { result?: string };
      if (balJson.result) {
        const wei = BigInt(balJson.result);
        nativeRaw = wei.toString();
        const whole = wei / 10n ** 18n;
        const frac = (wei % 10n ** 18n).toString().padStart(18, '0').slice(0, 8);
        nativeFormatted = `${whole}.${frac}`;
      }
      if (blkJson.result) blockHeight = parseInt(blkJson.result, 16);
    } else if (net.chain_type === 'svm') {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [wallet.address] }),
        signal: AbortSignal.timeout(6000),
      });
      const json = (await res.json()) as { result?: { context?: { slot: number }; value?: number } };
      if (json.result && typeof json.result.value === 'number') {
        const lamports = BigInt(json.result.value);
        nativeRaw = lamports.toString();
        const whole = lamports / 10n ** 9n;
        const frac = (lamports % 10n ** 9n).toString().padStart(9, '0').slice(0, 8);
        nativeFormatted = `${whole}.${frac}`;
        blockHeight = json.result.context?.slot || 0;
      }
    } else if (net.chain_type === 'utxo') {
      const res = await fetch(`${rpcUrl}/address/${encodeURIComponent(wallet.address)}`, {
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          chain_stats?: { funded_txo_sum: number; spent_txo_sum: number };
        };
        const sats = BigInt((json.chain_stats?.funded_txo_sum || 0) - (json.chain_stats?.spent_txo_sum || 0));
        nativeRaw = sats.toString();
        const whole = sats / 10n ** 8n;
        const frac = (sats % 10n ** 8n).toString().padStart(8, '0');
        nativeFormatted = `${whole}.${frac}`;
      }
    }

    // Canonical identity deduplication: walletId + network + native
    const canonicalId = `${wallet.id}:${wallet.network}:native:${net.native_symbol}`;
    db.prepare(`
      INSERT INTO assets (id, canonical_id, wallet_id, network, symbol, name, contract_address, decimals, balance_raw, balance_formatted, is_verified, is_spam, source, last_synced_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, 18, ?, ?, 1, 0, 'rpc_sync', ?)
      ON CONFLICT(canonical_id) DO UPDATE SET
        balance_raw = excluded.balance_raw,
        balance_formatted = excluded.balance_formatted,
        last_synced_at = excluded.last_synced_at
    `).run(`ast-${crypto.randomUUID().slice(0, 10)}`, canonicalId, wallet.id, wallet.network, net.native_symbol, `${net.native_symbol} Native`, nativeRaw, nativeFormatted, now);

    db.prepare(`
      UPDATE wallets SET connection_health = 'healthy', last_sync_at = ?, last_block_height = ?, error_message = NULL WHERE id = ?
    `).run(now, blockHeight || null, wallet.id);

    recordAudit({
      actor,
      action: 'WALLET_SYNCED',
      entityType: 'wallet',
      entityId: wallet.id,
      evidenceCategory: 'blockchain_observation',
      detail: { network: wallet.network, nativeSymbol: net.native_symbol, balance: nativeFormatted, blockHeight },
    });

    return { walletId: wallet.id, nativeSymbol: net.native_symbol, balanceFormatted: nativeFormatted, blockHeight, syncedAt: now };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sync failed';
    db.prepare(`UPDATE wallets SET connection_health = 'error', error_message = ? WHERE id = ?`).run(msg, wallet.id);
    throw err;
  }
}

export function classifyAndRegisterToken(params: {
  walletId: string;
  network: string;
  symbol: string;
  name: string;
  contractAddress: string;
  decimals: number;
  balanceFormatted: string;
  hasVerifiedMetadata: boolean;
}) {
  const db = getDb();
  const wallet = db.prepare('SELECT id, network FROM wallets WHERE id = ?').get(params.walletId) as { id: string; network: string } | undefined;
  if (!wallet) throw new Error('Wallet not found');
  const net = params.network.toLowerCase();
  if (wallet.network !== net) throw new Error('Token network does not match wallet network');
  if (!validateAddressForNetwork(params.contractAddress, net)) throw new Error('Token contract address format invalid for network');
  const sym = params.symbol.trim().toUpperCase();
  const cleanName = params.name.trim().slice(0, 120);
  if (!sym || !cleanName) throw new Error('Token symbol and name required');
  if (!Number.isInteger(params.decimals) || params.decimals < 0 || params.decimals > 36) throw new Error('Token decimals must be between 0 and 36');

  const suspiciousPatterns = [/claim/i, /airdrop/i, /visit\\s+/i, /http/i, /\\.com/i, /\\.io/i, /reward/i, /voucher/i];
  const isSuspiciousName = suspiciousPatterns.some((rx) => rx.test(cleanName) || rx.test(sym));
  const isSpam = 1; // User-supplied metadata is not independently verified.
  const spamReason = isSuspiciousName ? 'Suspicious airdrop/URL pattern in token name' : 'Unverified token metadata; balance not observed from chain';
  const canonicalId = `${params.walletId}:${net}:${params.contractAddress.toLowerCase()}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO assets (id, canonical_id, wallet_id, network, symbol, name, contract_address, decimals, balance_raw, balance_formatted, is_verified, is_spam, spam_reason, source, last_synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '0', '0', 0, ?, ?, 'manual_metadata_unverified', ?)
    ON CONFLICT(canonical_id) DO UPDATE SET
      symbol = excluded.symbol,
      name = excluded.name,
      decimals = excluded.decimals,
      is_verified = 0,
      is_spam = 1,
      spam_reason = excluded.spam_reason,
      source = 'manual_metadata_unverified',
      last_synced_at = excluded.last_synced_at
  `).run(
    `ast-${crypto.randomUUID().slice(0, 10)}`,
    canonicalId,
    wallet.id,
    net,
    sym,
    cleanName,
    params.contractAddress,
    params.decimals,
    isSpam,
    spamReason,
    now
  );

  return { canonicalId, isSpam: true, spamReason, balanceFormatted: '0', verified: false, source: 'manual_metadata_unverified' };
}

export async function syncEvmTokenBalance(params: {
  walletId: string;
  contractAddress: string;
  symbol: string;
  name: string;
  decimals: number;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const wallet = db.prepare('SELECT * FROM wallets WHERE id = ?').get(params.walletId) as { id: string; address: string; network: string } | undefined;
  if (!wallet) throw new Error('Wallet not found');
  const network = wallet.network.toLowerCase();
  if (!['ethereum', 'base', 'arbitrum', 'optimism', 'polygon'].includes(network)) throw new Error('ERC-20 sync only supports EVM networks');
  if (!validateAddressForNetwork(params.contractAddress, network)) throw new Error('Token contract address invalid');
  if (!Number.isInteger(params.decimals) || params.decimals < 0 || params.decimals > 36) throw new Error('Token decimals must be 0–36');

  const net = db.prepare('SELECT * FROM blockchain_networks WHERE id = ?').get(network) as { rpc_url_env: string; default_rpc_url: string } | undefined;
  if (!net) throw new Error('Network RPC configuration not found');
  const rpcUrl = resolveServerSecret(net.rpc_url_env) || net.default_rpc_url;
  // Read decimals from the token contract; do not trust user-entered metadata for balance math.
  const decimalsCall = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_call', params: [{ to: params.contractAddress, data: '0x313ce567' }, 'latest'] }),
    signal: AbortSignal.timeout(8000),
  });
  if (!decimalsCall.ok) throw new Error(`RPC HTTP ${decimalsCall.status} while reading token decimals`);
  const decimalsJson = await decimalsCall.json() as { result?: string; error?: { message?: string } };
  if (!decimalsJson.result || !/^0x[0-9a-fA-F]{64}$/.test(decimalsJson.result)) throw new Error(decimalsJson.error?.message || 'Token contract returned invalid decimals');
  const observedDecimals = Number(BigInt(decimalsJson.result));
  if (!Number.isInteger(observedDecimals) || observedDecimals < 0 || observedDecimals > 36) throw new Error('On-chain token decimals out of supported range');

  const encodedWallet = wallet.address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const data = `0x70a08231${encodedWallet}`;
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: params.contractAddress, data }, 'latest'] }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const json = await response.json() as { result?: string; error?: { message?: string } };
  if (!json.result || !/^0x[0-9a-fA-F]+$/.test(json.result)) throw new Error(json.error?.message || 'RPC did not return a valid balanceOf result');
  const raw = BigInt(json.result).toString();
  const decimals = observedDecimals;
  const whole = BigInt(raw) / 10n ** BigInt(decimals);
  const fractional = decimals ? (BigInt(raw) % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '') : '';
  const formatted = fractional ? `${whole}.${fractional}` : whole.toString();
  const now = new Date().toISOString();
  const canonicalId = `${wallet.id}:${network}:${params.contractAddress.toLowerCase()}`;

  db.prepare(`
    INSERT INTO assets (id, canonical_id, wallet_id, network, symbol, name, contract_address, decimals, balance_raw, balance_formatted, is_verified, is_spam, spam_reason, source, last_synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'Token metadata not independently verified', 'rpc_erc20_balance', ?)
    ON CONFLICT(canonical_id) DO UPDATE SET
      balance_raw = excluded.balance_raw,
      balance_formatted = excluded.balance_formatted,
      source = 'rpc_erc20_balance',
      last_synced_at = excluded.last_synced_at
  `).run(`ast-${crypto.randomUUID().slice(0, 10)}`, canonicalId, wallet.id, network, params.symbol.trim().toUpperCase(), params.name.trim().slice(0, 120), params.contractAddress, decimals, raw, formatted, now);

  recordAudit({
    actor: params.actor,
    action: 'ERC20_BALANCE_OBSERVED',
    entityType: 'asset',
    entityId: canonicalId,
    evidenceCategory: 'blockchain_observation',
    detail: { network, contractAddress: params.contractAddress, balanceRaw: raw, decimals, observedAt: now, source: 'rpc_eth_call_balanceOf' },
  });
  return { walletId: wallet.id, network, contractAddress: params.contractAddress, symbol: params.symbol, balanceRaw: raw, balanceFormatted: formatted, observedAt: now, source: 'rpc_eth_call_balanceOf', metadataVerified: false };
}

export async function estimateNetworkFee(networkId: string) {
  const db = getDb();
  const net = db.prepare('SELECT * FROM blockchain_networks WHERE id = ?').get(networkId) as {
    id: string;
    name: string;
    chain_type: string;
    native_symbol: string;
    rpc_url_env: string;
    default_rpc_url: string;
  } | undefined;
  if (!net) throw new Error('Network not found');

  const rpcUrl = resolveServerSecret(net.rpc_url_env) || net.default_rpc_url;

  if (net.chain_type === 'evm') {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_gasPrice', params: [] }),
      signal: AbortSignal.timeout(5000),
    });
    const json = (await res.json()) as { result?: string };
    if (!json.result) throw new Error('Unable to query eth_gasPrice');
    const wei = BigInt(json.result);
    const gwei = (Number(wei) / 1e9).toFixed(2);
    const estTransferNative = ((Number(wei) * 21000) / 1e18).toFixed(6);
    return {
      networkId: net.id,
      unit: 'Gwei',
      baseFee: gwei,
      estimatedStandardTransfer: `${estTransferNative} ${net.native_symbol}`,
      observedAt: new Date().toISOString(),
    };
  }

  if (net.chain_type === 'utxo') {
    const res = await fetch(`${rpcUrl}/fee-estimates`, { signal: AbortSignal.timeout(5000) });
    const json = (await res.json()) as Record<string, number>;
    const satPerVb = json['3'] || json['6'] || 10;
    const estBtc = ((satPerVb * 140) / 1e8).toFixed(8);
    return {
      networkId: net.id,
      unit: 'sat/vB',
      baseFee: satPerVb.toFixed(1),
      estimatedStandardTransfer: `${estBtc} BTC`,
      observedAt: new Date().toISOString(),
    };
  }

  // Solana
  return {
    networkId: net.id,
    unit: 'lamports',
    baseFee: '5000',
    estimatedStandardTransfer: '0.000005 SOL',
    observedAt: new Date().toISOString(),
  };
}

export async function lookupTransactionOnChain(networkId: string, txHash: string) {
  const db = getDb();
  const net = db.prepare('SELECT * FROM blockchain_networks WHERE id = ?').get(networkId) as {
    id: string;
    chain_type: string;
    rpc_url_env: string;
    default_rpc_url: string;
  } | undefined;
  if (!net) throw new Error('Network not found');

  const cleanHash = txHash.trim();
  if (!cleanHash) throw new Error('Transaction hash required');
  const rpcUrl = resolveServerSecret(net.rpc_url_env) || net.default_rpc_url;

  if (net.chain_type === 'evm') {
    const [rcptRes, blkRes] = await Promise.all([
      fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [cleanHash] }),
        signal: AbortSignal.timeout(6000),
      }),
      fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] }),
        signal: AbortSignal.timeout(6000),
      }),
    ]);
    const rcptJson = (await rcptRes.json()) as { result?: { blockNumber?: string; status?: string; gasUsed?: string } | null };
    const blkJson = (await blkRes.json()) as { result?: string };

    if (!rcptJson.result) {
      return { networkId, txHash: cleanHash, found: false, status: 'pending_or_not_found', confirmations: 0 };
    }
    const txBlock = rcptJson.result.blockNumber ? parseInt(rcptJson.result.blockNumber, 16) : 0;
    const tipBlock = blkJson.result ? parseInt(blkJson.result, 16) : txBlock;
    const confirmations = txBlock > 0 ? Math.max(1, tipBlock - txBlock + 1) : 0;
    return {
      networkId,
      txHash: cleanHash,
      found: true,
      status: rcptJson.result.status === '0x1' ? 'confirmed' : 'reverted',
      blockNumber: txBlock,
      confirmations,
      gasUsed: rcptJson.result.gasUsed ? parseInt(rcptJson.result.gasUsed, 16) : null,
    };
  }

  if (net.chain_type === 'utxo') {
    const res = await fetch(`${rpcUrl}/tx/${encodeURIComponent(cleanHash)}/status`, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return { networkId, txHash: cleanHash, found: false, status: 'not_found', confirmations: 0 };
    const json = (await res.json()) as { confirmed: boolean; block_height?: number };
    return {
      networkId,
      txHash: cleanHash,
      found: true,
      status: json.confirmed ? 'confirmed' : 'mempool_unconfirmed',
      blockNumber: json.block_height ?? null,
      confirmations: json.confirmed ? 1 : 0,
    };
  }

  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignatureStatuses', params: [[cleanHash]] }),
    signal: AbortSignal.timeout(6000),
  });
  const json = (await res.json()) as { result?: { value?: Array<{ confirmations: number | null; confirmationStatus: string; err: unknown } | null> } };
  const entry = json.result?.value?.[0];
  if (!entry) return { networkId, txHash: cleanHash, found: false, status: 'not_found', confirmations: 0 };
  return {
    networkId,
    txHash: cleanHash,
    found: true,
    status: entry.err ? 'failed' : entry.confirmationStatus || 'confirmed',
    confirmations: entry.confirmations ?? 32,
  };
}
