import React, { useEffect, useState } from 'react';
import { RotateCcw, Download, CheckCircle2, AlertTriangle } from 'lucide-react';
import { apiRequest, downloadWithAuth } from '../lib/api';

interface LedgerResponse {
  transactions: Array<{
    id: string;
    tx_type: string;
    reference: string;
    description: string;
    status: string;
    reversed_tx_id: string | null;
    reversal_reason: string | null;
    authorized_by: string;
    created_at: string;
    settled_at: string | null;
  }>;
  postings: Array<{
    id: string;
    tx_id: string;
    account_id: string;
    currency: string;
    direction: 'debit' | 'credit';
    amount_minor: string;
    balance_bucket: string;
    status: string;
    created_at: string;
  }>;
  invariants: {
    allBalanced: boolean;
    totalPostings: number;
    checkedAt: string;
    byCurrency: Array<{
      currency: string;
      totalDebits: string;
      totalCredits: string;
      balanced: boolean;
    }>;
  };
  auditLogs: Array<{
    id: string;
    actor: string;
    action: string;
    entity_type: string;
    entity_id: string;
    evidence_category: string;
    detail_json: string;
    created_at: string;
  }>;
}

interface LedgerAuditPageProps {
  onRefreshPortfolio: () => Promise<void>;
}

export const LedgerAuditPage: React.FC<LedgerAuditPageProps> = ({ onRefreshPortfolio }) => {
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [activeTab, setActiveTab] = useState<'transactions' | 'postings' | 'audit'>('transactions');
  const [reverseTxId, setReverseTxId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [authSecret, setAuthSecret] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLedger = async () => {
    const res = await apiRequest<LedgerResponse>('/ledger');
    setData(res);
  };

  useEffect(() => {
    loadLedger().catch((err) => setError(err instanceof Error ? err.message : 'Failed to load ledger'));
  }, []);

  const handleReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTxId) return;
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/ledger/${reverseTxId}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason: reverseReason, authorizationSecret: authSecret }),
      });
      setReverseTxId(null);
      setReverseReason('');
      setAuthSecret('');
      await loadLedger();
      await onRefreshPortfolio();
      setMessage('Linked reversal posted and balances updated atomically.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reversal failed');
    }
  };

  if (!data) {
    return <div className="p-8 text-xs text-slate-500">Loading authoritative ledger...</div>;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Double-Entry Financial Ledger & Evidence Audit
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Authoritative minor-unit accounting journal. Posted transactions are immutable; corrections use linked reversals with authorization evidence.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => downloadWithAuth('/statements/export?format=csv', 'unified7-ledger.csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Reconciliation CSV</span>
          </button>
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

      {/* Double-Entry Invariant Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {data.invariants.allBalanced ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-rose-700 dark:text-rose-400" />
            )}
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {data.invariants.allBalanced ? 'Double-Entry Ledger Invariant Balanced' : 'Ledger Imbalance Detected'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                {data.invariants.totalPostings} postings checked · {new Date(data.invariants.checkedAt).toLocaleString()}
              </div>
            </div>
          </div>
          <div className="text-xs text-slate-600 dark:text-slate-300 font-mono">
            {data.invariants.byCurrency.map((c) => `${c.currency}: ${c.balanced ? 'Balanced' : 'Mismatch'}`).join(' · ') || 'No postings yet'}
          </div>
        </div>
      </div>

      {/* Reverse Modal Inline */}
      {reverseTxId && (
        <form onSubmit={handleReverse} className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-xl p-6 space-y-4">
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Create Linked Reversal for {reverseTxId}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Reversal Reason</label>
              <input
                type="text"
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                required
                placeholder="Duplicate entry correction"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Principal Authorization (Password / MFA)</label>
              <input
                type="password"
                value={authSecret}
                onChange={(e) => setAuthSecret(e.target.value)}
                required
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setReverseTxId(null)}
              className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-xs font-medium bg-amber-700 text-white rounded-lg cursor-pointer"
            >
              Post Linked Reversal
            </button>
          </div>
        </form>
      )}

      {/* Segmented Tabs */}
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
        {(
          [
            { id: 'transactions', label: `Transactions (${data.transactions.length})` },
            { id: 'postings', label: `Double-Entry Postings (${data.postings.length})` },
            { id: 'audit', label: `Audit Evidence (${data.auditLogs.length})` },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === t.id
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {activeTab === 'transactions' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-3 px-6 font-medium">Transaction · Reference</th>
                  <th className="py-3 px-4 font-medium">Description</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Timestamp</th>
                  <th className="py-3 px-6 font-medium text-right">Correction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {data.transactions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-slate-500">
                      No ledger transactions recorded yet.
                    </td>
                  </tr>
                ) : (
                  data.transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-3 px-6">
                        <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{tx.reference}</div>
                        <div className="text-slate-500 font-mono">{tx.id} · {tx.tx_type}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{tx.description}</td>
                      <td className="py-3 px-4">
                        <span className={tx.status === 'reversed' ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}>
                          {tx.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-500">{new Date(tx.created_at).toLocaleString()}</td>
                      <td className="py-3 px-6 text-right">
                        {tx.status !== 'reversed' && tx.tx_type !== 'linked_reversal' ? (
                          <button
                            type="button"
                            onClick={() => setReverseTxId(tx.id)}
                            className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:text-amber-700 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reverse</span>
                          </button>
                        ) : (
                          <span className="text-slate-400 font-mono">{tx.reversed_tx_id || '—'}</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'postings' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-3 px-6 font-medium">Tx ID</th>
                  <th className="py-3 px-4 font-medium">Account · Bucket</th>
                  <th className="py-3 px-4 font-medium">Direction</th>
                  <th className="py-3 px-4 font-medium text-right">Minor Units</th>
                  <th className="py-3 px-6 font-medium">Currency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs font-mono">
                {data.postings.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 px-6 text-slate-500">{p.tx_id}</td>
                    <td className="py-2.5 px-4">{p.account_id} · {p.balance_bucket}</td>
                    <td className={`py-2.5 px-4 ${p.direction === 'credit' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                      {p.direction.toUpperCase()}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums">{p.amount_minor}</td>
                    <td className="py-2.5 px-6">{p.currency}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'audit' && (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {data.auditLogs.map((a) => (
              <div key={a.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    {a.action} · {a.entity_type} ({a.entity_id})
                  </div>
                  <div className="text-slate-500 font-mono mt-0.5">
                    Evidence: {a.evidence_category} · Actor: {a.actor} · {a.detail_json}
                  </div>
                </div>
                <div className="font-mono text-slate-500 shrink-0">{new Date(a.created_at).toLocaleString()}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
