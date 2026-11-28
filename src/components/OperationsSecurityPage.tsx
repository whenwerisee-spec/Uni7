import React, { useEffect, useState } from 'react';
import { KeyRound, HardDriveDownload, ShieldCheck, Webhook, RefreshCw, Play, CheckCircle2, RotateCcw, Download, ClipboardCheck } from 'lucide-react';
import { apiRequest, downloadWithAuth } from '../lib/api';
import type { AuthStatus } from '../types/unified7';

interface OperationsState {
  systemState: {
    integrityHealthy: boolean;
    writesHalted: boolean;
    lastCheckedAt: string;
    integrityMessage: string;
  };
  secretsSecurity?: {
    masterKeyPersistent: boolean;
    envPasscodeConfigured: boolean;
    configuredSecretsCount: number;
    totalSecretsCount: number;
    storageMode: string;
  };
  secrets: Array<{
    id: string;
    secretName: string;
    providerId: string;
    intendedConsumer: string;
    environment: string;
    source: string;
    isDefined: boolean;
    isLoaded: boolean;
    validationStatus: string;
    lastValidatedAt: string | null;
    rotationPolicyDays: number;
  }>;
  providers: Array<{
    id: string;
    name: string;
    category: string;
    status: string;
    last_auth_ok: number;
    last_tested_at: string | null;
    latency_ms: number | null;
    last_error: string | null;
  }>;
  jobs: Array<{
    id: string;
    job_type: string;
    source: string;
    attempt_count: number;
    max_attempts: number;
    status: string;
    failure_reason: string | null;
    completion_evidence: string | null;
    created_at: string;
  }>;
  webhooks: Array<{
    id: string;
    provider_id: string;
    event_id: string;
    event_type: string;
    signature_valid: number;
    timestamp_valid: number;
    status: string;
    received_at: string;
  }>;
  snapshots: Array<{
    id: string;
    filename: string;
    sha256_checksum: string;
    size_bytes: number;
    integrity_status: string;
    verified_restoration: number;
    last_verified_at: string | null;
    created_at: string;
  }>;
  accessLogs: Array<{
    id: string;
    event_type: string;
    outcome: string;
    ip_address: string;
    detail: string;
    created_at: string;
  }>;
  gatewayTraces?: Array<{
    requestId: string;
    method: string;
    path: string;
    status: number;
    durationMs: number;
    timestamp: string;
  }>;
}

interface AcceptanceChecklist {
  evaluatedAt: string;
  overallPassed: boolean;
  checks: Array<{
    volume: string;
    item: string;
    passed: boolean;
    evidence: string;
  }>;
}

const RUNBOOKS = [
  {
    title: 'Database Integrity & Recovery Procedure',
    steps: '1. Financial writes halt automatically if PRAGMA integrity_check fails. 2. Preserve damaged file; never overwrite with an empty DB. 3. Verify backup SHA-256 and ledger balance via Verify Restore. 4. Restore verified snapshot and reconcile open transfers.',
  },
  {
    title: 'Provider Outage & Idempotency Handling',
    steps: '1. Uncertain submissions retain their idempotency key and provider reference. 2. Background worker polls provider status before retrying. 3. Never double-submit an unverified withdrawal.',
  },
  {
    title: 'Stale Price Feed & RPC Failover',
    steps: '1. Retain verified asset quantities if price feeds time out. 2. Mark valuation stale with observation timestamp rather than inventing prices. 3. Configure fallback RPC URL in Secrets Manager.',
  },
  {
    title: 'Webhook Replay & Out-of-Order Recovery',
    steps: '1. Verify HMAC-SHA256 signature and 5-minute timestamp window. 2. Deduplicate by provider event_id. 3. Enqueue into persistent job queue for ordered state reconciliation.',
  },
];

interface OperationsSecurityPageProps {
  mfaEnabled: boolean;
  onRefreshPortfolio: () => Promise<void>;
}

