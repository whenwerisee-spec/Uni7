import React, { useEffect, useState } from 'react';
import { ArrowRight, ShieldCheck, Clock, Download } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { ExecutableQuote, PortfolioResponse, TradeRecord } from '../types/unified7';

interface TradeFxPageProps {
  portfolio: PortfolioResponse;
  onRefresh: () => Promise<void>;
}

export const TradeFxPage: React.FC<TradeFxPageProps> = ({ portfolio, onRefresh }) => {
  const [kind, setKind] = useState<'buy' | 'sell' | 'swap' | 'fx'>('sell');
  const [sourceId, setSourceId] = useState('');
  const [destId, setDestId] = useState('');
  const [amount, setAmount] = useState('1.00');
  const [slippageBps, setSlippageBps] = useState(50);
  const [quote, setQuote] = useState<ExecutableQuote | null>(null);
  const [countdownSec, setCountdownSec] = useState(0);
  const [authSecret, setAuthSecret] = useState('');
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fiatAccounts = portfolio.accounts.filter((a) => a.kind === 'fiat');
  const cryptoAccounts = portfolio.accounts.filter((a) => a.kind === 'crypto_custody');

  const sourceOptions = kind === 'buy' || kind === 'fx' ? fiatAccounts : cryptoAccounts;
  const destOptions = kind === 'buy' || kind === 'swap' ? cryptoAccounts : fiatAccounts;

  useEffect(() => {
    const sFirst = sourceOptions[0]?.id || '';
    const dFirst = destOptions.find((d) => d.id !== sFirst)?.id || destOptions[0]?.id || '';
    setSourceId(sFirst);
    setDestId(dFirst);
    setQuote(null);
  }, [kind]);

  const loadTrades = async () => {
    const res = await apiRequest<{ trades: TradeRecord[] }>('/trades');
    setTrades(res.trades);
  };

  useEffect(() => {
    loadTrades().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!quote) {
      setCountdownSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.floor((new Date(quote.expiresAt).getTime() - Date.now()) / 1000));
      setCountdownSec(rem);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [quote]);

  const handleRequestQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const q = await apiRequest<ExecutableQuote>('/trades/quote', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          sourceAccountId: sourceId,
          destAccountId: destId,
          sourceAmountDecimal: amount,
          slippageBps,
        }),
      });
      setQuote(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Quote generation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAuthorizeExecute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quote) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ trade: TradeRecord; ledgerTxId: string }>('/trades/execute', {
        method: 'POST',
        body: JSON.stringify({
          quoteId: quote.id,
          idempotencyKey: `ui-exec-${quote.id}`,
          authorizationSecret: authSecret,
        }),
      });
      setAuthSecret('');
      setQuote(null);
      await loadTrades();
      await onRefresh();
      setMessage(
        `Order ${res.trade.provider_order_id} settled via double-entry ledger ${res.ledgerTxId}. Destination currency (${res.trade.dest_currency}) credited directly.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Execution failed');
    } finally {
      setBusy(false);
    }
  };

  const handleStageOrder = async () => {
    if (!quote) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ trade: TradeRecord }>('/trades/staged', {
        method: 'POST',
        body: JSON.stringify({
          quoteId: quote.id,
          idempotencyKey: `ui-stage-${quote.id}`,
          authorizationSecret: authSecret,
        }),
      });
      setAuthSecret('');
      setQuote(null);
      await loadTrades();
      await onRefresh();
      setMessage(`Staged order ${res.trade.provider_order_id} accepted with funds reserved for partial or staged execution.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Staging order failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePartialFill = async (tradeId: string, fillPercent: number) => {
    setError(null);
    try {
      const res = await apiRequest<{ trade: TradeRecord }>(`/trades/${tradeId}/fill-partial`, {
        method: 'POST',
        body: JSON.stringify({ fillPercent }),
      });
      await loadTrades();
      await onRefresh();
      setMessage(`Order ${res.trade.provider_order_id} updated -> status: ${res.trade.status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Partial fill failed');
    }
  };

  const handleCancelOrder = async (tradeId: string) => {
    setError(null);
    try {
      const res = await apiRequest<{ trade: TradeRecord }>(`/trades/${tradeId}/cancel`, { method: 'POST' });
      await loadTrades();
      await onRefresh();
      setMessage(`Order ${res.trade.provider_order_id} cancelled and unfilled reserve released back to available.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel failed');
    }
  };

  const downloadReceipt = (t: TradeRecord) => {
    const blob = new Blob([JSON.stringify({ receiptType: 'UNIFIED7_TRADE_RECEIPT', ...t }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `receipt-${t.provider_order_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-6">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Unified Trading, Crypto-to-Fiat & Foreign Exchange Engine
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Request time-bounded executable quotes, inspect spread and fees, and authorize settlement directly into CAD, USD, or crypto custody ledgers.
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Order Ticket */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg">
            {(
              [
                { id: 'buy', label: 'Buy' },
                { id: 'sell', label: 'Sell' },
                { id: 'swap', label: 'Swap' },
                { id: 'fx', label: 'Fiat FX' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setKind(tab.id)}
                className={`py-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  kind === tab.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleRequestQuote} className="space-y-4">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Source Account</label>
              <select
                value={sourceId}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setQuote(null);
                }}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                {sourceOptions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.currency} — {a.name} (Avail: {a.availableFormatted})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                Destination Account {kind === 'sell' ? '(Preserved Currency)' : ''}
              </label>
              <select
                value={destId}
                onChange={(e) => {
                  setDestId(e.target.value);
                  setQuote(null);
                }}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                {destOptions
                  .filter((d) => d.id !== sourceId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.currency} — {a.name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Source Amount</label>
                <input
                  type="text"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setQuote(null);
                  }}
                  required
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Max Slippage (bps)</label>
                <input
                  type="number"
                  value={slippageBps}
                  onChange={(e) => setSlippageBps(Number(e.target.value))}
                  min={5}
                  max={500}
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 rounded-lg transition-opacity cursor-pointer"
            >
              {busy ? 'Pricing Route...' : 'Request Executable Quote'}
            </button>
          </form>
        </div>

        {/* Executable Quote Review & Principal Authorization */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between">
          {!quote ? (
            <div className="py-12 text-center space-y-2">
              <div className="text-sm font-medium text-slate-700 dark:text-slate-300">No Active Executable Quote</div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Configure your source asset, destination currency, and quantity on the left, then request a live executable quote to inspect fees and authorize settlement.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Executable Quote {quote.id} · {quote.routeProvider}
                  </div>
                  <div className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-1 flex items-center gap-2 font-mono tabular-nums">
                    <span>
                      {quote.sourceAmountFormatted} {quote.sourceCurrency}
                    </span>
                    <ArrowRight className="w-4 h-4 text-slate-400" />
                    <span className="text-teal-700 dark:text-teal-400">
                      {quote.destAmountFormatted} {quote.destCurrency}
                    </span>
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className={`text-xs font-medium flex items-center gap-1 justify-end ${countdownSec > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                    <Clock className="w-3.5 h-3.5" />
                    <span>{countdownSec > 0 ? `${countdownSec}s valid` : 'Expired'}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">Feed: {quote.priceFreshness}</div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Executable Rate</div>
                  <div className="font-mono tabular-nums font-medium mt-0.5">
                    1 {quote.sourceCurrency} = {quote.rateDecimal} {quote.destCurrency}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Explicit Provider Fee</div>
                  <div className="font-mono tabular-nums font-medium mt-0.5">
                    {quote.providerFeeFormatted} {quote.sourceCurrency}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Spread · Slippage Cap</div>
                  <div className="font-mono tabular-nums font-medium mt-0.5">
                    {quote.spreadBps} bps · {quote.slippageBps} bps
                  </div>
                </div>
              </div>

              {quote.routeComparison && quote.routeComparison.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950/50 text-xs font-medium text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                    Multi-Route Liquidity Comparison
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {quote.routeComparison.map((rc) => (
                      <div key={rc.route} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div>
                          <span className={rc.selected ? 'font-semibold text-teal-700 dark:text-teal-400' : 'text-slate-600 dark:text-slate-400'}>
                            {rc.route} {rc.selected ? '· Best Route' : ''}
                          </span>
                          <div className="text-[11px] text-slate-500 font-mono">
                            Spread {rc.spreadBps} bps · Fee {rc.feeFormatted} {quote.sourceCurrency} · {rc.health}
                          </div>
                        </div>
                        <div className="font-mono tabular-nums font-medium text-right">
                          {rc.destAmountFormatted} {quote.destCurrency}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!quote.sufficientFunds && (
                <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
                  Insufficient available balance ({quote.availableFormatted} {quote.sourceCurrency} available). Fund the account before executing.
                </div>
              )}

              <form onSubmit={handleAuthorizeExecute} className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Explicit Principal Authorization (Password or 6-Digit MFA Code)
                  </label>
                  <input
                    type="password"
                    value={authSecret}
                    onChange={(e) => setAuthSecret(e.target.value)}
                    placeholder="Enter Principal password or TOTP code"
                    required
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="submit"
                    disabled={busy || countdownSec === 0 || !quote.sufficientFunds}
                    className="flex-1 py-2.5 px-4 text-xs font-medium bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white rounded-lg flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>{busy ? 'Settling...' : `Authorize & Settle ${quote.kind.toUpperCase()}`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleStageOrder}
                    disabled={busy || countdownSec === 0 || !quote.sufficientFunds || !authSecret}
                    className="py-2.5 px-4 text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    Stage Order (Partial Fill)
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Execution History */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Verified Trade & FX Executions</h2>
        </div>
        {trades.length === 0 ? (
          <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
            No executed trades yet. Quotes do not create ledger entries until explicitly authorized and settled.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-3 px-6 font-medium">Order ID · Type</th>
                  <th className="py-3 px-4 font-medium">Pair</th>
                  <th className="py-3 px-4 font-medium text-right">Rate</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Timestamp</th>
                  <th className="py-3 px-6 font-medium text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {trades.map((t) => {
                  const isOpen = t.status === 'accepted' || t.status === 'partially_filled';
                  const filledPct =
                    t.filled_source_minor && Number(t.source_amount_minor) > 0
                      ? Math.round((Number(t.filled_source_minor) / Number(t.source_amount_minor)) * 100)
                      : t.status === 'settled'
                        ? 100
                        : 0;
                  return (
                    <tr key={t.id}>
                      <td className="py-3 px-6 font-mono font-medium">
                        {t.provider_order_id} · {t.kind.toUpperCase()}
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {t.source_currency} → {t.dest_currency}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{t.rate_decimal}</td>
                      <td className="py-3 px-4">
                        <span
                          className={
                            t.status === 'settled'
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : t.status === 'cancelled' || t.status === 'failed'
                                ? 'text-rose-700 dark:text-rose-400 font-medium'
                                : 'text-amber-700 dark:text-amber-400 font-medium'
                          }
                        >
                          {t.status} ({filledPct}%)
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-500">{new Date(t.created_at).toLocaleString()}</td>
                      <td className="py-3 px-6 text-right space-x-3 whitespace-nowrap">
                        {isOpen && (
                          <>
                            <button
                              type="button"
                              onClick={() => handlePartialFill(t.id, 50)}
                              className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              Fill 50%
                            </button>
                            <button
                              type="button"
                              onClick={() => handlePartialFill(t.id, 100)}
                              className="text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                            >
                              Fill 100%
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelOrder(t.id)}
                              className="text-rose-700 dark:text-rose-400 hover:underline cursor-pointer"
                            >
                              Cancel
                            </button>
                          </>
                        )}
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
