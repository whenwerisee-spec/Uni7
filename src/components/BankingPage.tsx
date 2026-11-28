import React, { useEffect, useState } from 'react';
import { Landmark, Send, Plus, Download, FileCode2 } from 'lucide-react';
import { apiRequest, downloadWithAuth } from '../lib/api';
import type { BankDestination, PortfolioResponse, TransferRecord } from '../types/unified7';

interface BankingPageProps {
  portfolio: PortfolioResponse;
  onRefresh: () => Promise<void>;
}

interface RailInfo {
  label: string;
  country: string;
  currencies: string[];
  feeMinor: string;
  eta: string;
}

export const BankingPage: React.FC<BankingPageProps> = ({ portfolio, onRefresh }) => {
  const [destinations, setDestinations] = useState<BankDestination[]>([]);
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [rails, setRails] = useState<Record<string, RailInfo>>({});

  // Add Bank Destination form
  const [label, setLabel] = useState('');
  const [institutionName, setInstitutionName] = useState('');
  const [country, setCountry] = useState('CA');
  const [currency, setCurrency] = useState('CAD');
  const [rail, setRail] = useState('interac_etransfer');
  const [accountNumber, setAccountNumber] = useState('');
  const [routingNumber, setRoutingNumber] = useState('');
  const [recipientHandle, setRecipientHandle] = useState('');

  // Cash-Out form
  const fiatAccounts = portfolio.accounts.filter((a) => a.kind === 'fiat');
  const [wdrAccId, setWdrAccId] = useState(fiatAccounts[0]?.id || 'acc-cad');
  const [wdrDestId, setWdrDestId] = useState('');
  const [wdrAmount, setWdrAmount] = useState('1000.00');
  const [authSecret, setAuthSecret] = useState('');

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadBanking = async () => {
    const data = await apiRequest<{
      destinations: BankDestination[];
      transfers: TransferRecord[];
      rails: Record<string, RailInfo>;
    }>('/banking');
    setDestinations(data.destinations);
    setTransfers(data.transfers);
    setRails(data.rails);
    if (!wdrDestId && data.destinations[0]) setWdrDestId(data.destinations[0].id);
  };

  useEffect(() => {
    loadBanking().catch(() => undefined);
  }, []);

  // Poll pending transfers automatically every 3 seconds
  useEffect(() => {
    const hasPending = transfers.some((t) => ['submitted', 'accepted', 'processing'].includes(t.status));
    if (!hasPending) return;
    const timer = setInterval(() => {
      loadBanking().then(() => onRefresh()).catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [transfers]);

  const handleAddDest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiRequest('/banking/destinations', {
        method: 'POST',
        body: JSON.stringify({
          label,
          institutionName,
          country,
          currency,
          rail,
          accountNumber,
          routingNumber,
          recipientHandle: recipientHandle || undefined,
        }),
      });
      setLabel('');
      setInstitutionName('');
      setAccountNumber('');
      setRoutingNumber('');
      await loadBanking();
      setMessage('Verified personal bank destination added.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add destination');
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ transfer: TransferRecord }>('/banking/withdraw', {
        method: 'POST',
        body: JSON.stringify({
          accountId: wdrAccId,
          destinationId: wdrDestId,
          amountDecimal: wdrAmount,
          authorizationSecret: authSecret,
        }),
      });
      setAuthSecret('');
      await loadBanking();
      await onRefresh();
      setMessage(`Withdrawal submitted (${res.transfer.provider_ref}). Funds reserved pending bank settlement.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Withdrawal failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDraftWithdrawal = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ transfer: TransferRecord }>('/banking/draft', {
        method: 'POST',
        body: JSON.stringify({
          accountId: wdrAccId,
          destinationId: wdrDestId,
          amountDecimal: wdrAmount,
        }),
      });
      await loadBanking();
      setMessage(`Saved withdrawal draft ${res.transfer.id} (awaiting explicit Principal authorization).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Draft save failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAuthorizeDraft = async (id: string) => {
    if (!authSecret) {
      setError('Enter your Principal password or 6-digit MFA code in the Principal Authorization field first to authorize this draft.');
      return;
    }
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ transfer: TransferRecord }>(`/banking/transfers/${id}/authorize`, {
        method: 'POST',
        body: JSON.stringify({ authorizationSecret: authSecret }),
      });
      setAuthSecret('');
      await loadBanking();
      await onRefresh();
      setMessage(`Authorized draft -> dispatched ${res.transfer.provider_ref}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Draft authorization failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceStatus = async (id: string, nextStatus: 'settled' | 'failed') => {
    setError(null);
    try {
      await apiRequest(`/banking/transfers/${id}/advance`, {
        method: 'POST',
        body: JSON.stringify({ nextStatus }),
      });
      await loadBanking();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    }
  };

  const selectedAcc = fiatAccounts.find((a) => a.id === wdrAccId);
  const selectedDest = destinations.find((d) => d.id === wdrDestId);
  const currencyMismatch = Boolean(selectedAcc && selectedDest && selectedAcc.currency !== selectedDest.currency);

  const downloadReceipt = (t: TransferRecord) => {
    const blob = new Blob([JSON.stringify({ receiptType: 'UNIFIED7_WITHDRAWAL_RECEIPT', ...t }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `withdrawal-${t.provider_ref || t.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Banking Control Center & Cash-Out Rails
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Canadian Interac e-Transfer, EFT, US ACH/Wire, and Wise cross-border destinations. Currency compatibility is strictly enforced without silent conversion.
          </p>
        </div>
        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono shrink-0">
          Daily Principal Cap: {portfolio.principal.dailyWithdrawalLimitFormatted} / day
        </div>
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Cash-Out Withdrawal Form */}
        <form onSubmit={handleWithdraw} className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Send className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Initiate Bank Cash-Out</h2>
          </div>

          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Source Fiat Account</label>
            <select
              value={wdrAccId}
              onChange={(e) => setWdrAccId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {fiatAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.currency} — {a.name} (Available: {a.availableFormatted})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Verified Bank Destination</label>
            <select
              value={wdrDestId}
              onChange={(e) => setWdrDestId(e.target.value)}
              required
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {destinations.length === 0 && <option value="">Add a verified bank destination first</option>}
              {destinations.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.currency} · {d.institution_name} ({d.account_masked}) · {rails[d.rail]?.label || d.rail}
                </option>
              ))}
            </select>
          </div>

          {currencyMismatch && (
            <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
              Currency mismatch: {selectedAcc?.currency} source cannot be sent directly to a {selectedDest?.currency} bank destination. Convert via Fiat FX first.
            </div>
          )}

          {selectedDest && rails[selectedDest.rail] && (
            <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between border-y border-slate-100 dark:border-slate-800 py-2.5">
              <span>Rail: {rails[selectedDest.rail].label}</span>
              <span>ETA: {rails[selectedDest.rail].eta}</span>
              <span className="font-mono">
                Fee: {(Number(rails[selectedDest.rail].feeMinor) / 100).toFixed(2)} {selectedDest.currency}
              </span>
            </div>
          )}

          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Withdrawal Amount</label>
            <input
              type="text"
              value={wdrAmount}
              onChange={(e) => setWdrAmount(e.target.value)}
              required
              className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Principal Authorization (Password or 6-Digit MFA Code)
            </label>
            <input
              type="password"
              value={authSecret}
              onChange={(e) => setAuthSecret(e.target.value)}
              placeholder="Confirm withdrawal authorization"
              required
              className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="submit"
              disabled={busy || destinations.length === 0 || currencyMismatch}
              className="flex-1 py-2.5 px-4 text-xs font-medium bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
            >
              {busy ? 'Submitting Instruction...' : 'Authorize & Submit Cash-Out'}
            </button>
            <button
              type="button"
              onClick={handleDraftWithdrawal}
              disabled={busy || destinations.length === 0 || currencyMismatch}
              className="py-2.5 px-4 text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
            >
              Save as Draft
            </button>
          </div>
        </form>

        {/* Add Bank Destination */}
        <form onSubmit={handleAddDest} className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3.5">
          <div className="flex items-center gap-2">
            <Plus className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Register Personal Bank Destination</h2>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Destination Label</label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="RBC Personal Chequing"
                required
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Institution</label>
              <input
                type="text"
                value={institutionName}
                onChange={(e) => setInstitutionName(e.target.value)}
                placeholder="Royal Bank of Canada"
                required
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Country</label>
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                <option value="CA">Canada (CA)</option>
                <option value="US">United States (US)</option>
                <option value="INTL">International</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Currency</label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                {['CAD', 'USD', 'EUR', 'GBP', 'CHF', 'AUD', 'JPY'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Payment Rail</label>
              <select
                value={rail}
                onChange={(e) => setRail(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                {Object.entries(rails).map(([k, v]) => (
                  <option key={k} value={k}>{v.label}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Account Number (Masked on Save)</label>
              <input
                type="text"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                placeholder="0039481022"
                required
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Transit / ABA Routing</label>
              <input
                type="text"
                value={routingNumber}
                onChange={(e) => setRoutingNumber(e.target.value)}
                placeholder="003-00012"
                required
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Interac Email / Handle (If e-Transfer)</label>
            <input
              type="text"
              value={recipientHandle}
              onChange={(e) => setRecipientHandle(e.target.value)}
              placeholder="whenwerisee@gmail.com"
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 px-4 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Verify & Save Bank Destination
          </button>
        </form>
      </div>

      {/* Verified Destinations & Transfer Status Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
          <Landmark className="w-4 h-4 text-slate-500" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Cash-Out Transfers & Settlement Tracking</h2>
        </div>
        {transfers.length === 0 ? (
          <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
            No bank transfers initiated yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-3 px-6 font-medium">Provider Ref · Rail</th>
                  <th className="py-3 px-4 font-medium text-right">Amount</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Updated</th>
                  <th className="py-3 px-6 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {transfers.map((t) => {
                  const ev = (() => {
                    try {
                      return JSON.parse(t.evidence_json || '{}') as { dispatchMode?: string; partnerVerified?: boolean };
                    } catch {
                      return {};
                    }
                  })();
                  const modeText =
                    ev.dispatchMode === 'live_wise_api'
                      ? 'Live Wise REST'
                      : ev.dispatchMode === 'live_stripe_api'
                        ? 'Live Stripe API'
                        : 'Ledger Clearing Rail';
                  return (
                  <tr key={t.id}>
                    <td className="py-3 px-6">
                      <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{t.provider_ref || t.id}</div>
                      <div className="text-slate-500">{rails[t.rail]?.label || t.rail} · {t.provider_name} · {modeText}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                      {(Number(t.amount_minor) / (t.currency === 'JPY' ? 1 : 100)).toFixed(t.currency === 'JPY' ? 0 : 2)} {t.currency}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={
                          t.status === 'settled'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : t.status === 'failed'
                              ? 'text-rose-700 dark:text-rose-400 font-medium'
                              : 'text-amber-700 dark:text-amber-400 font-medium'
                        }
                      >
                        {t.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-500">{new Date(t.updated_at).toLocaleString()}</td>
                    <td className="py-3 px-6 text-right space-x-3 whitespace-nowrap">
                      {(t.status === 'draft' || t.status === 'awaiting_authorization') && (
                        <button
                          type="button"
                          onClick={() => handleAuthorizeDraft(t.id)}
                          className="text-teal-700 dark:text-teal-400 font-medium hover:underline cursor-pointer"
                        >
                          Authorize Draft
                        </button>
                      )}
                      {!['settled', 'failed', 'reversed', 'draft', 'awaiting_authorization'].includes(t.status) && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleAdvanceStatus(t.id, 'settled')}
                            className="text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                          >
                            Confirm Settlement
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAdvanceStatus(t.id, 'failed')}
                            className="text-rose-700 dark:text-rose-400 hover:underline cursor-pointer"
                          >
                            Simulate Failure
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => downloadWithAuth(`/banking/transfers/${t.id}/iso20022`, `pacs008-${t.provider_ref || t.id}.xml`)}
                        className="inline-flex items-center gap-1 text-[#9B702A] dark:text-[#F4D98B] hover:underline cursor-pointer"
                      >
                        <FileCode2 className="w-3.5 h-3.5" />
                        <span>ISO 20022</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadReceipt(t)}
                        className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Receipt</span>
                      </button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