export const OperationsSecurityPage: React.FC<OperationsSecurityPageProps> = ({ mfaEnabled, onRefreshPortfolio }) => {
  const [ops, setOps] = useState<OperationsState | null>(null);
  const [tab, setTab] = useState<'secrets' | 'providers' | 'queue' | 'backups' | 'security' | 'checklist' | 'runbooks'>('secrets');
  const [editingSecret, setEditingSecret] = useState<string | null>(null);
  const [secretVal, setSecretVal] = useState('');
  const [authSecret, setAuthSecret] = useState('');
  const [restoreSnapshotId, setRestoreSnapshotId] = useState<string | null>(null);
  const [restoreAuthSecret, setRestoreAuthSecret] = useState('');
  const [dailyLimit, setDailyLimit] = useState('50000.00');
  const [maxOrderUsd, setMaxOrderUsd] = useState('250000.00');
  const [retentionDays, setRetentionDays] = useState(2555);
  const [checklist, setChecklist] = useState<AcceptanceChecklist | null>(null);
  const [mfaProvision, setMfaProvision] = useState<{ secret: string; currentPreviewCode: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOps = async () => {
    const [res, authRes, checkRes] = await Promise.all([
      apiRequest<OperationsState>('/operations'),
      apiRequest<AuthStatus>('/auth/status'),
      apiRequest<AcceptanceChecklist>('/acceptance-checklist'),
    ]);
    setOps(res);
    setChecklist(checkRes);
    if (authRes.dailyWithdrawalLimitFormatted) setDailyLimit(authRes.dailyWithdrawalLimitFormatted);
    if (authRes.maxOrderUsdFormatted) setMaxOrderUsd(authRes.maxOrderUsdFormatted);
    if (authRes.privacyRetentionDays) setRetentionDays(authRes.privacyRetentionDays);
  };

  useEffect(() => {
    loadOps().catch((err) => setError(err instanceof Error ? err.message : 'Failed to load operations'));
  }, []);

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSecret) return;
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/secrets/configure', {
        method: 'POST',
        body: JSON.stringify({ secretName: editingSecret, value: secretVal, authorizationSecret: authSecret }),
      });
      setEditingSecret(null);
      setSecretVal('');
      setAuthSecret('');
      await loadOps();
      setMessage(`Encrypted and stored ${editingSecret} inside server-side AES-256-GCM vault.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Secret update failed');
    }
  };

  const handleTestProvider = async (id: string) => {
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ ok: boolean; latencyMs: number; detail: string }>(`/providers/${id}/test`, {
        method: 'POST',
      });
      await loadOps();
      setMessage(`Provider ${id}: ${res.detail} (${res.latencyMs} ms)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Provider test failed');
    }
  };

  const handleWebhookTest = async () => {
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ id: string; status: string; signatureValid: boolean }>('/webhooks/test-dispatch', {
        method: 'POST',
        body: JSON.stringify({ providerId: 'prov-stripe', eventType: 'payout.settled' }),
      });
      await loadOps();
      setMessage(`Dispatched signed HMAC webhook ${res.id} -> status: ${res.status}, signatureValid: ${res.signatureValid}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook test failed');
    }
  };

  const handleRunQueue = async () => {
    const res = await apiRequest<{ processed: number }>('/jobs/run-now', { method: 'POST' });
    await loadOps();
    setMessage(`Processed ${res.processed} due background job(s).`);
  };

  const handleCreateBackup = async () => {
    setError(null);
    setMessage(null);
    try {
      const snap = await apiRequest<{ filename: string; sha256: string; integrityStatus: string }>('/backups/create', {
        method: 'POST',
      });
      await loadOps();
      setMessage(`Created verified SQLite backup ${snap.filename} (integrity: ${snap.integrityStatus}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup creation failed');
    }
  };

  const handleVerifyRestore = async (id: string) => {
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ verified: boolean; accountsChecked: number; ledgerBalanced: boolean }>(
        `/backups/${id}/verify-restore`,
        { method: 'POST' }
      );
      await loadOps();
      setMessage(
        `Restore dry-run ${res.verified ? 'PASSED' : 'FAILED'}: ${res.accountsChecked} accounts checked, ledger balanced = ${res.ledgerBalanced}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore verification failed');
    }
  };

  const handleExecuteRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreSnapshotId) return;
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ restoredFrom: string; preservedPreRestoreBackup: string; integrityCheck: string }>(
        `/backups/${restoreSnapshotId}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ authorizationSecret: restoreAuthSecret }),
        }
      );
      setRestoreSnapshotId(null);
      setRestoreAuthSecret('');
      await loadOps();
      await onRefreshPortfolio();
      setMessage(
        `Controlled restore complete from ${res.restoredFrom} (pre-restore state preserved in ${res.preservedPreRestoreBackup}). Integrity: ${res.integrityCheck}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Snapshot restore failed');
    }
  };

  const handleSaveGovernanceSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/principal/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          dailyWithdrawalLimitDecimal: dailyLimit,
          maxOrderUsdDecimal: maxOrderUsd,
          privacyRetentionDays: Number(retentionDays),
        }),
      });
      await loadOps();
      await onRefreshPortfolio();
      setMessage('Updated Principal withdrawal limits, order size protection cap, and privacy retention policy.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settings update failed');
    }
  };

  const handleEnableMfa = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ secret: string; currentPreviewCode: string }>('/auth/mfa/enable', { method: 'POST' });
      setMfaProvision(res);
      await onRefreshPortfolio();
      setMessage('TOTP Multi-Factor Authentication enabled/rotated for Principal account.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA enable failed');
    }
  };

  if (!ops) return <div className="p-8 text-xs text-slate-500">Loading Operations & Security telemetry...</div>;

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-6">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Operations, Secrets Manager & Production Security
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Encrypted server-side credential inventory, provider connectivity verification, persistent job queues, HMAC webhook verification, and tested database backups.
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

      {/* System Health Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Database Integrity</div>
          <div className="text-base font-semibold mt-1 text-emerald-700 dark:text-emerald-400">
            {ops.systemState.integrityHealthy ? 'Verified Healthy (WAL)' : 'Writes Halted'}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Secrets Loaded</div>
          <div className="text-base font-semibold font-mono tabular-nums mt-1">
            {ops.secrets.filter((s) => s.isLoaded).length} / {ops.secrets.length}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Verified Backups</div>
          <div className="text-base font-semibold font-mono tabular-nums mt-1">
            {ops.snapshots.filter((s) => s.verified_restoration === 1).length} Snapshot(s)
          </div>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg w-fit">
        {(
          [
            { id: 'secrets', label: 'Secrets Manager' },
            { id: 'providers', label: 'Providers & Webhooks' },
            { id: 'queue', label: 'Queue & Gateway' },
            { id: 'backups', label: 'Backups & Recovery' },
            { id: 'security', label: 'MFA, Privacy & Export' },
            { id: 'checklist', label: 'Acceptance Checklist' },
            { id: 'runbooks', label: 'Runbooks' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
              tab === t.id
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Secrets Manager */}
      {tab === 'secrets' && (
        <div className="space-y-4">
          {ops.secretsSecurity && (
            <div
              className={`p-4 rounded-xl border text-xs space-y-1 ${
                ops.secretsSecurity.masterKeyPersistent
                  ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/20 text-emerald-900 dark:text-emerald-200'
                  : 'border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/20 text-amber-900 dark:text-amber-200'
              }`}
            >
              <div className="font-semibold">
                {ops.secretsSecurity.masterKeyPersistent
                  ? 'Persistent Master Encryption Key Active (UNIFIED7_MASTER_KEY)'
                  : 'Ephemeral Dev Master Key Active — Set UNIFIED7_MASTER_KEY for Persistent Encrypted Vault'}
              </div>
              <div className="opacity-90">
                {ops.secretsSecurity.masterKeyPersistent
                  ? 'Encrypted server-side credentials in SQLite survive restarts seamlessly via process.env.UNIFIED7_MASTER_KEY.'
                  : 'Configure UNIFIED7_MASTER_KEY in your environment Secrets before storing Wise, Stripe, or RPC overrides so encrypted keys survive server restarts. Also ensure any API/SMTP tokens previously committed to public GitHub are rotated.'}
              </div>
            </div>
          )}

          {editingSecret && (
            <form onSubmit={handleSaveSecret} className="bg-white dark:bg-slate-900 border border-teal-300 dark:border-teal-800 rounded-xl p-6 space-y-4">
              <div className="text-sm font-semibold">Configure Encrypted Server Secret: {editingSecret}</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Credential Value (Write-Only)</label>
                  <input
                    type="password"
                    value={secretVal}
                    onChange={(e) => setSecretVal(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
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
                <button type="button" onClick={() => setEditingSecret(null)} className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-1.5 text-xs font-medium bg-teal-700 text-white rounded-lg cursor-pointer">
                  Encrypt & Store
                </button>
              </div>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                    <th className="py-3 px-6 font-medium">Secret Name · Consumer</th>
                    <th className="py-3 px-4 font-medium">Source</th>
                    <th className="py-3 px-4 font-medium">Validation Status</th>
                    <th className="py-3 px-6 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {ops.secrets.map((s) => (
                    <tr key={s.id}>
                      <td className="py-3 px-6">
                        <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{s.secretName}</div>
                        <div className="text-slate-500">{s.intendedConsumer} · Rotation {s.rotationPolicyDays}d</div>
                      </td>
                      <td className="py-3 px-4 font-mono">{s.source}</td>
                      <td className="py-3 px-4">
                        <span className={s.isLoaded ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                          {s.validationStatus}
                        </span>
                      </td>
                      <td className="py-3 px-6 text-right">
                        <button
                          type="button"
                          onClick={() => setEditingSecret(s.secretName)}
                          className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          <span>{s.isLoaded ? 'Rotate' : 'Configure'}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Providers & Webhooks */}
      {tab === 'providers' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Provider Adapter Inventory</h2>
              <button
                type="button"
                onClick={handleWebhookTest}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Webhook className="w-3.5 h-3.5" />
                <span>Test Signed Webhook</span>
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {ops.providers.map((p) => (
                <div key={p.id} className="p-4 flex items-center justify-between gap-4 text-xs">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">{p.name}</div>
                    <div className="text-slate-500 font-mono">
                      {p.category} · Status: {p.status}
                      {p.latency_ms !== null ? ` · ${p.latency_ms} ms` : ''}
                      {p.last_error ? ` · ${p.last_error}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleTestProvider(p.id)}
                    className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Connectivity Test</span>
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">Webhook Events (HMAC + Replay Protection)</h2>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {ops.webhooks.length === 0 ? (
                <div className="p-6 text-slate-500">No webhook events received yet.</div>
              ) : (
                ops.webhooks.map((w) => (
                  <div key={w.id} className="p-4 flex items-center justify-between font-mono">
                    <div>
                      <span className="font-medium text-slate-900 dark:text-slate-100">{w.event_type}</span> · {w.event_id}
                    </div>
                    <div className="text-slate-500">
                      sig:{w.signature_valid ? 'valid' : 'invalid'} · ts:{w.timestamp_valid ? 'valid' : 'stale'} · {w.status}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Persistent Queue & API Gateway Traces */}
      {tab === 'queue' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Persistent Background Job Queue</h2>
              <button
                type="button"
                onClick={handleRunQueue}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-teal-700 text-white rounded-lg cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Process Due Jobs</span>
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {ops.jobs.length === 0 ? (
                <div className="p-6 text-slate-500">Queue is empty.</div>
              ) : (
                ops.jobs.map((j) => (
                  <div key={j.id} className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {j.job_type} ({j.id})
                      </div>
                      <div className="text-slate-500">
                        Source: {j.source} · Attempts: {j.attempt_count}/{j.max_attempts} · {j.completion_evidence || j.failure_reason || 'Scheduled'}
                      </div>
                    </div>
                    <span className="font-mono text-slate-600 dark:text-slate-300 shrink-0">{j.status}</span>
                  </div>
                ))
              )}
            </div>
          </div>

          {ops.gatewayTraces && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-sm font-semibold">Internal API Gateway Request Correlation (X-Request-Id)</h2>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs font-mono">
                {ops.gatewayTraces.slice(0, 12).map((tr) => (
                  <div key={`${tr.requestId}-${tr.timestamp}`} className="px-6 py-2.5 flex items-center justify-between gap-4">
                    <span>
                      {tr.requestId} · {tr.method} {tr.path}
                    </span>
                    <span className="text-slate-500 shrink-0">
                      {tr.status} · {tr.durationMs} ms
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Backups & Recovery */}
      {tab === 'backups' && (
        <div className="space-y-4">
          {restoreSnapshotId && (
            <form onSubmit={handleExecuteRestore} className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-xl p-6 space-y-4">
              <div className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                Confirm Controlled Snapshot Restoration ({restoreSnapshotId})
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                UNIFIED7 will automatically capture a pre-restore backup of your current database, halt writes temporarily, copy the verified snapshot, and re-run integrity verification.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  type="password"
                  value={restoreAuthSecret}
                  onChange={(e) => setRestoreAuthSecret(e.target.value)}
                  placeholder="Enter Principal password or TOTP code"
                  required
                  className="flex-1 px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
                <button type="button" onClick={() => setRestoreSnapshotId(null)} className="px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 text-xs font-medium bg-amber-700 text-white rounded-lg cursor-pointer">
                  Execute Controlled Restore
                </button>
              </div>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Verified Database Backups & Restoration Tests</h2>
              <button
                type="button"
                onClick={handleCreateBackup}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-teal-700 text-white rounded-lg cursor-pointer"
              >
                <HardDriveDownload className="w-3.5 h-3.5" />
                <span>Create Verified Backup</span>
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {ops.snapshots.length === 0 ? (
                <div className="p-6 text-slate-500">No backup snapshots taken yet. Create one now to verify restoration readiness.</div>
              ) : (
                ops.snapshots.map((s) => (
                  <div key={s.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{s.filename}</div>
                      <div className="text-slate-500 font-mono">
                        SHA-256: {s.sha256_checksum.slice(0, 16)}... · {(s.size_bytes / 1024).toFixed(1)} KB · Restore Verified: {s.verified_restoration ? 'Yes' : 'Pending'}
                      </div>
                    </div>
                    <div className="flex items-center gap-4 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleVerifyRestore(s.id)}
                        className="inline-flex items-center gap-1.5 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Verify Restore</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRestoreSnapshotId(s.id)}
                        className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restore Snapshot</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Security, Governance Limits, Privacy & Portability */}
      {tab === 'security' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Multi-Factor Authentication (RFC 6238 TOTP)
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Status: {mfaEnabled ? 'Active on Principal account' : 'Not configured'}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => downloadWithAuth('/export/full-archive', 'unified7-full-archive.json')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Full Archive Export</span>
              </button>
              <button
                type="button"
                onClick={handleEnableMfa}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-teal-700 text-white rounded-lg cursor-pointer whitespace-nowrap"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{mfaEnabled ? 'Rotate MFA Secret' : 'Enable TOTP MFA'}</span>
              </button>
            </div>
          </div>

          {mfaProvision && (
            <div className="bg-white dark:bg-slate-900 border border-teal-300 dark:border-teal-800 rounded-xl p-5 text-xs space-y-1">
              <div className="font-semibold">New TOTP Secret (Save in Authenticator):</div>
              <div className="font-mono text-sm select-all">{mfaProvision.secret}</div>
            </div>
          )}

          <form onSubmit={handleSaveGovernanceSettings} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Principal Risk Limits & Data Retention Policy
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Daily Withdrawal Limit (Account Ccy)</label>
                <input
                  type="text"
                  value={dailyLimit}
                  onChange={(e) => setDailyLimit(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Max Single Trade Order (USD Equiv.)</label>
                <input
                  type="text"
                  value={maxOrderUsd}
                  onChange={(e) => setMaxOrderUsd(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Audit & Tax Retention (Days)</label>
                <input
                  type="number"
                  min={30}
                  max={36500}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button type="submit" className="px-4 py-2 text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg cursor-pointer">
                Save Risk & Privacy Policy
              </button>
            </div>
          </form>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">Principal Access Logs</h2>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs font-mono">
              {ops.accessLogs.map((l) => (
                <div key={l.id} className="p-3.5 flex items-center justify-between gap-4">
                  <span>
                    {l.event_type} · {l.outcome} · {l.detail}
                  </span>
                  <span className="text-slate-500 shrink-0">{new Date(l.created_at).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Production Acceptance Checklist */}
      {tab === 'checklist' && checklist && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <h2 className="text-sm font-semibold">Volumes 1–5 Live Production Acceptance Checklist</h2>
            </div>
            <span className={`text-xs font-medium ${checklist.overallPassed ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
              {checklist.overallPassed ? 'All Critical Checks Passing' : 'Action Recommended'}
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {checklist.checks.map((c, idx) => (
              <div key={idx} className="p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    {c.volume} · {c.item}
                  </div>
                  <div className="text-slate-500 font-mono mt-0.5">{c.evidence}</div>
                </div>
                <span className={`font-mono font-semibold shrink-0 ${c.passed ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                  {c.passed ? 'PASS' : 'PENDING'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Runbooks */}
      {tab === 'runbooks' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {RUNBOOKS.map((r) => (
            <div key={r.title} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{r.title}</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">{r.steps}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
