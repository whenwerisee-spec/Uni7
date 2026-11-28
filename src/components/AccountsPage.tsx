import React, { useEffect, useState } from 'react';
import { Download, PlusCircle, ArrowRightLeft, Printer, Coins } from 'lucide-react';
import { apiRequest, downloadWithAuth } from '../lib/api';
import type { DigitalCurrencyPolicy, PortfolioResponse } from '../types/unified7';

interface AccountsPageProps {
  portfolio: PortfolioResponse;
  onRefresh: () => Promise<void>;
}

export const AccountsPage: React.FC<AccountsPageProps> = ({ portfolio, onRefresh }) => {
  const [fundAccId, setFundAccId] = useState(portfolio.accounts[0]?.id || 'acc-cad');
  const [fundAmount, setFundAmount] = useState('10000.00');
  const [fundRef, setFundRef] = useState('');
  const [newCurrency, setNewCurrency] = useState('SGD');
  const [newName, setNewName] = useState('SGD Operating Account');
  const [newKind, setNewKind] = useState<'fiat' | 'digital_internal'>('fiat');
  const [xferSrc, setXferSrc] = useState(portfolio.accounts[0]?.id || 'acc-cad');
  const [xferDst, setXferDst] = useState(portfolio.accounts[1]?.id || 'acc-usd');
  const [xferAmount, setXferAmount] = useState('500.00');
  const [u7dPolicy, setU7dPolicy] = useState<DigitalCurrencyPolicy | null>(null);
  const [u7dAmount, setU7dAmount] = useState('1000.00');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadU7dPolicy = async () => {
    const res = await apiRequest<DigitalCurrencyPolicy>('/digital-currency');
    setU7dPolicy(res);
  };

  useEffect(() => {
    loadU7dPolicy().catch(() => undefined);
  }, []);

  const handleFund = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ txId: string }>('/accounts/fund', {
        method: 'POST',
        body: JSON.stringify({
          accountId: fundAccId,
          amountDecimal: fundAmount,
          reference: fundRef || undefined,
        }),
      });
      await onRefresh();
      setFeedback(`Capital funding settled via ledger entry ${res.txId}.`);
      setFundRef('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Funding failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ id: string; currency: string }>('/accounts/create', {
        method: 'POST',
        body: JSON.stringify({ currency: newCurrency, name: newName, kind: newKind }),
      });
      await onRefresh();
      setFeedback(`Created ${res.currency} account (${res.id}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Account creation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleInternalTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ txId: string }>('/accounts/transfer-internal', {
        method: 'POST',
        body: JSON.stringify({
          sourceAccountId: xferSrc,
          destAccountId: xferDst,
          amountDecimal: xferAmount,
        }),
      });
      await onRefresh();
      setFeedback(`Internal transfer settled (${res.txId}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transfer failed');
    } finally {
      setBusy(false);
    }
  };

  const handleU7dAction = async (mode: 'issue' | 'redeem') => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ txId: string; policy: DigitalCurrencyPolicy }>(`/digital-currency/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ amountDecimal: u7dAmount, reserveAccountId: 'acc-usd' }),
      });
      setU7dPolicy(res.policy);
      await onRefresh();
      setFeedback(
        mode === 'issue'
          ? `Issued ${u7dAmount} U7D backed 1:1 by reserved USD (${res.txId}).`
          : `Redeemed ${u7dAmount} U7D back to available USD reserve (${res.txId}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `U7D ${mode} failed`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Universal Multi-Currency & Digital Accounts
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Segregated fiat accounts, UNIFIED7 internal digital currency (U7D), and custody ledgers with Available, Pending, Reserved, Locked, and Settled buckets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print shrink-0">
          <button
            type="button"
            onClick={() => downloadWithAuth('/statements/export?format=csv', 'unified7-statement.csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => downloadWithAuth('/statements/export?format=json', 'unified7-statement.json')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Statement</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300">
          {feedback}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Full Account Balances Grid */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                <th className="py-3 px-6 font-medium">Account</th>
                <th className="py-3 px-4 font-medium">Kind · Status</th>
                <th className="py-3 px-4 font-medium text-right">Available</th>
                <th className="py-3 px-4 font-medium text-right">Pending</th>
                <th className="py-3 px-4 font-medium text-right">Reserved</th>
                <th className="py-3 px-4 font-medium text-right">Locked</th>
                <th className="py-3 px-6 font-medium text-right">Settled</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {portfolio.accounts.map((acc) => (
                <tr key={acc.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-6">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{acc.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">{acc.code}</div>
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                    {acc.currency} · {acc.kind === 'fiat' ? 'Fiat' : acc.kind === 'digital_internal' ? 'Internal Digital' : 'Crypto Custody'} · {acc.status}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{acc.availableFormatted}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{acc.pendingFormatted}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">{acc.reservedFormatted}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">{acc.lockedFormatted}</td>
                  <td className="py-3 px-6 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{acc.settledFormatted}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Action Forms: Deposit Capital, Internal Transfer, Add Extensible Currency */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 no-print">
        <form onSubmit={handleFund} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <PlusCircle className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Fund / Deposit Capital</h2>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Target Account</label>
            <select
              value={fundAccId}
              onChange={(e) => setFundAccId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {portfolio.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.currency} — {a.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Amount</label>
            <input
              type="text"
              value={fundAmount}
              onChange={(e) => setFundAmount(e.target.value)}
              required
              className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">External Reference (Optional)</label>
            <input
              type="text"
              value={fundRef}
              onChange={(e) => setFundRef(e.target.value)}
              placeholder="WIRE-2026-01"
              className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 px-4 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg transition-colors cursor-pointer"
          >
            Credit Settled Capital
          </button>
        </form>

        <form onSubmit={handleInternalTransfer} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Same-Currency Internal Transfer</h2>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Source Account</label>
            <select
              value={xferSrc}
              onChange={(e) => setXferSrc(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {portfolio.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.currency} — {a.name} ({a.availableFormatted})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Destination Account</label>
            <select
              value={xferDst}
              onChange={(e) => setXferDst(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {portfolio.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.currency} — {a.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Amount</label>
            <input
              type="text"
              value={xferAmount}
              onChange={(e) => setXferAmount(e.target.value)}
              required
              className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 px-4 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          >
            Execute Internal Transfer
          </button>
        </form>

        <form onSubmit={handleCreateAccount} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <PlusCircle className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Add Extensible Currency Account</h2>
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Currency Code</label>
            <input
              type="text"
              value={newCurrency}
              onChange={(e) => setNewCurrency(e.target.value.toUpperCase())}
              maxLength={6}
              required
              className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Account Label</label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Classification</label>
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as 'fiat' | 'digital_internal')}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              <option value="fiat">Fiat Currency Account</option>
              <option value="digital_internal">Internal Digital Currency</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 px-4 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          >
            Create Currency Account
          </button>
        </form>
      </div>

      {/* UNIFIED7 Internal Digital Currency (U7D) Governance */}
      {u7dPolicy && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5 no-print">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div className="flex items-center gap-2">
              <Coins className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {u7dPolicy.name} ({u7dPolicy.symbol}) Governance
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">{u7dPolicy.denomination} · {u7dPolicy.redemptionModel}</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Supply Cap</div>
              <div className="font-mono tabular-nums font-semibold mt-0.5">{u7dPolicy.maxSupplyFormatted} U7D</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Total Issued</div>
              <div className="font-mono tabular-nums font-semibold mt-0.5">{u7dPolicy.totalIssuedFormatted} U7D</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Redeemed</div>
              <div className="font-mono tabular-nums font-semibold mt-0.5">{u7dPolicy.totalRedeemedFormatted} U7D</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Circulating</div>
              <div className="font-mono tabular-nums font-semibold mt-0.5 text-teal-700 dark:text-teal-400">{u7dPolicy.circulatingSupplyFormatted} U7D</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">USD Operating Backing</div>
              <div className="font-mono tabular-nums font-semibold mt-0.5">{u7dPolicy.reserveAvailableFormatted} USD</div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="sm:w-56">
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">U7D Governance Amount</label>
              <input
                type="text"
                value={u7dAmount}
                onChange={(e) => setU7dAmount(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleU7dAction('issue')}
              className="px-4 py-2 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg cursor-pointer whitespace-nowrap"
            >
              Issue U7D (Lock 1:1 USD Reserve)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleU7dAction('redeem')}
              className="px-4 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              Redeem U7D (Release USD)
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
