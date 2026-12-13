import crypto from 'node:crypto';
import { getDb } from '../db.ts';
import { registerWallet, validateAddressForNetwork } from './blockchain.ts';

const NETWORK_ALIASES: Record<string, string> = {
  ethereum: 'ethereum', 'ethereum mainnet': 'ethereum', eth: 'ethereum', 'chainid:1': 'ethereum',
  base: 'base', 'base mainnet': 'base', 'chainid:8453': 'base',
  arbitrum: 'arbitrum', 'arbitrum one': 'arbitrum', 'chainid:42161': 'arbitrum',
  optimism: 'optimism', 'op mainnet': 'optimism', 'chainid:10': 'optimism',
  polygon: 'polygon', 'polygon pos': 'polygon', 'chainid:137': 'polygon',
  bitcoin: 'bitcoin', btc: 'bitcoin', 'bitcoin mainnet': 'bitcoin',
  solana: 'solana', sol: 'solana', 'solana mainnet': 'solana',
};

function networkFor(entry: Record<string, unknown>): string | null {
  const raw = String(entry.network ?? entry.networkId ?? entry.coinSymbol ?? entry.symbol ?? '').trim().toLowerCase();
  if (NETWORK_ALIASES[raw]) return NETWORK_ALIASES[raw];
  const chainId = entry.chainId;
  if (chainId !== undefined && NETWORK_ALIASES[`chainid:${String(chainId)}`]) return NETWORK_ALIASES[`chainid:${String(chainId)}`];
  return null;
}

export function importWatchOnlyWalletBackup(input: unknown, actor: string) {
  const root = input as Record<string, unknown>;
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('Backup must be a JSON object');
  if (root.schema && !String(root.schema).startsWith('unified6.wallet-backup.')) throw new Error('Unsupported wallet backup schema');

  const entries = Array.isArray(root.vaultAddresses) ? root.vaultAddresses : Array.isArray(root.wallets) ? root.wallets : null;
  if (!entries) throw new Error('Backup must contain vaultAddresses or wallets array');
  const db = getDb();
  const added: Array<{ id: string; network: string; label: string }> = [];
  const skipped: Array<{ label: string; network: string | null; reason: string }> = [];
  const quarantined: Array<{ label: string; network: string | null; reason: string }> = [];

  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      skipped.push({ label: 'unnamed', network: null, reason: 'Malformed address entry' });
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const label = String(entry.label ?? entry.name ?? entry.id ?? 'Imported wallet').trim().slice(0, 120);
    const address = String(entry.address ?? '').trim();
    const network = networkFor(entry);
    if (!network) {
      quarantined.push({ label, network: null, reason: 'Unsupported or ambiguous network mapping' });
      continue;
    }
    if (!validateAddressForNetwork(address, network)) {
      quarantined.push({ label, network, reason: 'Address validation failed; not registered' });
      continue;
    }
    const exists = db.prepare('SELECT id FROM wallets WHERE lower(address)=lower(?) AND network=?').get(address, network) as { id: string } | undefined;
    if (exists) {
      skipped.push({ label, network, reason: 'Address already registered; existing record preserved' });
      continue;
    }
    try {
      const wallet = registerWallet({
        label,
        address,
        network,
        walletType: 'watch_only',
        registrationSource: 'wallet_backup_import',
        actor,
      });
      added.push({ id: wallet.id, network, label });
    } catch (e) {
      skipped.push({ label, network, reason: e instanceof Error ? e.message : 'Registration failed' });
    }
  }

  return {
    importId: `wbi-${crypto.randomUUID()}`,
    importedAt: new Date().toISOString(),
    mode: 'watch_only_registry_import',
    added,
    skipped,
    quarantined,
    totals: { submitted: entries.length, added: added.length, skipped: skipped.length, quarantined: quarantined.length },
    note: 'Backup labels/status flags are not treated as proof of ownership, verification, or signing authority. Existing records were not modified.',
  };
}
