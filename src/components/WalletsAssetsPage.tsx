import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, Plus, Search } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { DiscoveredAsset, NetworkRecord, WalletRecord } from '../types/unified7';

interface WalletsAssetsPageProps {
  onPortfolioChanged: () => Promise<void>;
}

export const WalletsAssetsPage: React.FC<WalletsAssetsPageProps> = ({ onPortfolioChanged }) => {
  const [wallets, setWallets] = useState<WalletRecord[]>([]);
  const [networks, setNetworks] = useState<NetworkRecord[]>([]);
  const [assets, setAssets] = useState<DiscoveredAsset[]>([]);
  const [label, setLabel] = useState('');
  const [address, setAddress] = useState('');
  const [network, setNetwork] = useState('ethereum');
  const [walletType, setWalletType] = useState<
    'watch_only' | 'authorized_signing' | 'custodial' | 'external_provider' | 'pending_verification'
  >('watch_only');
  const [tokenWalletId, setTokenWalletId] = useState('');
  const [tokenSymbol, setTokenSymbol] = useState('USDC');
  const [tokenName, setTokenName] = useState('USD Coin');
  const [tokenContract, setTokenContract] = useState('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
  const [backupJson, setBackupJson] = useState('');
  const [feeMap, setFeeMap] = useState<Record<string, { unit: string; baseFee: string; estimatedStandardTransfer: string }>>({});
  const [lookupNetwork, setLookupNetwork] = useState('ethereum');
  const [lookupHash, setLookupHash] = useState('');
  const [lookupResult, setLookupResult] = useState<{
    found: boolean;
    status: string;
    confirmations: number;
    blockNumber?: number | null;
    gasUsed?: number | null;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    const data = await apiRequest<{ wallets: WalletRecord[]; networks: NetworkRecord[]; assets: DiscoveredAsset[] }>('/wallets');
    setWallets(data.wallets);
    setNetworks(data.networks);
    setAssets(data.assets);
    if (!tokenWalletId && data.wallets[0]) setTokenWalletId(data.wallets[0].id);
  };

  useEffect(() => {
    loadData().catch((err) => setError(err instanceof Error ? err.message : 'Failed to load wallets'));
  }, []);

  const handleRegisterWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusyId('register');
    try {
      await apiRequest('/wallets', {
        method: 'POST',
        body: JSON.stringify({ label, address, network, walletType }),
      });
      setLabel('');
      setAddress('');
      await loadData();
      setMessage('Wallet registered with strict authorization separation.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncWallet = async (id: string) => {
    setBusyId(id);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ nativeSymbol: string; balanceFormatted: string }>(`/wallets/${id}/sync`, { method: 'POST' });
      await loadData();
      await onPortfolioChanged();
      setMessage(`Synced ${res.nativeSymbol} on-chain balance: ${res.balanceFormatted}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Wallet RPC sync failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleCheckNetwork = async (id: string) => {
    setBusyId(`net-${id}`);
    setError(null);
    try {
      await apiRequest(`/networks/${id}/check`, { method: 'POST' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network health check failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleEstimateFee = async (id: string) => {
    setBusyId(`fee-${id}`);
    setError(null);
    try {
      const fee = await apiRequest<{ unit: string; baseFee: string; estimatedStandardTransfer: string }>(`/networks/${id}/fees`);
      setFeeMap((prev) => ({ ...prev, [id]: fee }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fee estimation failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleTxLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyId('tx-lookup');
    setError(null);
    try {
      const res = await apiRequest<{
        found: boolean;
        status: string;
        confirmations: number;
        blockNumber?: number | null;
        gasUsed?: number | null;
      }>(`/networks/${lookupNetwork}/tx-lookup`, {
        method: 'POST',
        body: JSON.stringify({ txHash: lookupHash }),
      });
      setLookupResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transaction lookup failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleDiscoverToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusyId('token-sync');
    try {
      const w = wallets.find((item) => item.id === tokenWalletId);
      const res = await apiRequest<{ balanceFormatted: string; balanceRaw: string; metadataVerified: boolean }>('/assets/sync-token-balance', {
        method: 'POST',
        body: JSON.stringify({
          walletId: tokenWalletId,
          contractAddress: tokenContract,
          symbol: tokenSymbol,
          name: tokenName,
          decimals: 6,
        }),
      });
      await loadData();
      await onPortfolioChanged();
      setMessage(`Observed live ${res.balanceFormatted} ${tokenSymbol} on ${w?.network ?? 'network'} by read-only RPC. Metadata remains unverified.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Live token balance lookup failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleImportBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusyId('backup-import');
    try {
      const parsed = JSON.parse(backupJson);
      const res = await apiRequest<{ totals: { submitted: number; added: number; skipped: number; quarantined: number } }>('/wallets/import-backup', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      await loadData();
      setMessage(`Backup processed: ${res.totals.added} added watch-only, ${res.totals.skipped} skipped, ${res.totals.quarantined} quarantined of ${res.totals.submitted} entries. No signing keys imported.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup import failed. Confirm valid JSON.');
    } finally {
      setBusyId(null);
    }
  };

  const verifiedAssets = assets.filter((a) => a.is_spam === 0);
  const quarantinedAssets = assets.filter((a) => a.is_spam === 1);

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-6">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Wallet Registry, Blockchain Networks & Token Discovery
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Watch-only addresses are strictly separated from signing authorization. Assets are canonically deduplicated by network and contract address.
        </p>
      </div>

      {message && (
        <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-300">
          {error}
        </div>
      )}

      <form onSubmit={handleImportBackup} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Import Wallet Backup (Watch-Only)</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">Paste backup JSON. No seed phrase/private keys/signing authorization are accepted. Existing wallet records are preserved; invalid/ambiguous entries are quarantined.</p>
        <textarea value={backupJson} onChange={(e) => setBackupJson(e.target.value)} required rows={5} placeholder="Paste wallet backup JSON…" className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg" />
        <button type="submit" disabled={busyId === 'backup-import'} className="py-2 px-4 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg disabled:opacity-50">{busyId === 'backup-import' ? 'Importing…' : 'Import Watch-Only Addresses'}</button>
      </form>

      {/* Registered Wallets + Register Form */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Registered Wallets</h2>
          </div>
          {wallets.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
              No external wallets registered yet. Register a watch-only or signing address, or upload a wallet registry file in Folder Vault.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {wallets.map((w) => (
                <div key={w.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="font-medium text-sm text-slate-900 dark:text-slate-100">{w.label}</div>
                    <div className="font-mono text-xs text-slate-600 dark:text-slate-400 truncate mt-0.5">{w.address}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {w.network} · {w.wallet_type.replace('_', ' ')} · Auth: {w.authorization_status.replace('_', ' ')} ·{' '}
                      {w.last_sync_at ? `Synced ${new Date(w.last_sync_at).toLocaleTimeString()}` : 'Not synced yet'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSyncWallet(w.id)}
                    disabled={busyId === w.id}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busyId === w.id ? 'animate-spin' : ''}`} />
                    <span>Sync On-Chain</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <form onSubmit={handleRegisterWallet} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Plus className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Register Wallet Address</h2>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Wallet Label</label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Hardware Cold Vault"
              required
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Network</label>
            <select
              value={network}
              onChange={(e) => setNetwork(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {networks.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name} ({n.native_symbol})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Public Address</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x... / bc1... / Solana base58"
              required
              className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Classification</label>
            <select
              value={walletType}
              onChange={(e) =>
                setWalletType(
                  e.target.value as 'watch_only' | 'authorized_signing' | 'custodial' | 'external_provider' | 'pending_verification'
                )
              }
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              <option value="watch_only">Watch-Only (Monitoring Only)</option>
              <option value="authorized_signing">Authorized Signing Wallet</option>
              <option value="custodial">Custodial Account</option>
              <option value="external_provider">External Provider Account</option>
              <option value="pending_verification">Imported Awaiting Verification</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={busyId === 'register'}
            className="w-full py-2 px-4 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg cursor-pointer"
          >
            Register Address
          </button>
        </form>
      </div>

      {/* Blockchain Network Health Matrix */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Blockchain Network Engine Health</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                <th className="py-3 px-6 font-medium">Network</th>
                <th className="py-3 px-4 font-medium">Type · Native</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Block / Slot</th>
                <th className="py-3 px-4 font-medium text-right">RPC Latency</th>
                <th className="py-3 px-4 font-medium text-right">Live Fee Est.</th>
                <th className="py-3 px-6 font-medium text-right">Probe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {networks.map((n) => (
                <tr key={n.id}>
                  <td className="py-3 px-6 font-medium text-slate-900 dark:text-slate-100">{n.name}</td>
                  <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400 font-mono">
                    {n.chain_type.toUpperCase()} · {n.native_symbol}
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <span className={n.status === 'connected' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                      {n.status}
                    </span>
                    {n.last_error && <span className="text-slate-500 ml-2">({n.last_error})</span>}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                    {n.last_block ? n.last_block.toLocaleString() : '—'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                    {n.latency_ms !== null ? `${n.latency_ms} ms` : '—'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                    {feeMap[n.id] ? `${feeMap[n.id].baseFee} ${feeMap[n.id].unit} (${feeMap[n.id].estimatedStandardTransfer})` : '—'}
                  </td>
                  <td className="py-3 px-6 text-right space-x-3">
                    <button
                      type="button"
                      onClick={() => handleEstimateFee(n.id)}
                      disabled={busyId === `fee-${n.id}`}
                      className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                    >
                      {busyId === `fee-${n.id}` ? '...' : 'Est. Fee'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCheckNetwork(n.id)}
                      disabled={busyId === `net-${n.id}`}
                      className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      {busyId === `net-${n.id}` ? 'Checking...' : 'Test RPC'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* On-Chain Transaction Confirmation Lookup */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Search className="w-4 h-4 text-teal-700 dark:text-teal-400" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">On-Chain Transaction Confirmation Lookup</h2>
        </div>
        <form onSubmit={handleTxLookup} className="flex flex-col sm:flex-row gap-3">
          <select
            value={lookupNetwork}
            onChange={(e) => setLookupNetwork(e.target.value)}
            className="sm:w-48 px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
          >
            {networks.map((n) => (
              <option key={n.id} value={n.id}>{n.name}</option>
            ))}
          </select>
          <input
            type="text"
            value={lookupHash}
            onChange={(e) => setLookupHash(e.target.value)}
            placeholder="Paste 0x transaction hash, BTC txid, or Solana signature"
            required
            className="flex-1 px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
          />
          <button
            type="submit"
            disabled={busyId === 'tx-lookup'}
            className="px-4 py-2 text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg cursor-pointer whitespace-nowrap"
          >
            {busyId === 'tx-lookup' ? 'Querying RPC...' : 'Verify On-Chain'}
          </button>
        </form>
        {lookupResult && (
          <div className="text-xs font-mono p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-wrap gap-6">
            <span>Found: {String(lookupResult.found)}</span>
            <span>Status: {lookupResult.status}</span>
            <span>Confirmations: {lookupResult.confirmations}</span>
            {lookupResult.blockNumber !== undefined && lookupResult.blockNumber !== null && (
              <span>Block: {lookupResult.blockNumber}</span>
            )}
            {lookupResult.gasUsed !== undefined && lookupResult.gasUsed !== null && (
              <span>Gas Used: {lookupResult.gasUsed.toLocaleString()}</span>
            )}
          </div>
        )}
      </div>

      {/* Token Discovery & Spam Quarantine */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Aggregated Assets & Spam Quarantine</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Canonical IDs prevent double counting across providers. Unverified or airdrop-spam contracts are quarantined automatically.
            </p>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {verifiedAssets.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
                No verified on-chain assets synchronized yet. Register a wallet and click Sync On-Chain.
              </p>
            ) : (
              verifiedAssets.map((a) => (
                <div key={a.id} className="py-2.5 flex items-center justify-between text-sm">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {a.symbol} · {a.name}
                    </div>
                    <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {a.network} · {a.contract_address || 'native'}
                    </div>
                  </div>
                  <div className="font-mono tabular-nums font-medium">{a.balance_formatted}</div>
                </div>
              ))
            )}
          </div>

          {quarantinedAssets.length > 0 && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-400 mb-2">
                <ShieldAlert className="w-4 h-4" />
                <span>Quarantined / Unverified Tokens ({quarantinedAssets.length})</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {quarantinedAssets.map((q) => (
                  <div key={q.id} className="py-2 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-medium text-slate-700 dark:text-slate-300">{q.symbol} ({q.name})</span>
                      <span className="text-amber-700 dark:text-amber-400 ml-2">· {q.spam_reason}</span>
                    </div>
                    <span className="font-mono text-slate-500">Excluded from valuation</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <form onSubmit={handleDiscoverToken} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Read-Only Token Balance Scanner</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">Queries ERC-20 balanceOf and decimals directly from the selected network RPC. User-provided balance values are never accepted. Token metadata remains unverified.</p>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Wallet</label>
            <select value={tokenWalletId} onChange={(e) => setTokenWalletId(e.target.value)} required className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg">
              {wallets.length === 0 && <option value="">Register a wallet first</option>}
              {wallets.map((w) => <option key={w.id} value={w.id}>{w.label} ({w.network})</option>)}
            </select>
          </div>
          <input type="text" value={tokenSymbol} onChange={(e) => setTokenSymbol(e.target.value)} placeholder="Symbol (label only)" required className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg" />
          <input type="text" value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="Token name (label only)" required className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg" />
          <input type="text" value={tokenContract} onChange={(e) => setTokenContract(e.target.value)} placeholder="Contract address" required className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg" />
          <button type="submit" disabled={wallets.length === 0 || busyId === 'token-sync'} className="w-full py-2 px-4 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer">
            {busyId === 'token-sync' ? 'Reading from RPC…' : 'Sync Live Token Balance'}
          </button>
        </form>>
      </div>
    </div>
  );
};
