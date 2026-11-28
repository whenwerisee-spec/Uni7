import React, { useCallback, useEffect, useState } from 'react';
import {
  Blocks,
  Bot,
  CheckCircle2,
  Coins,
  Copy,
  Download,
  FileJson,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Users,
  Wallet,
  Zap,
} from 'lucide-react';
import { apiRequest, downloadWithAuth } from '../lib/api';
import type {
  BankDestination,
  CoinTrackerUnifiedBundle,
  PluginActionDef,
  PluginAuthType,
  PluginCategory,
  PluginPreset,
  PluginRecord,
  PluginsHubResponse,
  PortfolioResponse,
  VaultFileRecord,
} from '../types/unified7';

interface PluginsPageProps {
  portfolio: PortfolioResponse;
  onRefreshPortfolio: () => Promise<void>;
  onNavigateBanking: () => void;
}

const CATEGORY_LABELS: Record<PluginCategory, string> = {
  ai_agent: 'AI Agent / LLM',
  contractor_payroll: 'Contractor & Payroll',
  accounting_erp: 'Accounting, Tax & CoinTracker',
  payments_gateway: 'Payments Gateway',
  custom_rest: 'Universal REST / OpenAPI',
};

export const PluginsPage: React.FC<PluginsPageProps> = ({
  portfolio,
  onRefreshPortfolio,
  onNavigateBanking,
}) => {
  const [data, setData] = useState<PluginsHubResponse | null>(null);
  const [destinations, setDestinations] = useState<BankDestination[]>([]);
  const [ctBundle, setCtBundle] = useState<CoinTrackerUnifiedBundle | null>(null);
  const [vaultFiles, setVaultFiles] = useState<VaultFileRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Connect / Edit Plugin Form State
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [templateId, setTemplateId] = useState<string>('chatgpt_openai');
  const [name, setName] = useState('ChatGPT / OpenAI API & GPT Actions');
  const [category, setCategory] = useState<PluginCategory>('ai_agent');
  const [description, setDescription] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com');
  const [openapiUrl, setOpenapiUrl] = useState('');
  const [authType, setAuthType] = useState<PluginAuthType>('bearer');
  const [authHeaderName, setAuthHeaderName] = useState('Authorization');
  const [authSecret, setAuthSecret] = useState('');
  const [customHeadersText, setCustomHeadersText] = useState('{}');
  const [savingPlugin, setSavingPlugin] = useState(false);

  // Selected Plugin for Action Runner / OpenAPI Import
  const [runnerPluginId, setRunnerPluginId] = useState<string>('');
  const [runnerMethod, setRunnerMethod] = useState<PluginActionDef['method']>('GET');
  const [runnerPath, setRunnerPath] = useState('/');
  const [runnerBody, setRunnerBody] = useState('');
  const [runnerSaveVault, setRunnerSaveVault] = useState(false);
  const [runnerExtractContractors, setRunnerExtractContractors] = useState(false);
  const [runningAction, setRunningAction] = useState(false);
  const [actionResult, setActionResult] = useState<{
    ok: boolean;
    status: number;
    durationMs: number;
    error: string | null;
    response: unknown;
    contractorsExtracted?: number;
    vaultFileId?: string | null;
  } | null>(null);

  // OpenAPI Discovery inline state
  const [openApiTargetId, setOpenApiTargetId] = useState<string | null>(null);
  const [openApiFetchUrl, setOpenApiFetchUrl] = useState('');
  const [openApiSpecPaste, setOpenApiSpecPaste] = useState('');
  const [importingOpenApi, setImportingOpenApi] = useState(false);

  // CoinTracker Wallet Sync Input
  const [ctWalletInput, setCtWalletInput] = useState('');
  const [syncingCt, setSyncingCt] = useState(false);

  // Inbound Plugin API Key Minting
  const [keyLabel, setKeyLabel] = useState('ChatGPT + CoinTracker Bridge');
  const [keyScopes, setKeyScopes] = useState<string[]>([
    'portfolio:read',
    'wallets:read',
    'wallets:write',
    'quotes:create',
    'contractors:write',
    'vault:write',
  ]);
  const [keyAuthSecret, setKeyAuthSecret] = useState('');
  const [mintedRawKey, setMintedRawKey] = useState<string | null>(null);
  const [mintingKey, setMintingKey] = useState(false);

  // Contractor Payable & Full Info Form
  const [ctrName, setCtrName] = useState('');
  const [ctrEmail, setCtrEmail] = useState('');
  const [ctrRef, setCtrRef] = useState('');
  const [ctrCcy, setCtrCcy] = useState('USD');
  const [ctrAmount, setCtrAmount] = useState('');
  const [ctrDue, setCtrDue] = useState('');
  const [ctrPayoutMethod, setCtrPayoutMethod] = useState<'bank_fiat' | 'crypto_wallet' | 'spend_any'>('spend_any');
  const [ctrWalletAddr, setCtrWalletAddr] = useState('');
  const [ctrWalletNet, setCtrWalletNet] = useState('ethereum');
  const [ctrTaxStatus, setCtrTaxStatus] = useState('W-9 Verified');
  const [ctrCategory, setCtrCategory] = useState('Engineering');
  const [ctrVaultFileId, setCtrVaultFileId] = useState('');
  const [ctrNotes, setCtrNotes] = useState('');
  const [savingCtr, setSavingCtr] = useState(false);
  const [stagePick, setStagePick] = useState<Record<string, { accountId: string; destinationId: string }>>({});

  // Per-contractor Spend Any inline form
  const [ctrSpendAccount, setCtrSpendAccount] = useState<Record<string, string>>({});
  const [ctrSpendAuth, setCtrSpendAuth] = useState<Record<string, string>>({});
  const [settlingCtrId, setSettlingCtrId] = useState<string | null>(null);

  // Direct General Spend Any Form (spend from ANY asset/fiat/U7D account)
  const [spendSourceAccId, setSpendSourceAccId] = useState(portfolio.accounts[0]?.id || 'acc-usd');
  const [spendRecipient, setSpendRecipient] = useState('');
  const [spendTargetCcy, setSpendTargetCcy] = useState('USD');
  const [spendTargetAmount, setSpendTargetAmount] = useState('');
  const [spendWalletAddr, setSpendWalletAddr] = useState('');
  const [spendWalletNet, setSpendWalletNet] = useState('ethereum');
  const [spendNote, setSpendNote] = useState('');
  const [spendAuthSecret, setSpendAuthSecret] = useState('');
  const [executingSpend, setExecutingSpend] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [hub, banking, ct, vault] = await Promise.all([
        apiRequest<PluginsHubResponse>('/plugins'),
        apiRequest<{ destinations: BankDestination[] }>('/banking'),
        apiRequest<CoinTrackerUnifiedBundle>(`/plugins/cointracker/bundle?currency=${encodeURIComponent(portfolio.reportingCurrency)}`),
        apiRequest<{ files: VaultFileRecord[] }>('/vault'),
      ]);
      setData(hub);
      setDestinations(banking.destinations);
      setCtBundle(ct);
      setVaultFiles(vault.files || []);
      if (hub.plugins.length > 0 && !runnerPluginId) {
        const first = hub.plugins[0];
        setRunnerPluginId(first.id);
        if (first.actions[0]) {
          setRunnerMethod(first.actions[0].method);
          setRunnerPath(first.actions[0].path);
          setRunnerBody(first.actions[0].sampleBody ? JSON.stringify(first.actions[0].sampleBody, null, 2) : '');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load plugins hub');
    } finally {
      setLoading(false);
    }
  }, [portfolio.reportingCurrency, runnerPluginId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const applyPreset = (preset: PluginPreset) => {
    setEditingId(undefined);
    setTemplateId(preset.templateId);
    setName(preset.name);
    setCategory(preset.category);
    setDescription(preset.description);
    setBaseUrl(preset.defaultBaseUrl);
    setOpenapiUrl(preset.defaultOpenApiUrl || '');
    setAuthType(preset.authType);
    setAuthHeaderName(preset.authHeaderName);
    setAuthSecret('');
    setCustomHeadersText('{}');
    setNotice(`Loaded preset "${preset.name}". Enter your HTTPS URL and write-only API key to connect.`);
    setError(null);
  };

  const handleEditPlugin = (plg: PluginRecord) => {
    setEditingId(plg.id);
    setTemplateId(plg.templateId);
    setName(plg.name);
    setCategory(plg.category);
    setDescription(plg.description);
    setBaseUrl(plg.baseUrl);
    setOpenapiUrl(plg.openapiUrl || '');
    setAuthType(plg.authType);
    setAuthHeaderName(plg.authHeaderName);
    setAuthSecret('');
    setCustomHeadersText(JSON.stringify(plg.headers || {}, null, 2));
    setNotice(`Editing "${plg.name}". Leave the credential blank to keep the existing encrypted key.`);
    setError(null);
  };

  const handleSavePlugin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPlugin(true);
    setError(null);
    setNotice(null);
    try {
      let headers: Record<string, string> = {};
      if (customHeadersText.trim()) {
        headers = JSON.parse(customHeadersText);
      }
      const res = await apiRequest<{ plugin: PluginRecord }>('/plugins', {
        method: 'POST',
        body: JSON.stringify({
          id: editingId,
          name,
          category,
          templateId,
          description,
          baseUrl,
          openapiUrl: openapiUrl || undefined,
          authType,
          authHeaderName,
          authSecret: authSecret || undefined,
          headers,
        }),
      });
      setEditingId(undefined);
      setAuthSecret('');
      setRunnerPluginId(res.plugin.id);
      if (res.plugin.actions[0]) {
        setRunnerMethod(res.plugin.actions[0].method);
        setRunnerPath(res.plugin.actions[0].path);
        setRunnerBody(
          res.plugin.actions[0].sampleBody ? JSON.stringify(res.plugin.actions[0].sampleBody, null, 2) : ''
        );
      }
      setNotice(`Saved plugin "${res.plugin.name}" with server-side AES-256-GCM encryption.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save plugin');
    } finally {
      setSavingPlugin(false);
    }
  };

  const handleTestPlugin = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; status: number; durationMs: number; error: string | null }>(
        `/plugins/${id}/test`,
        { method: 'POST' }
      );
      setNotice(
        res.ok
          ? `Connection verified (HTTP ${res.status} in ${res.durationMs} ms).`
          : `Probe returned HTTP ${res.status || 'ERR'}: ${res.error || 'failed'}`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connectivity test failed');
    }
  };

  const handleDeletePlugin = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/plugins/${id}`, { method: 'DELETE' });
      if (runnerPluginId === id) setRunnerPluginId('');
      setNotice('Plugin removed.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleDiscoverOpenApi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openApiTargetId) return;
    setImportingOpenApi(true);
    setError(null);
    try {
      const res = await apiRequest<{ actionCount: number; title?: string }>(
        `/plugins/${openApiTargetId}/discover-openapi`,
        {
          method: 'POST',
          body: JSON.stringify({
            openapiUrl: openApiFetchUrl.trim() || undefined,
            specJson: openApiSpecPaste.trim() || undefined,
          }),
        }
      );
      setNotice(`Imported ${res.actionCount} OpenAPI endpoint(s)${res.title ? ` from "${res.title}"` : ''}.`);
      setOpenApiTargetId(null);
      setOpenApiFetchUrl('');
      setOpenApiSpecPaste('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OpenAPI import failed');
    } finally {
      setImportingOpenApi(false);
    }
  };

  const handleSyncCoinTrackerAllWallets = async () => {
    setSyncingCt(true);
    setError(null);
    setNotice(null);
    try {
      let walletsPayload: Array<{ label?: string; address: string; network?: string }> | undefined;
      let csvOrText: string | undefined;
      const trimmed = ctWalletInput.trim();
      if (trimmed) {
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
          const parsed = JSON.parse(trimmed);
          walletsPayload = Array.isArray(parsed) ? parsed : parsed.wallets;
        } else {
          csvOrText = trimmed;
        }
      }
      const res = await apiRequest<{ importedCount: number; skippedDuplicate: number }>(
        '/plugins/cointracker/import-wallets',
        {
          method: 'POST',
          body: JSON.stringify({
            wallets: walletsPayload,
            csvOrText,
            scanVault: true,
            includeContractors: true,
          }),
        }
      );
      setCtWalletInput('');
      setNotice(
        `CoinTracker & Vault sync complete: ${res.importedCount} new wallet(s) integrated (${res.skippedDuplicate} already tracked).`
      );
      await Promise.all([loadAll(), onRefreshPortfolio()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CoinTracker wallet integration failed');
    } finally {
      setSyncingCt(false);
    }
  };

  const handleRunAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!runnerPluginId) return;
    setRunningAction(true);
    setError(null);
    setActionResult(null);
    try {
      let bodyJson: unknown = undefined;
      if (runnerMethod !== 'GET' && runnerMethod !== 'DELETE' && runnerBody.trim()) {
        bodyJson = JSON.parse(runnerBody);
      }
      const res = await apiRequest<{
        ok: boolean;
        status: number;
        durationMs: number;
        error: string | null;
        response: unknown;
        contractorsExtracted: number;
        vaultFileId: string | null;
      }>(`/plugins/${runnerPluginId}/invoke`, {
        method: 'POST',
        body: JSON.stringify({
          method: runnerMethod,
          endpointPath: runnerPath,
          bodyJson,
          saveToVault: runnerSaveVault,
          extractContractors: runnerExtractContractors,
        }),
      });
      setActionResult(res);
      if (res.contractorsExtracted > 0 || res.vaultFileId) {
        setNotice(
          [
            res.contractorsExtracted > 0 ? `Extracted ${res.contractorsExtracted} contractor payable(s).` : '',
            res.vaultFileId ? 'Saved output into Folder Vault.' : '',
          ]
            .filter(Boolean)
            .join(' ')
        );
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action execution failed');
    } finally {
      setRunningAction(false);
    }
  };

  const handleMintKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setMintingKey(true);
    setError(null);
    setMintedRawKey(null);
    try {
      const res = await apiRequest<{ rawKey: string; label: string }>('/plugins/keys', {
        method: 'POST',
        body: JSON.stringify({
          label: keyLabel,
          scopes: keyScopes,
          authorizationSecret: keyAuthSecret,
        }),
      });
      setMintedRawKey(res.rawKey);
      setKeyAuthSecret('');
      setNotice(`Generated scoped Plugin API Key "${res.label}". Copy it now — it is hashed and never shown again.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate Plugin API Key');
    } finally {
      setMintingKey(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/plugins/keys/${id}`, { method: 'DELETE' });
      setNotice('Plugin API Key revoked.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revoke failed');
    }
  };

  const handleCreateContractor = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCtr(true);
    setError(null);
    try {
      await apiRequest('/plugins/contractors', {
        method: 'POST',
        body: JSON.stringify({
          contractorName: ctrName,
          contractorEmail: ctrEmail || undefined,
          referenceCode: ctrRef,
          currency: ctrCcy,
          amountDecimal: ctrAmount,
          dueDate: ctrDue || undefined,
          payoutMethod: ctrPayoutMethod,
          walletAddress: ctrWalletAddr || undefined,
          walletNetwork: ctrWalletAddr ? ctrWalletNet : undefined,
          taxIdStatus: ctrTaxStatus || undefined,
          expenseCategory: ctrCategory || undefined,
          vaultFileId: ctrVaultFileId || undefined,
          notesInfo: ctrNotes || undefined,
        }),
      });
      setCtrName('');
      setCtrEmail('');
      setCtrRef('');
      setCtrAmount('');
      setCtrDue('');
      setCtrWalletAddr('');
      setCtrVaultFileId('');
      setCtrNotes('');
      setNotice('Contractor payable & profile info saved. Available to CoinTracker and Spend Any.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record contractor bill');
    } finally {
      setSavingCtr(false);
    }
  };

  const handleStageContractorDraft = async (recordId: string, currency: string) => {
    const fiatAccs = portfolio.accounts.filter((a) => a.kind === 'fiat' && a.currency === currency);
    const matchingDests = destinations.filter((d) => d.currency === currency && d.verification_status === 'verified');
    const chosen = stagePick[recordId] || {
      accountId: fiatAccs[0]?.id || '',
      destinationId: matchingDests[0]?.id || '',
    };
    if (!chosen.accountId || !chosen.destinationId) {
      setError(`Add a verified ${currency} bank destination in Banking & Cash-Out first, or use Spend Any below to pay from any account.`);
      return;
    }
    setError(null);
    try {
      await apiRequest(`/plugins/contractors/${recordId}/stage-payout`, {
        method: 'POST',
        body: JSON.stringify(chosen),
      });
      setNotice('Contractor payout staged as a Banking draft. Authorize cash-out in Banking & Cash-Out.');
      await Promise.all([loadAll(), onRefreshPortfolio()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stage contractor draft');
    }
  };

  const handleSpendAnyContractor = async (recordId: string) => {
    const sourceAccountId = ctrSpendAccount[recordId] || portfolio.accounts[0]?.id || 'acc-usd';
    const authorizationSecret = ctrSpendAuth[recordId] || '';
    setSettlingCtrId(recordId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        txId: string;
        sourceCurrency: string;
        spendSourceDecimal: string;
        targetCurrency: string;
        targetAmountDecimal: string;
      }>(`/plugins/contractors/${recordId}/spend-any`, {
        method: 'POST',
        body: JSON.stringify({
          sourceAccountId,
          authorizationSecret,
        }),
      });
      setCtrSpendAuth((prev) => ({ ...prev, [recordId]: '' }));
      setNotice(
        `Spend Any settled: ${res.spendSourceDecimal} ${res.sourceCurrency} spent for ${res.targetAmountDecimal} ${res.targetCurrency} (Ledger ${res.txId}). Exported to CoinTracker tax lots.`
      );
      await Promise.all([loadAll(), onRefreshPortfolio()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Spend Any contractor payout failed');
    } finally {
      setSettlingCtrId(null);
    }
  };

  const handleGeneralSpendAny = async (e: React.FormEvent) => {
    e.preventDefault();
    setExecutingSpend(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        txId: string;
        sourceCurrency: string;
        spendSourceDecimal: string;
        targetCurrency: string;
        targetAmountDecimal: string;
      }>('/plugins/spend-any', {
        method: 'POST',
        body: JSON.stringify({
          sourceAccountId: spendSourceAccId,
          recipientLabel: spendRecipient,
          targetCurrency: spendTargetCcy,
          targetAmountDecimal: spendTargetAmount,
          destinationWalletAddress: spendWalletAddr || undefined,
          destinationNetwork: spendWalletAddr ? spendWalletNet : undefined,
          note: spendNote || undefined,
          authorizationSecret: spendAuthSecret,
        }),
      });
      setSpendRecipient('');
      setSpendTargetAmount('');
      setSpendWalletAddr('');
      setSpendNote('');
      setSpendAuthSecret('');
      setNotice(
        `Spend Any executed: ${res.spendSourceDecimal} ${res.sourceCurrency} settled for ${res.targetAmountDecimal} ${res.targetCurrency} (${res.txId}).`
      );
      await Promise.all([loadAll(), onRefreshPortfolio()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Spend Any execution failed');
    } finally {
      setExecutingSpend(false);
    }
  };

  const openApiFullUrl = `${window.location.origin}/api/plugins/openapi.json`;
  const activeRunnerPlugin = data?.plugins.find((p) => p.id === runnerPluginId) || null;
  const fiatAccounts = portfolio.accounts.filter((a) => a.kind === 'fiat');

  if (loading || !data) {
    return (
      <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
        Loading Universal Plugin, CoinTracker &amp; Contractor Hub...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Universal Plugins, CoinTracker, Contractor Info &amp; Spend Any
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Integrate CoinTracker across all wallets and Vault files, connect ChatGPT/MCP or Deel/Gusto/Stripe Connect, manage complete contractor info, and spend any fiat, U7D, or crypto balance.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadAll()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh Hub</span>
        </button>
      </div>

      {error && (
        <div className="p-3 text-xs rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-xs rounded-lg border border-teal-200 dark:border-teal-900 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300">
          {notice}
        </div>
      )}

      {/* CoinTracker All-Wallets, Vault & Contractor Tax Sync */}
      {ctBundle && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Wallet className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                <span>CoinTracker All-Wallets, Vault &amp; Contractor Sync</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Aggregates every UNIFIED7 wallet, on-chain asset, custody/fiat account, Folder Vault address, contractor wallet, and Spend Any tax disposal lot.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => downloadWithAuth('/plugins/cointracker/export.csv', 'unified7-cointracker-sync.csv')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>CoinTracker CSV</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadWithAuth(
                    `/plugins/cointracker/bundle?currency=${encodeURIComponent(portfolio.reportingCurrency)}`,
                    'unified7-cointracker-all-wallets.json'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium cursor-pointer"
              >
                <FileJson className="w-3.5 h-3.5" />
                <span>Export All Wallets &amp; Info JSON</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Main Wallets</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-0.5">{ctBundle.summary.registeredWallets}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">On-Chain Assets</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-0.5">{ctBundle.summary.discoveredOnChainAssets}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Accounts</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-0.5">{ctBundle.summary.custodyAndFiatAccounts}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Contractor Wallets</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-0.5">{ctBundle.summary.contractorsWithWalletInfo}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Vault Docs</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-0.5">{ctBundle.summary.vaultFilesCount}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Tracked Value ({ctBundle.reportingCurrency})</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-0.5">{ctBundle.summary.totalEstimatedValueReporting}</div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 text-xs">
            <input
              type="text"
              value={ctWalletInput}
              onChange={(e) => setCtWalletInput(e.target.value)}
              placeholder="Optional: paste CoinTracker wallet addresses, CSV text, or JSON array — or leave blank to scan all Vault & Contractor wallets"
              className="flex-1 px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
            />
            <button
              type="button"
              disabled={syncingCt}
              onClick={handleSyncCoinTrackerAllWallets}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-teal-700 hover:bg-teal-800 text-white font-medium shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{syncingCt ? 'Integrating...' : 'Integrate All Wallets (Vault + Contractors)'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Spend Any Multi-Asset Engine */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Coins className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <span>Spend Any Asset (Fiat, U7D, Stablecoins or Crypto Custody)</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Spend from any UNIFIED7 account in any currency. Cross-currency spends automatically convert using live market rates, post double-entry ledger settlements, and tag CoinTracker tax disposals.
          </p>
        </div>

        <form onSubmit={handleGeneralSpendAny} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <select
            value={spendSourceAccId}
            onChange={(e) => setSpendSourceAccId(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          >
            {portfolio.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                Spend {a.currency} · {a.name} ({a.availableFormatted})
              </option>
            ))}
          </select>
          <input
            type="text"
            required
            placeholder="Recipient / Vendor / Expense Label"
            value={spendRecipient}
            onChange={(e) => setSpendRecipient(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
          <div className="flex gap-2">
            <select
              value={spendTargetCcy}
              onChange={(e) => setSpendTargetCcy(e.target.value)}
              className="w-24 px-2 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
            >
              {['USD', 'CAD', 'EUR', 'GBP', 'U7D', 'BTC', 'ETH', 'SOL', 'USDC'].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              min="0.000001"
              required
              placeholder="Amount"
              value={spendTargetAmount}
              onChange={(e) => setSpendTargetAmount(e.target.value)}
              className="flex-1 px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
            />
          </div>
          <input
            type="text"
            placeholder="Optional Wallet Address (0x... / bc1...)"
            value={spendWalletAddr}
            onChange={(e) => setSpendWalletAddr(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          />
          <select
            value={spendWalletNet}
            onChange={(e) => setSpendWalletNet(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          >
            {['ethereum', 'polygon', 'arbitrum', 'base', 'bitcoin', 'solana'].map((n) => (
              <option key={n} value={n}>
                Network: {n}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Memo / Info note"
            value={spendNote}
            onChange={(e) => setSpendNote(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
          <input
            type="password"
            required
            placeholder="Principal Password or MFA Code"
            value={spendAuthSecret}
            onChange={(e) => setSpendAuthSecret(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
          <button
            type="submit"
            disabled={executingSpend}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-teal-700 hover:bg-teal-800 text-white font-medium cursor-pointer disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{executingSpend ? 'Settling...' : 'Authorize & Spend'}</span>
          </button>
        </form>
      </section>

      {/* Contractor Info, Wallets, Tax Status & Spend Any Payouts */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Users className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <span>Contractor Info, Wallets &amp; Flexible Payout Queue</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Store contractor wallet addresses, tax status, Vault attachments, and notes — then settle via Bank Payout Draft or Spend Any Asset.
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateBanking}
            className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
          >
            Open Banking &amp; Cash-Out →
          </button>
        </div>

        <form onSubmit={handleCreateContractor} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <input
            type="text"
            required
            placeholder="Contractor / Vendor Name"
            value={ctrName}
            onChange={(e) => setCtrName(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
          <input
            type="email"
            placeholder="Email (optional)"
            value={ctrEmail}
            onChange={(e) => setCtrEmail(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
          <input
            type="text"
            required
            placeholder="Invoice Ref (INV-101)"
            value={ctrRef}
            onChange={(e) => setCtrRef(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          />
          <div className="flex gap-2">
            <select
              value={ctrCcy}
              onChange={(e) => setCtrCcy(e.target.value)}
              className="w-24 px-2 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
            >
              {['USD', 'CAD', 'EUR', 'GBP', 'U7D', 'BTC', 'ETH', 'SOL', 'USDC'].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              min="0.000001"
              required
              placeholder="Amount"
              value={ctrAmount}
              onChange={(e) => setCtrAmount(e.target.value)}
              className="flex-1 px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
            />
          </div>

          <input
            type="text"
            placeholder="Contractor Wallet Address (0x... / bc1...)"
            value={ctrWalletAddr}
            onChange={(e) => setCtrWalletAddr(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          />
          <select
            value={ctrWalletNet}
            onChange={(e) => setCtrWalletNet(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          >
            {['ethereum', 'polygon', 'arbitrum', 'base', 'bitcoin', 'solana'].map((n) => (
              <option key={n} value={n}>
                Wallet Net: {n}
              </option>
            ))}
          </select>
          <select
            value={ctrTaxStatus}
            onChange={(e) => setCtrTaxStatus(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          >
            {['W-9 Verified', 'W-8BEN Verified', 'Tax Form Pending', 'Exempt'].map((t) => (
              <option key={t} value={t}>
                Tax: {t}
              </option>
            ))}
          </select>
          <select
            value={ctrCategory}
            onChange={(e) => setCtrCategory(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          >
            {['Engineering', 'Design', 'Advisory', 'Operations', 'Vendor'].map((cat) => (
              <option key={cat} value={cat}>
                Category: {cat}
              </option>
            ))}
          </select>

          <select
            value={ctrPayoutMethod}
            onChange={(e) => setCtrPayoutMethod(e.target.value as 'bank_fiat' | 'crypto_wallet' | 'spend_any')}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          >
            <option value="spend_any">Method: Spend Any Asset</option>
            <option value="crypto_wallet">Method: Crypto Wallet</option>
            <option value="bank_fiat">Method: Fiat Bank Rail</option>
          </select>
          <select
            value={ctrVaultFileId}
            onChange={(e) => setCtrVaultFileId(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          >
            <option value="">Attach Vault Info / Contract (optional)</option>
            {vaultFiles.map((vf) => (
              <option key={vf.id} value={vf.id}>
                {vf.original_name} ({vf.detected_category})
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Contractor Notes / Scope Info"
            value={ctrNotes}
            onChange={(e) => setCtrNotes(e.target.value)}
            className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
          <button
            type="submit"
            disabled={savingCtr}
            className="px-3 py-2 rounded-md bg-teal-700 hover:bg-teal-800 text-white font-medium cursor-pointer disabled:opacity-50"
          >
            {savingCtr ? 'Saving Info...' : 'Save Contractor & Bill'}
          </button>
        </form>

        {data.contractorRecords.length === 0 ? (
          <div className="text-xs text-slate-500 dark:text-slate-400">
            No contractor payables queued yet. Sync from a contractor plugin or submit one above.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {data.contractorRecords.map((rec) => {
              const matchingAccs = fiatAccounts.filter((a) => a.currency === rec.currency);
              const matchingDests = destinations.filter(
                (d) => d.currency === rec.currency && d.verification_status === 'verified'
              );
              const pick = stagePick[rec.id] || {
                accountId: matchingAccs[0]?.id || '',
                destinationId: matchingDests[0]?.id || '',
              };
              const spendAccId = ctrSpendAccount[rec.id] || portfolio.accounts[0]?.id || 'acc-usd';
              const linkedVault = rec.vault_file_id ? vaultFiles.find((v) => v.id === rec.vault_file_id) : null;

              return (
                <div key={rec.id} className="py-3.5 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {rec.contractor_name} ·{' '}
                        <span className="font-mono tabular-nums">
                          {rec.amount_decimal} {rec.currency}
                        </span>
                        {rec.expense_category ? ` · ${rec.expense_category}` : ''}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Ref {rec.reference_code} · Status {rec.status}
                        {rec.tax_id_status ? ` · ${rec.tax_id_status}` : ''}
                        {rec.wallet_address ? ` · Wallet ${rec.wallet_network || 'evm'}:${rec.wallet_address.slice(0, 10)}...` : ''}
                        {rec.transfer_id ? ` · Draft ${rec.transfer_id}` : ''}
                        {rec.ledger_tx_id ? ` · Settled ${rec.paid_amount_decimal} ${rec.paid_currency} (${rec.ledger_tx_id})` : ''}
                      </div>
                      {(rec.notes_info || linkedVault) && (
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                          {rec.notes_info ? <span>Info: {rec.notes_info}</span> : null}
                          {rec.notes_info && linkedVault ? ' · ' : ''}
                          {linkedVault ? <span className="font-mono">Vault: {linkedVault.original_name}</span> : null}
                        </div>
                      )}
                    </div>

                    {rec.status !== 'pending_review' && (
                      <span className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 font-mono">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>
                          {rec.status === 'settled_spend_any' ? 'Settled via Spend Any' : 'Staged for Banking Auth'}
                        </span>
                      </span>
                    )}
                  </div>

                  {rec.status === 'pending_review' && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {/* Path 1: Spend Any Account Now */}
                      <select
                        value={spendAccId}
                        onChange={(e) => setCtrSpendAccount((prev) => ({ ...prev, [rec.id]: e.target.value }))}
                        className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                      >
                        {portfolio.accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            Spend {a.currency} ({a.availableFormatted})
                          </option>
                        ))}
                      </select>
                      <input
                        type="password"
                        placeholder="Password / MFA for Spend Any"
                        value={ctrSpendAuth[rec.id] || ''}
                        onChange={(e) => setCtrSpendAuth((prev) => ({ ...prev, [rec.id]: e.target.value }))}
                        className="w-44 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                      />
                      <button
                        type="button"
                        disabled={settlingCtrId === rec.id}
                        onClick={() => handleSpendAnyContractor(rec.id)}
                        className="px-3 py-1.5 rounded bg-teal-700 hover:bg-teal-800 text-white font-medium cursor-pointer disabled:opacity-50"
                      >
                        {settlingCtrId === rec.id ? 'Settling...' : 'Spend Any Asset Now'}
                      </button>

                      {/* Path 2: Fiat Bank Draft */}
                      {matchingDests.length > 0 && matchingAccs.length > 0 && (
                        <>
                          <select
                            value={pick.accountId}
                            onChange={(e) =>
                              setStagePick((prev) => ({
                                ...prev,
                                [rec.id]: { ...pick, accountId: e.target.value },
                              }))
                            }
                            className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                          >
                            {matchingAccs.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.code} ({a.availableFormatted})
                              </option>
                            ))}
                          </select>
                          <select
                            value={pick.destinationId}
                            onChange={(e) =>
                              setStagePick((prev) => ({
                                ...prev,
                                [rec.id]: { ...pick, destinationId: e.target.value },
                              }))
                            }
                            className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                          >
                            {matchingDests.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => handleStageContractorDraft(rec.id, rec.currency)}
                            className="px-3 py-1.5 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium cursor-pointer"
                          >
                            Stage Bank Draft
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick-Connect Plugin Presets */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-2">
            <Blocks className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <h2 className="text-sm font-semibold">Plugin Catalog &amp; Quick Presets</h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Includes CoinTracker, ChatGPT / OpenAI, MCP, Deel / Gusto, Stripe Connect, QuickBooks / Xero &amp; Custom REST
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {data.presets.map((preset) => {
            const selected = templateId === preset.templateId && !editingId;
            return (
              <button
                key={preset.templateId}
                type="button"
                onClick={() => applyPreset(preset)}
                className={`text-left p-4 rounded-lg border transition-colors cursor-pointer ${
                  selected
                    ? 'border-teal-600 bg-teal-50/50 dark:bg-teal-950/20'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {preset.name}
                  </span>
                  <span className="text-[11px] font-mono text-teal-700 dark:text-teal-400 shrink-0">
                    {preset.authType}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  {CATEGORY_LABELS[preset.category]} · {preset.actions.length} preset action(s)
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-2 line-clamp-2">
                  {preset.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Connect / Edit Plugin Form + Action Runner */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Plus className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <span>{editingId ? 'Edit Connected Plugin' : 'Connect External Plugin'}</span>
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={() => setEditingId(undefined)}
                className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                Cancel Edit
              </button>
            )}
          </div>

          <form onSubmit={handleSavePlugin} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Plugin Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as PluginCategory)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-slate-600 dark:text-slate-400 mb-1">
                Base HTTPS URL (SSRF-validated)
              </label>
              <input
                type="url"
                required
                placeholder="https://api.example.com"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Auth Method</label>
                <select
                  value={authType}
                  onChange={(e) => setAuthType(e.target.value as PluginAuthType)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="bearer">Bearer Token (Authorization)</option>
                  <option value="api_key_header">Custom API Key Header</option>
                  <option value="basic">HTTP Basic Auth</option>
                  <option value="hmac_sha256">HMAC-SHA256 Signed Requests</option>
                  <option value="none">No Authentication</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Auth Header Name</label>
                <input
                  type="text"
                  value={authHeaderName}
                  onChange={(e) => setAuthHeaderName(e.target.value)}
                  disabled={authType === 'none' || authType === 'hmac_sha256'}
                  placeholder="Authorization or X-API-Key"
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono disabled:opacity-50"
                />
              </div>
            </div>

            {authType !== 'none' && (
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">
                  Write-Only API Key / Token (AES-256-GCM encrypted on server)
                </label>
                <input
                  type="password"
                  value={authSecret}
                  onChange={(e) => setAuthSecret(e.target.value)}
                  placeholder={editingId ? 'Leave blank to keep existing stored credential' : 'sk-... / token / secret'}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">
                  OpenAPI Spec URL (optional)
                </label>
                <input
                  type="url"
                  value={openapiUrl}
                  onChange={(e) => setOpenapiUrl(e.target.value)}
                  placeholder="https://api.example.com/openapi.json"
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">
                  Extra Headers JSON
                </label>
                <input
                  type="text"
                  value={customHeadersText}
                  onChange={(e) => setCustomHeadersText(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={savingPlugin}
              className="w-full py-2 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-700 text-white font-medium cursor-pointer disabled:opacity-50"
            >
              {savingPlugin ? 'Encrypting & Saving...' : editingId ? 'Update Plugin Connection' : 'Save & Connect Plugin'}
            </button>
          </form>
        </section>

        {/* Outbound Action Runner */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Zap className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <span>Execute Plugin Action / Sync Data</span>
            </h2>
            {activeRunnerPlugin && (
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {activeRunnerPlugin.baseUrl}
              </span>
            )}
          </div>

          {data.plugins.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg p-6 text-center">
              Connect a plugin on the left (e.g. CoinTracker, ChatGPT/OpenAI, Deel/Gusto Contractor Sync, Stripe Connect, or any REST API) to execute endpoints and sync data.
            </div>
          ) : (
            <form onSubmit={handleRunAction} className="space-y-3 text-xs flex-1 flex flex-col">
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Target Plugin</label>
                <select
                  value={runnerPluginId}
                  onChange={(e) => {
                    const plg = data.plugins.find((p) => p.id === e.target.value);
                    setRunnerPluginId(e.target.value);
                    if (plg?.actions[0]) {
                      setRunnerMethod(plg.actions[0].method);
                      setRunnerPath(plg.actions[0].path);
                      setRunnerBody(
                        plg.actions[0].sampleBody ? JSON.stringify(plg.actions[0].sampleBody, null, 2) : ''
                      );
                    }
                  }}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {data.plugins.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.status})
                    </option>
                  ))}
                </select>
              </div>

              {activeRunnerPlugin && activeRunnerPlugin.actions.length > 0 && (
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">
                    Discovered / Preset Endpoints
                  </label>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {activeRunnerPlugin.actions.map((act, idx) => (
                      <button
                        key={`${act.method}-${act.path}-${idx}`}
                        type="button"
                        onClick={() => {
                          setRunnerMethod(act.method);
                          setRunnerPath(act.path);
                          setRunnerBody(act.sampleBody ? JSON.stringify(act.sampleBody, null, 2) : '');
                        }}
                        className="px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 hover:border-teal-600 cursor-pointer"
                        title={act.description}
                      >
                        {act.method} {act.path}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <select
                  value={runnerMethod}
                  onChange={(e) => setRunnerMethod(e.target.value as PluginActionDef['method'])}
                  className="w-24 px-2 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                >
                  {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  value={runnerPath}
                  onChange={(e) => setRunnerPath(e.target.value)}
                  placeholder="/v1/wallets"
                  className="flex-1 px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                />
              </div>

              {runnerMethod !== 'GET' && runnerMethod !== 'DELETE' && (
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">Request JSON Body</label>
                  <textarea
                    rows={3}
                    value={runnerBody}
                    onChange={(e) => setRunnerBody(e.target.value)}
                    placeholder='{"key": "value"}'
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                  />
                </div>
              )}

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={runnerSaveVault}
                    onChange={(e) => setRunnerSaveVault(e.target.checked)}
                  />
                  <span>Save response JSON to Folder Vault</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={runnerExtractContractors}
                    onChange={(e) => setRunnerExtractContractors(e.target.checked)}
                  />
                  <span>Extract contractor invoices to Payout Queue</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={runningAction}
                className="inline-flex items-center justify-center gap-1.5 py-2 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-slate-200 text-white dark:text-slate-900 font-medium cursor-pointer disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{runningAction ? 'Executing...' : 'Run Plugin Request'}</span>
              </button>

              {actionResult && (
                <div className="mt-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono overflow-x-auto max-h-48">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={actionResult.ok ? 'text-teal-700 dark:text-teal-400' : 'text-rose-600'}>
                      HTTP {actionResult.status || 'ERR'} {actionResult.error ? `· ${actionResult.error}` : ''}
                    </span>
                    <span className="text-slate-500 tabular-nums">{actionResult.durationMs} ms</span>
                  </div>
                  <pre className="whitespace-pre-wrap break-words text-slate-700 dark:text-slate-300">
                    {typeof actionResult.response === 'string'
                      ? actionResult.response
                      : JSON.stringify(actionResult.response, null, 2)}
                  </pre>
                </div>
              )}
            </form>
          )}
        </section>
      </div>

      {/* Connected Plugins Directory */}
      {data.plugins.length > 0 && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <h2 className="text-sm font-semibold mb-3">Connected External Plugins ({data.plugins.length})</h2>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {data.plugins.map((plg) => (
              <div key={plg.id} className="py-3.5 flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100">{plg.name}</span>
                    <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {CATEGORY_LABELS[plg.category]} · {plg.status}
                      {plg.lastLatencyMs !== null ? ` · ${plg.lastLatencyMs} ms` : ''}
                    </span>
                  </div>
                  <div className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {plg.baseUrl} · {plg.hasCredential ? `Encrypted ${plg.authType}` : 'No credential'} · {plg.actions.length} action(s)
                  </div>
                  {plg.lastError && (
                    <div className="text-xs text-rose-600 dark:text-rose-400 mt-1">{plg.lastError}</div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
                  <button
                    type="button"
                    onClick={() => handleTestPlugin(plg.id)}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenApiTargetId(plg.id);
                      setOpenApiFetchUrl(plg.openapiUrl || `${plg.baseUrl}/openapi.json`);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <FileJson className="w-3.5 h-3.5" />
                    <span>Import OpenAPI</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRunnerPluginId(plg.id);
                      if (plg.actions[0]) {
                        setRunnerMethod(plg.actions[0].method);
                        setRunnerPath(plg.actions[0].path);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Select in Runner
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEditPlugin(plg)}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeletePlugin(plg.id)}
                    aria-label={`Remove ${plg.name}`}
                    className="p-1.5 rounded-md border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {openApiTargetId && (
            <form
              onSubmit={handleDiscoverOpenApi}
              className="mt-4 p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold">Auto-Discover OpenAPI / Swagger Endpoints</span>
                <button
                  type="button"
                  onClick={() => setOpenApiTargetId(null)}
                  className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                >
                  Close
                </button>
              </div>
              <input
                type="url"
                value={openApiFetchUrl}
                onChange={(e) => setOpenApiFetchUrl(e.target.value)}
                placeholder="https://api.example.com/openapi.json"
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              />
              <textarea
                rows={4}
                value={openApiSpecPaste}
                onChange={(e) => setOpenApiSpecPaste(e.target.value)}
                placeholder="Or paste OpenAPI 3.x / Swagger 2.0 JSON directly here..."
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              />
              <button
                type="submit"
                disabled={importingOpenApi}
                className="px-4 py-2 rounded-md bg-teal-700 text-white font-medium cursor-pointer disabled:opacity-50"
              >
                {importingOpenApi ? 'Importing...' : 'Parse & Register Endpoints'}
              </button>
            </form>
          )}
        </section>
      )}

      {/* Inbound ChatGPT Custom GPT Actions, CoinTracker Bridge & Scoped API Keys */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Bot className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <span>Inbound ChatGPT GPT Actions, CoinTracker Sync &amp; Agent Gateway</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Let ChatGPT Custom GPTs, CoinTracker bridges, Claude/MCP tools, or contractor portals read all wallets, sync contractor info, request quotes, or write Vault notes. Live Spend Any and cash-outs remain locked behind Principal authorization.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 text-xs">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(openApiFullUrl);
                setNotice('Copied UNIFIED7 OpenAPI 3.1 URL to clipboard.');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy OpenAPI URL</span>
            </button>
            <a
              href="/api/plugins/openapi.json"
              download="unified7-chatgpt-actions-openapi.json"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download OpenAPI 3.1 JSON</span>
            </a>
          </div>
        </div>

        <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono break-all">
          OpenAPI Schema Endpoint: {openApiFullUrl}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
          <form onSubmit={handleMintKey} className="space-y-3 text-xs border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <div className="font-semibold flex items-center gap-2 text-slate-900 dark:text-slate-100">
              <KeyRound className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <span>Generate Scoped Plugin API Key</span>
            </div>
            <div>
              <label className="block text-slate-600 dark:text-slate-400 mb-1">Key Label</label>
              <input
                type="text"
                required
                value={keyLabel}
                onChange={(e) => setKeyLabel(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-slate-600 dark:text-slate-400 mb-1">Allowed Scopes</label>
              <div className="grid grid-cols-2 gap-2">
                {data.availableScopes.map((scope) => (
                  <label key={scope} className="inline-flex items-center gap-1.5 font-mono cursor-pointer">
                    <input
                      type="checkbox"
                      checked={keyScopes.includes(scope)}
                      onChange={(e) => {
                        setKeyScopes((prev) =>
                          e.target.checked ? [...prev, scope] : prev.filter((s) => s !== scope)
                        );
                      }}
                    />
                    <span>{scope}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-slate-600 dark:text-slate-400 mb-1">
                Principal Password or MFA Code (required)
              </label>
              <input
                type="password"
                required
                value={keyAuthSecret}
                onChange={(e) => setKeyAuthSecret(e.target.value)}
                placeholder="Confirm Principal password or 6-digit MFA"
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <button
              type="submit"
              disabled={mintingKey}
              className="w-full py-2 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium cursor-pointer disabled:opacity-50"
            >
              {mintingKey ? 'Generating...' : 'Mint Plugin API Key'}
            </button>

            {mintedRawKey && (
              <div className="p-3 rounded-md border border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 space-y-1.5">
                <div className="font-semibold text-teal-800 dark:text-teal-300">
                  Copy Key Now (never shown again):
                </div>
                <div className="flex items-center justify-between gap-2 font-mono break-all text-slate-900 dark:text-slate-100">
                  <span>{mintedRawKey}</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(mintedRawKey);
                      setNotice('Copied Plugin API Key.');
                    }}
                    className="px-2 py-1 rounded border border-teal-400 text-teal-800 dark:text-teal-200 shrink-0 cursor-pointer"
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}
          </form>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <div className="text-xs font-semibold mb-3">Issued Plugin API Keys ({data.apiKeys.length})</div>
            {data.apiKeys.length === 0 ? (
              <div className="text-xs text-slate-500 dark:text-slate-400">
                No plugin API keys issued yet. Mint one to connect CoinTracker bridges, ChatGPT Actions, or external agents.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.apiKeys.map((k) => (
                  <div key={k.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {k.label} ·{' '}
                        <span className={k.isActive ? 'text-teal-700 dark:text-teal-400' : 'text-slate-400'}>
                          {k.isActive ? 'active' : 'revoked'}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {k.keyPrefix}•••• · {k.scopes.join(', ')}
                      </div>
                    </div>
                    {k.isActive && (
                      <button
                        type="button"
                        onClick={() => handleRevokeKey(k.id)}
                        className="px-2.5 py-1 rounded border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 shrink-0 cursor-pointer"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Plugin Execution Audit Log */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <h2 className="text-sm font-semibold mb-3">Recent Plugin Gateway &amp; Action Executions</h2>
        {data.executions.length === 0 ? (
          <div className="text-xs text-slate-500 dark:text-slate-400">No plugin executions recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3 font-medium">Direction</th>
                  <th className="py-2 pr-3 font-medium">Action</th>
                  <th className="py-2 pr-3 font-medium">Endpoint</th>
                  <th className="py-2 pr-3 font-medium">HTTP</th>
                  <th className="py-2 pr-3 font-medium">Latency</th>
                  <th className="py-2 font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.executions.map((ex) => (
                  <tr key={ex.id}>
                    <td className="py-2 pr-3 font-mono">{ex.direction}</td>
                    <td className="py-2 pr-3">{ex.action_name}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600 dark:text-slate-300">
                      {ex.method} {ex.endpoint_path}
                    </td>
                    <td
                      className={`py-2 pr-3 font-mono tabular-nums ${
                        ex.status === 'success' ? 'text-teal-700 dark:text-teal-400' : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {ex.response_status ?? ex.status}
                    </td>
                    <td className="py-2 pr-3 font-mono tabular-nums">{ex.duration_ms} ms</td>
                    <td className="py-2 font-mono text-slate-500 dark:text-slate-400">
                      {new Date(ex.created_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
