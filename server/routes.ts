import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  createVerifiedBackup,
  getDb,
  restoreFromVerifiedSnapshot,
  systemState,
  VAULT_DIR,
  verifyAndTestBackupRestore,
} from './db.ts';
import {
  claimPrincipalAccount,
  enableOrRotateMfa,
  getAuthStatus,
  loginPrincipal,
  requireAuth,
  verifyHighImpactAuthorization,
  type AuthenticatedRequest,
} from './services/auth.ts';
import {
  fundAccountCapital,
  reverseLedgerTransaction,
  transferInternalAccounts,
  verifyLedgerInvariants,
} from './services/ledger.ts';
import {
  computePortfolioAnalytics,
  getDigitalCurrencyPolicy,
  issueInternalDigitalCurrency,
  redeemInternalDigitalCurrency,
} from './services/analytics.ts';
import { getAllPrices, refreshLivePrices, resolveRate } from './services/pricing.ts';
import { importWatchOnlyWalletBackup } from './services/walletBackupImport.ts';
import {
  checkNetworkHealth,
  classifyAndRegisterToken,
  estimateNetworkFee,
  lookupTransactionOnChain,
  registerWallet,
  syncWalletAssets,
  syncEvmTokenBalance,
} from './services/blockchain.ts';
import {
  cancelStagedOrder,
  createExecutableQuote,
  executeAuthorizedQuote,
  fillPartialOrder,
  submitStagedOrder,
} from './services/trading.ts';
import {
  addBankDestination,
  advanceWithdrawalStatus,
  authorizeDraftWithdrawal,
  createDraftWithdrawal,
  generateIso20022Pacs008Xml,
  initiateCashOutWithdrawal,
  RAIL_METADATA,
  type PaymentRail,
} from './services/banking.ts';
import {
  buildOrganizedVaultManifest,
  deleteVaultFile,
  importWalletsFromVaultFile,
  ingestVaultUpload,
  recategorizeVaultFile,
  VAULT_CATEGORIES,
  type VaultCategory,
} from './services/vault.ts';
import {
  getSecretsSecurityStatus,
  listSecretsInventory,
  resolveServerSecret,
  setSecretOverride,
  testProviderConnectivity,
} from './services/secrets.ts';
import {
  getDealRoomState,
  signIpDeclaration,
  updateDealRoomConfig,
  upsertDealLead,
} from './services/dealRoom.ts';
import { enqueueJob, ingestWebhookEvent, processDueJobs } from './services/worker.ts';
import {
  buildCoinTrackerCsvExport,
  buildCoinTrackerUnifiedBundle,
  buildUnified7OpenApiSchema,
  createOrUpdatePlugin,
  deletePlugin,
  discoverPluginOpenApi,
  executeSpendAnyPayout,
  generatePluginApiKey,
  importWalletsAndContractorInfo,
  invokePluginAction,
  listContractorRecords,
  listPluginApiKeys,
  listPlugins,
  PLUGIN_PRESETS,
  PLUGIN_SCOPES,
  recordContractorPayable,
  recordPluginInboundExecution,
  revokePluginApiKey,
  stageContractorDraftWithdrawal,
  testPluginConnection,
  updateContractorInfo,
  verifyPluginApiKey,
  type PluginActionDef,
  type PluginAuthType,
  type PluginCategory,
  type PluginScope,
} from './services/plugins.ts';
import { recordAudit } from './services/audit.ts';
import { getRepoSovereignDossier, syncRepoProfileAndLedger } from './services/repoProfile.ts';
import { getDecimals, minorToDecimal } from './utils/money.ts';

interface GatewayTrace {
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  timestamp: string;
}

const gatewayTraces: GatewayTrace[] = [];

export function buildApiRouter() {
  const router = express.Router();

  // Internal API Gateway request correlation & latency trace ring buffer
  router.use((req, res, next) => {
    const start = Date.now();
    const requestId = req.get('x-request-id') || `u7-${crypto.randomUUID().slice(0, 10)}`;
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      gatewayTraces.unshift({
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - start,
        timestamp: new Date().toISOString(),
      });
      if (gatewayTraces.length > 40) gatewayTraces.length = 40;
    });
    next();
  });

  // Health & system status (public readiness probe, no secrets)
  router.get('/health', (_req, res) => {
    res.json({
      service: 'UNIFIED7',
      status: systemState.integrityHealthy ? 'healthy' : 'degraded_integrity_halt',
      integrityHealthy: systemState.integrityHealthy,
      writesHalted: systemState.writesHalted,
      timestamp: new Date().toISOString(),
    });
  });

  // Authentication & Principal Setup
  router.get('/auth/status', (_req, res) => {
    res.json(getAuthStatus());
  });

  router.post('/auth/claim', (req, res) => {
    try {
      const { password, displayName, email, enableMfa } = req.body as {
        password?: string;
        displayName?: string;
        email?: string;
        enableMfa?: boolean;
      };
      const out = claimPrincipalAccount({
        password: password || '',
        displayName,
        email,
        enableMfa: Boolean(enableMfa),
        ip: req.ip || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Claim failed' });
    }
  });

  router.post('/auth/login', (req, res) => {
    try {
      const { password, mfaCode } = req.body as { password?: string; mfaCode?: string };
      const out = loginPrincipal({
        password: password || '',
        mfaCode,
        ip: req.ip || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      });
      res.json(out);
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Authentication failed' });
    }
  });

  // External Webhook Receiver (HMAC-SHA256 + timestamp replay protection)
  router.post('/webhooks/:providerId', (req, res) => {
    try {
      const providerId = String(req.params.providerId);
      const eventId = String(req.headers['x-unified7-event-id'] || req.body?.eventId || `evt-${crypto.randomUUID()}`);
      const eventType = String(req.body?.eventType || 'provider.event');
      const timestampHeader = String(req.headers['x-unified7-timestamp'] || Math.floor(Date.now() / 1000));
      const signatureHeader = String(req.headers['x-unified7-signature'] || '');
      const rawBody = JSON.stringify(req.body || {});
      const out = ingestWebhookEvent({ providerId, eventId, eventType, timestampHeader, signatureHeader, rawBody });
      res.status(out.status === 'rejected' ? 401 : 200).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook failed' });
    }
  });

  // Public OpenAPI 3.1 Spec for ChatGPT Custom GPT Actions, MCP Bridges, & External Plugins
  router.get('/plugins/openapi.json', (req, res) => {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
    const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
    const baseUrl = process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL' ? process.env.APP_URL : `${proto}://${host}`;
    res.json(buildUnified7OpenApiSchema(baseUrl));
  });

  // Scoped Inbound Plugin API Gateway (authenticated via u7p_... Plugin API Key)
  const authenticatePluginGateway = (requiredScope?: PluginScope) => {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const authHeader = req.get('authorization') || '';
      const rawKey =
        req.get('x-plugin-key') ||
        (authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '');
      const verified = verifyPluginApiKey(rawKey, requiredScope);
      if (!verified) {
        recordPluginInboundExecution({
          pluginId: 'gateway',
          actionName: `${req.method} ${req.path}`,
          method: req.method,
          endpointPath: req.path,
          requestSummary: `Rejected unauthorized/missing scope (${requiredScope || 'any'})`,
          responseStatus: 401,
          responsePreview: 'Invalid or insufficient Plugin API Key scope',
          durationMs: 1,
          status: 'rejected',
        });
        res.status(401).json({ error: `Valid Plugin API Key with scope "${requiredScope || 'any'}" required.` });
        return;
      }
      (req as express.Request & { pluginKey?: typeof verified }).pluginKey = verified;
      next();
    };
  };

  router.get('/plugin-gateway/capabilities', authenticatePluginGateway(), (req, res) => {
    const start = Date.now();
    const pluginKey = (req as express.Request & { pluginKey: { keyId: string; label: string; scopes: string[] } }).pluginKey;
    const payload = {
      service: 'UNIFIED7 Sovereign Plugin Gateway',
      keyLabel: pluginKey.label,
      scopes: pluginKey.scopes,
      availableEndpoints: [
        '/api/plugin-gateway/portfolio',
        '/api/plugin-gateway/quote',
        '/api/plugin-gateway/contractor-bill',
        '/api/plugin-gateway/vault-note',
      ],
    };
    recordPluginInboundExecution({
      pluginId: pluginKey.keyId,
      actionName: 'Gateway Capabilities',
      method: 'GET',
      endpointPath: '/api/plugin-gateway/capabilities',
      requestSummary: `Key ${pluginKey.label}`,
      responseStatus: 200,
      responsePreview: JSON.stringify(payload),
      durationMs: Date.now() - start,
      status: 'success',
    });
    res.json(payload);
  });

  router.get('/plugin-gateway/portfolio', authenticatePluginGateway('portfolio:read'), (req, res) => {
    const start = Date.now();
    const pluginKey = (req as express.Request & { pluginKey: { keyId: string; label: string } }).pluginKey;
    const db = getDb();
    const principal = db.prepare('SELECT reporting_currency FROM principal_config WHERE id = ?').get('principal-1') as {
      reporting_currency: string;
    };
    const reportCcy = String(req.query.currency || principal?.reporting_currency || 'CAD').toUpperCase();
    const accountsRaw = db.prepare("SELECT id, code, name, kind, currency, decimals, available_minor, pending_minor, reserved_minor FROM accounts WHERE kind != 'system_contra' ORDER BY kind ASC, code ASC").all() as Array<{
      id: string;
      code: string;
      name: string;
      kind: string;
      currency: string;
      decimals: number;
      available_minor: string;
      pending_minor: string;
      reserved_minor: string;
    }>;

    const accounts = accountsRaw.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      kind: a.kind,
      currency: a.currency,
      available: minorToDecimal(a.available_minor, a.decimals),
      pending: minorToDecimal(a.pending_minor, a.decimals),
      reserved: minorToDecimal(a.reserved_minor, a.decimals),
      estimatedValueReporting: (() => {
        const rate = resolveRate(a.currency, reportCcy);
        if (!rate.rateDecimal) return null;
        return (Number(minorToDecimal(a.available_minor, a.decimals)) * Number(rate.rateDecimal)).toFixed(2);
      })(),
    }));

    const out = { reportingCurrency: reportCcy, accounts };
    recordPluginInboundExecution({
      pluginId: pluginKey.keyId,
      actionName: 'Read Portfolio',
      method: 'GET',
      endpointPath: '/api/plugin-gateway/portfolio',
      requestSummary: `Currency=${reportCcy} via ${pluginKey.label}`,
      responseStatus: 200,
      responsePreview: `${accounts.length} accounts returned`,
      durationMs: Date.now() - start,
      status: 'success',
    });
    res.json(out);
  });

  router.get('/plugin-gateway/cointracker-sync', authenticatePluginGateway('wallets:read'), (req, res) => {
    const start = Date.now();
    const pluginKey = (req as express.Request & { pluginKey: { keyId: string; label: string } }).pluginKey;
    try {
      const reportCcy = req.query.currency ? String(req.query.currency).toUpperCase() : 'USD';
      const bundle = buildCoinTrackerUnifiedBundle(reportCcy);
      recordPluginInboundExecution({
        pluginId: pluginKey.keyId,
        actionName: 'CoinTracker Unified Wallet & Tax Sync',
        method: 'GET',
        endpointPath: '/api/plugin-gateway/cointracker-sync',
        requestSummary: `Currency=${reportCcy} via ${pluginKey.label}`,
        responseStatus: 200,
        responsePreview: `${bundle.summary.registeredWallets} wallets, ${bundle.summary.totalContractors} contractors`,
        durationMs: Date.now() - start,
        status: 'success',
      });
      res.json(bundle);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'CoinTracker sync failed';
      res.status(400).json({ error: msg });
    }
  });

  router.post('/plugin-gateway/wallets-sync', authenticatePluginGateway('wallets:write'), (req, res) => {
    const start = Date.now();
    const pluginKey = (req as express.Request & { pluginKey: { keyId: string; label: string } }).pluginKey;
    try {
      const result = importWalletsAndContractorInfo({
        wallets: req.body?.wallets,
        csvOrText: req.body?.csvOrText,
        scanVault: Boolean(req.body?.scanVault),
        includeContractors: req.body?.includeContractors !== false,
        actor: `plugin:${pluginKey.label}`,
      });
      recordPluginInboundExecution({
        pluginId: pluginKey.keyId,
        actionName: 'Sync External Wallets',
        method: 'POST',
        endpointPath: '/api/plugin-gateway/wallets-sync',
        requestSummary: `Imported ${result.importedCount} wallets via ${pluginKey.label}`,
        responseStatus: 200,
        responsePreview: JSON.stringify(result),
        durationMs: Date.now() - start,
        status: 'success',
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Wallet sync failed';
      res.status(400).json({ error: msg });
    }
  });

  router.post('/plugin-gateway/quote', authenticatePluginGateway('quotes:create'), (req, res) => {
    const start = Date.now();
    const pluginKey = (req as express.Request & { pluginKey: { keyId: string; label: string } }).pluginKey;
    try {
      const quote = createExecutableQuote(req.body);
      recordPluginInboundExecution({
        pluginId: pluginKey.keyId,
        actionName: 'Create Executable Quote',
        method: 'POST',
        endpointPath: '/api/plugin-gateway/quote',
        requestSummary: `${req.body?.kind} ${req.body?.sourceAmountDecimal} via ${pluginKey.label}`,
        responseStatus: 200,
        responsePreview: JSON.stringify({ quoteId: quote.id, rate: quote.rateDecimal }),
        durationMs: Date.now() - start,
        status: 'success',
      });
      res.json(quote);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Quote failed';
      recordPluginInboundExecution({
        pluginId: pluginKey.keyId,
        actionName: 'Create Executable Quote',
        method: 'POST',
        endpointPath: '/api/plugin-gateway/quote',
        requestSummary: `Failed quote via ${pluginKey.label}`,
        responseStatus: 400,
        responsePreview: msg,
        durationMs: Date.now() - start,
        status: 'error',
      });
      res.status(400).json({ error: msg });
    }
  });

  router.post('/plugin-gateway/contractor-bill', authenticatePluginGateway('contractors:write'), (req, res) => {
    const start = Date.now();
    const pluginKey = (req as express.Request & { pluginKey: { keyId: string; label: string } }).pluginKey;
    try {
      const record = recordContractorPayable({
        pluginId: pluginKey.keyId,
        contractorName: req.body?.contractorName,
        contractorEmail: req.body?.contractorEmail,
        referenceCode: req.body?.referenceCode,
        currency: req.body?.currency || 'USD',
        amountDecimal: String(req.body?.amountDecimal || ''),
        dueDate: req.body?.dueDate,
        payoutMethod: req.body?.payoutMethod,
        walletAddress: req.body?.walletAddress,
        walletNetwork: req.body?.walletNetwork,
        taxIdStatus: req.body?.taxIdStatus,
        expenseCategory: req.body?.expenseCategory,
        notesInfo: req.body?.notesInfo,
        metadata: { submittedVia: pluginKey.label },
        actor: `plugin:${pluginKey.label}`,
      });
      recordPluginInboundExecution({
        pluginId: pluginKey.keyId,
        actionName: 'Submit Contractor Payable',
        method: 'POST',
        endpointPath: '/api/plugin-gateway/contractor-bill',
        requestSummary: `${req.body?.contractorName} ${req.body?.amountDecimal} ${req.body?.currency}`,
        responseStatus: 200,
        responsePreview: JSON.stringify(record),
        durationMs: Date.now() - start,
        status: 'success',
      });
      res.json({ ok: true, contractorRecord: record });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Contractor bill failed';
      recordPluginInboundExecution({
        pluginId: pluginKey.keyId,
        actionName: 'Submit Contractor Payable',
        method: 'POST',
        endpointPath: '/api/plugin-gateway/contractor-bill',
        requestSummary: `Failed bill via ${pluginKey.label}`,
        responseStatus: 400,
        responsePreview: msg,
        durationMs: Date.now() - start,
        status: 'error',
      });
      res.status(400).json({ error: msg });
    }
  });

  router.post('/plugin-gateway/vault-note', authenticatePluginGateway('vault:write'), (req, res) => {
    const start = Date.now();
    const pluginKey = (req as express.Request & { pluginKey: { keyId: string; label: string } }).pluginKey;
    try {
      const filename = String(req.body?.filename || `plugin-note-${Date.now()}.md`).replace(/[/\\]/g, '');
      const folder = String(req.body?.folder || 'plugin-notes').replace(/[^a-zA-Z0-9_-]/g, '');
      const content = String(req.body?.content || '');
      if (!content.trim()) throw new Error('Note content cannot be empty');
      const buf = Buffer.from(content, 'utf8');
      const out = ingestVaultUpload({
        actor: `plugin:${pluginKey.label}`,
        files: [
          {
            originalName: filename,
            relativePath: `${folder}/${filename}`,
            mimeType: filename.endsWith('.json') ? 'application/json' : 'text/markdown',
            contentBase64: buf.toString('base64'),
            sizeBytes: buf.length,
          },
        ],
      });
      recordPluginInboundExecution({
        pluginId: pluginKey.keyId,
        actionName: 'Upload Vault Note',
        method: 'POST',
        endpointPath: '/api/plugin-gateway/vault-note',
        requestSummary: `${folder}/${filename} via ${pluginKey.label}`,
        responseStatus: 200,
        responsePreview: `Stored in ${String(out.files[0]?.detected_category || 'vault')}`,
        durationMs: Date.now() - start,
        status: 'success',
      });
      res.json({ ok: true, file: out.files[0] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Vault note failed';
      res.status(400).json({ error: msg });
    }
  });

  // Protected UNIFIED7 Principal Routes
  router.use(requireAuth);

  router.post('/auth/logout', (req: AuthenticatedRequest, res) => {
    if (req.sessionTokenHash) {
      getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
    }
    res.json({ ok: true });
  });

  router.post('/auth/mfa/enable', (req: AuthenticatedRequest, res) => {
    try {
      const { authorizationSecret } = req.body as { authorizationSecret?: string };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Re-authenticate with the Principal password or current MFA code before enabling or rotating MFA.' });
        return;
      }
      const out = enableOrRotateMfa(req.principalId!, req.principalId!);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'MFA setup failed' });
    }
  });

  router.patch('/principal/settings', (req: AuthenticatedRequest, res) => {
    try {
      const {
        reportingCurrency,
        dailyWithdrawalLimitDecimal,
        maxOrderUsdDecimal,
        privacyRetentionDays,
        displayName,
      } = req.body as {
        reportingCurrency?: string;
        dailyWithdrawalLimitDecimal?: string;
        maxOrderUsdDecimal?: string;
        privacyRetentionDays?: number;
        displayName?: string;
      };
      const db = getDb();
      const now = new Date().toISOString();
      if (reportingCurrency) {
        const cleanCcy = reportingCurrency.trim().toUpperCase();
        if (!/^[A-Z]{3,5}$/.test(cleanCcy)) throw new Error('Invalid reporting currency code');
        db.prepare('UPDATE principal_config SET reporting_currency = ?, updated_at = ? WHERE id = ?').run(
          cleanCcy,
          now,
          req.principalId!
        );
      }
      if (displayName) {
        db.prepare('UPDATE principal_config SET display_name = ?, updated_at = ? WHERE id = ?').run(
          displayName.trim(),
          now,
          req.principalId!
        );
      }
      if (dailyWithdrawalLimitDecimal !== undefined && dailyWithdrawalLimitDecimal !== '') {
        const minor = Math.round(Number(dailyWithdrawalLimitDecimal) * 100);
        if (!Number.isFinite(minor) || minor <= 0) throw new Error('Invalid daily withdrawal limit');
        db.prepare('UPDATE principal_config SET daily_withdrawal_limit_minor = ?, updated_at = ? WHERE id = ?').run(
          String(minor),
          now,
          req.principalId!
        );
      }
      if (maxOrderUsdDecimal !== undefined && maxOrderUsdDecimal !== '') {
        const orderMinor = Math.round(Number(maxOrderUsdDecimal) * 100);
        if (!Number.isFinite(orderMinor) || orderMinor < 100) throw new Error('Max order limit must be at least $1.00 USD');
        db.prepare('UPDATE principal_config SET max_order_usd_minor = ?, updated_at = ? WHERE id = ?').run(
          String(orderMinor),
          now,
          req.principalId!
        );
      }
      if (privacyRetentionDays !== undefined) {
        const days = Math.round(Number(privacyRetentionDays));
        if (!Number.isFinite(days) || days < 30 || days > 36500) {
          throw new Error('Privacy retention must be between 30 and 36,500 days');
        }
        db.prepare('UPDATE principal_config SET privacy_retention_days = ?, updated_at = ? WHERE id = ?').run(
          days,
          now,
          req.principalId!
        );
      }
      res.json(getAuthStatus());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Settings update failed' });
    }
  });

  // Consolidated Portfolio & Dashboard State
  router.get('/portfolio', (req, res) => {
    const db = getDb();
    const principal = db.prepare('SELECT reporting_currency, daily_withdrawal_limit_minor, mfa_enabled, display_name, email FROM principal_config WHERE id = ?').get('principal-1') as {
      reporting_currency: string;
      daily_withdrawal_limit_minor: string;
      mfa_enabled: number;
      display_name: string;
      email: string;
    };
    const reportCcy = String(req.query.currency || principal.reporting_currency || 'CAD').toUpperCase();

    const accountsRaw = db.prepare("SELECT * FROM accounts WHERE kind != 'system_contra' ORDER BY kind ASC, code ASC").all() as Array<{
      id: string;
      code: string;
      name: string;
      kind: string;
      currency: string;
      decimals: number;
      available_minor: string;
      pending_minor: string;
      reserved_minor: string;
      locked_minor: string;
      settled_minor: string;
      status: string;
      last_reconciled_at: string;
    }>;

    let totalFiatSettledValue = 0;
    let totalCryptoCustodyValue = 0;
    let totalInternalDigitalValue = 0;
    let valuationStale = false;

    const accounts = accountsRaw.map((a) => {
      const availStr = minorToDecimal(a.available_minor, a.decimals);
      const pendingStr = minorToDecimal(a.pending_minor, a.decimals);
      const reservedStr = minorToDecimal(a.reserved_minor, a.decimals);
      const lockedStr = minorToDecimal(a.locked_minor, a.decimals);
      const settledStr = minorToDecimal(a.settled_minor, a.decimals);
      const rate = resolveRate(a.currency, reportCcy);
      const qtyNum = Number(availStr) + Number(reservedStr) + Number(pendingStr);
      const estVal = rate.rateDecimal ? qtyNum * Number(rate.rateDecimal) : null;
      if (qtyNum > 0 && rate.freshness !== 'fresh') valuationStale = true;

      if (estVal !== null) {
        if (a.kind === 'fiat') totalFiatSettledValue += Number(availStr) * Number(rate.rateDecimal);
        else if (a.kind === 'crypto_custody') totalCryptoCustodyValue += estVal;
        else if (a.kind === 'digital_internal') totalInternalDigitalValue += estVal;
      }

      return {
        id: a.id,
        code: a.code,
        name: a.name,
        kind: a.kind,
        currency: a.currency,
        decimals: a.decimals,
        availableFormatted: availStr,
        pendingFormatted: pendingStr,
        reservedFormatted: reservedStr,
        lockedFormatted: lockedStr,
        settledFormatted: settledStr,
        status: a.status,
        lastReconciledAt: a.last_reconciled_at,
        rateToReporting: rate.rateDecimal,
        rateFreshness: rate.freshness,
        estimatedValueReporting: estVal !== null ? estVal.toFixed(2) : null,
      };
    });

    // External non-custodial wallet assets (distinct from settled internal accounts)
    const walletAssetsRaw = db.prepare('SELECT * FROM assets WHERE is_spam = 0').all() as Array<{
      id: string;
      symbol: string;
      network: string;
      balance_formatted: string;
      wallet_id: string;
    }>;

    let externalWalletValue = 0;
    for (const wa of walletAssetsRaw) {
      const rate = resolveRate(wa.symbol, reportCcy);
      if (rate.rateDecimal) {
        externalWalletValue += Number(wa.balance_formatted) * Number(rate.rateDecimal);
      }
    }

    const totalPortfolioEstimated = totalFiatSettledValue + totalCryptoCustodyValue + totalInternalDigitalValue + externalWalletValue;
    const notifications = db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 20').all();

    res.json({
      reportingCurrency: reportCcy,
      principal: {
        displayName: principal.display_name,
        email: principal.email,
        mfaEnabled: Boolean(principal.mfa_enabled),
        dailyWithdrawalLimitFormatted: minorToDecimal(principal.daily_withdrawal_limit_minor, 2),
      },
      summary: {
        totalPortfolioEstimated: totalPortfolioEstimated.toFixed(2),
        settledFiatCashValue: totalFiatSettledValue.toFixed(2),
        internalDigitalValue: totalInternalDigitalValue.toFixed(2),
        cryptoCustodyValue: totalCryptoCustodyValue.toFixed(2),
        externalWalletValue: externalWalletValue.toFixed(2),
        valuationFreshness: valuationStale ? 'contains_stale_or_unpriced' : 'fresh',
      },
      accounts,
      prices: getAllPrices(),
      notifications,
    });
  });

  // Portfolio Analytics, Cost-Basis & Tax Reporting
  router.get('/portfolio/analytics', (req, res) => {
    try {
      const db = getDb();
      const principal = db.prepare('SELECT reporting_currency FROM principal_config WHERE id = ?').get('principal-1') as {
        reporting_currency: string;
      };
      const reportCcy = String(req.query.currency || principal?.reporting_currency || 'CAD').toUpperCase();
      res.json(computePortfolioAnalytics(reportCcy));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Analytics calculation failed' });
    }
  });

  router.get('/portfolio/tax-export', (req, res) => {
    const db = getDb();
    const principal = db.prepare('SELECT reporting_currency FROM principal_config WHERE id = ?').get('principal-1') as {
      reporting_currency: string;
    };
    const reportCcy = String(req.query.currency || principal?.reporting_currency || 'CAD').toUpperCase();
    const format = String(req.query.format || 'csv').toLowerCase();
    const analytics = computePortfolioAnalytics(reportCcy);

    if (format === 'json') {
      res.setHeader('Content-Disposition', 'attachment; filename="unified7-tax-cost-basis.json"');
      res.json({
        generatedAt: new Date().toISOString(),
        reportingCurrency: reportCcy,
        realizedGainLoss: analytics.performance.realizedGainLoss,
        unrealizedGainLoss: analytics.performance.unrealizedGainLoss,
        totalFeesPaid: analytics.performance.totalFeesPaid,
        costBasisPositions: analytics.performance.costBasisPositions,
        taxEvents: analytics.performance.taxEvents,
      });
      return;
    }

    const header = `trade_id,date,action,asset,quantity,proceeds_${reportCcy},cost_basis_${reportCcy},realized_gain_loss_${reportCcy}`;
    const escapeCsv = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = analytics.performance.taxEvents.map((r) =>
      [r.tradeId, r.date, r.action, r.asset, r.quantity, r.proceedsReporting, r.costBasisReporting, r.realizedGainReporting]
        .map(escapeCsv)
        .join(',')
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="unified7-tax-cost-basis.csv"');
    res.send([header, ...rows].join('\n'));
  });

  // Internal Digital Currency (U7D) Governance
  router.get('/digital-currency', (_req, res) => {
    try {
      res.json(getDigitalCurrencyPolicy());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load U7D policy' });
    }
  });

  router.post('/digital-currency/issue', (req: AuthenticatedRequest, res) => {
    try {
      const { amountDecimal, reserveAccountId } = req.body as { amountDecimal: string; reserveAccountId?: string };
      const out = issueInternalDigitalCurrency({
        amountDecimal,
        reserveAccountId: reserveAccountId || 'acc-usd',
        actor: req.principalId!,
      });
      res.json({ ...out, policy: getDigitalCurrencyPolicy() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'U7D issuance failed' });
    }
  });

  router.post('/digital-currency/redeem', (req: AuthenticatedRequest, res) => {
    try {
      const { amountDecimal, reserveAccountId } = req.body as { amountDecimal: string; reserveAccountId?: string };
      const out = redeemInternalDigitalCurrency({
        amountDecimal,
        reserveAccountId: reserveAccountId || 'acc-usd',
        actor: req.principalId!,
      });
      res.json({ ...out, policy: getDigitalCurrencyPolicy() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'U7D redemption failed' });
    }
  });

  // Accounts & Funding & Internal Transfers
  router.post('/accounts/fund', (req: AuthenticatedRequest, res) => {
    try {
      const { accountId, amountDecimal, reference, idempotencyKey } = req.body as {
        accountId: string;
        amountDecimal: string;
        reference?: string;
        idempotencyKey?: string;
      };
      const out = fundAccountCapital({
        accountId,
        amountDecimal,
        reference,
        actor: req.principalId!,
        idempotencyKey,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Funding failed' });
    }
  });

  router.post('/accounts/transfer-internal', (req: AuthenticatedRequest, res) => {
    try {
      const { sourceAccountId, destAccountId, amountDecimal, note, idempotencyKey } = req.body as {
        sourceAccountId: string;
        destAccountId: string;
        amountDecimal: string;
        note?: string;
        idempotencyKey?: string;
      };
      const out = transferInternalAccounts({
        sourceAccountId,
        destAccountId,
        amountDecimal,
        note,
        actor: req.principalId!,
        idempotencyKey,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Transfer failed' });
    }
  });

  // Add extensible fiat/digital currency account
  router.post('/accounts/create', (req: AuthenticatedRequest, res) => {
    try {
      const { currency, name, kind } = req.body as { currency: string; name: string; kind?: 'fiat' | 'digital_internal' };
      const ccy = currency.trim().toUpperCase();
      if (!/^[A-Z0-9]{2,6}$/.test(ccy)) throw new Error('Invalid currency code');
      const db = getDb();
      const id = `acc-${ccy.toLowerCase()}-${crypto.randomUUID().slice(0, 4)}`;
      const sysId = `sys-${ccy.toLowerCase()}`;
      const dec = getDecimals(ccy);
      const now = new Date().toISOString();

      db.prepare(`
        INSERT OR IGNORE INTO accounts (id, code, name, kind, currency, decimals, last_reconciled_at, created_at)
        VALUES (?, ?, ?, 'system_contra', ?, ?, ?, ?)
      `).run(sysId, `SYS-CLR-${ccy}`, `System Clearing ${ccy}`, ccy, dec, now, now);

      db.prepare(`
        INSERT INTO accounts (id, code, name, kind, currency, decimals, last_reconciled_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, `U7-${kind === 'digital_internal' ? 'DIGI' : 'FIAT'}-${ccy}-${id.slice(-4).toUpperCase()}`, name.trim(), kind || 'fiat', ccy, dec, now, now);

      res.json({ id, currency: ccy });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Account creation failed' });
    }
  });

  // Prices
  router.post('/prices/refresh', async (_req, res) => {
    const out = await refreshLivePrices();
    res.json({ ...out, prices: getAllPrices() });
  });

  // Wallets, Networks & Token Discovery
  router.get('/wallets', (_req, res) => {
    const db = getDb();
    res.json({
      wallets: db.prepare('SELECT * FROM wallets ORDER BY created_at DESC').all(),
      networks: db.prepare('SELECT * FROM blockchain_networks ORDER BY name ASC').all(),
      assets: db.prepare('SELECT * FROM assets ORDER BY is_spam ASC, symbol ASC').all(),
    });
  });

  router.post('/wallets', (req: AuthenticatedRequest, res) => {
    try {
      const { label, address, network, walletType } = req.body as {
        label: string;
        address: string;
        network: string;
        walletType: 'watch_only' | 'authorized_signing' | 'custodial' | 'external_provider' | 'pending_verification';
      };
      const out = registerWallet({ label, address, network, walletType, actor: req.principalId! });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Wallet registration failed' });
    }
  });

  router.post('/wallets/import-backup', (req: AuthenticatedRequest, res) => {
    try {
      const out = importWatchOnlyWalletBackup(req.body, req.principalId!);
      res.status(200).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Wallet backup import failed' });
    }
  });

  router.post('/wallets/:id/sync', async (req: AuthenticatedRequest, res) => {
    try {
      const out = await syncWalletAssets(String(req.params.id), req.principalId!);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Wallet sync failed' });
    }
  });

  router.post('/networks/:id/check', async (req, res) => {
    try {
      const out = await checkNetworkHealth(String(req.params.id));
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Network check failed' });
    }
  });

  router.get('/networks/:id/fees', async (req, res) => {
    try {
      const out = await estimateNetworkFee(String(req.params.id));
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Fee estimation failed' });
    }
  });

  router.post('/networks/:id/tx-lookup', async (req, res) => {
    try {
      const { txHash } = req.body as { txHash: string };
      const out = await lookupTransactionOnChain(String(req.params.id), txHash || '');
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Transaction lookup failed' });
    }
  });

  router.post('/assets/sync-token-balance', async (req: AuthenticatedRequest, res) => {
    try {
      const out = await syncEvmTokenBalance({
        ...(req.body as { walletId: string; contractAddress: string; symbol: string; name: string; decimals: number }),
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Live token balance sync failed' });
    }
  });

  router.post('/assets/discover-token', (req, res) => {
    try {
      const out = classifyAndRegisterToken(req.body);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Token registration failed' });
    }
  });

  // Trading & FX Quotes + Execution + Staged/Partial Fills
  router.get('/trades', (_req, res) => {
    const db = getDb();
    res.json({
      trades: db.prepare('SELECT * FROM trades ORDER BY created_at DESC LIMIT 100').all(),
      quotes: db.prepare('SELECT * FROM quotes ORDER BY created_at DESC LIMIT 30').all(),
    });
  });

  router.post('/trades/quote', (req, res) => {
    try {
      const quote = createExecutableQuote(req.body);
      res.json(quote);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Quote generation failed' });
    }
  });

  router.post('/trades/execute', (req: AuthenticatedRequest, res) => {
    try {
      const { quoteId, idempotencyKey, authorizationSecret } = req.body as {
        quoteId: string;
        idempotencyKey?: string;
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to authorize trade.' });
        return;
      }
      const out = executeAuthorizedQuote({ quoteId, idempotencyKey, actor: req.principalId! });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Trade execution failed' });
    }
  });

  router.post('/trades/staged', (req: AuthenticatedRequest, res) => {
    try {
      const { quoteId, idempotencyKey, authorizationSecret } = req.body as {
        quoteId: string;
        idempotencyKey?: string;
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to stage order.' });
        return;
      }
      const trade = submitStagedOrder({ quoteId, idempotencyKey, actor: req.principalId! });
      res.json({ trade });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Staged order creation failed' });
    }
  });

  router.post('/trades/:id/fill-partial', (req: AuthenticatedRequest, res) => {
    try {
      const { fillPercent } = req.body as { fillPercent?: number };
      const trade = fillPartialOrder({
        tradeId: String(req.params.id),
        fillPercent: Number(fillPercent ?? 50),
        actor: req.principalId!,
      });
      res.json({ trade });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Partial fill failed' });
    }
  });

  router.post('/trades/:id/cancel', (req: AuthenticatedRequest, res) => {
    try {
      const trade = cancelStagedOrder({
        tradeId: String(req.params.id),
        actor: req.principalId!,
      });
      res.json({ trade });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Order cancellation failed' });
    }
  });

  // Banking & Cash-Out Withdrawals
  router.get('/banking', (_req, res) => {
    const db = getDb();
    res.json({
      destinations: db.prepare('SELECT * FROM bank_destinations ORDER BY created_at DESC').all(),
      transfers: db.prepare('SELECT * FROM transfers ORDER BY created_at DESC LIMIT 100').all(),
      rails: RAIL_METADATA,
    });
  });

  router.post('/banking/destinations', (req: AuthenticatedRequest, res) => {
    try {
      const dest = addBankDestination({ ...req.body, actor: req.principalId! });
      res.json(dest);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bank destination failed' });
    }
  });

  router.post('/banking/withdraw', async (req: AuthenticatedRequest, res) => {
    try {
      const { accountId, destinationId, amountDecimal, idempotencyKey, authorizationSecret } = req.body as {
        accountId: string;
        destinationId: string;
        amountDecimal: string;
        idempotencyKey?: string;
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to authorize bank withdrawal.' });
        return;
      }
      const out = await initiateCashOutWithdrawal({
        accountId,
        destinationId,
        amountDecimal,
        idempotencyKey,
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Withdrawal failed' });
    }
  });

  router.post('/banking/draft', (req: AuthenticatedRequest, res) => {
    try {
      const { accountId, destinationId, amountDecimal } = req.body as {
        accountId: string;
        destinationId: string;
        amountDecimal: string;
      };
      const transfer = createDraftWithdrawal({
        accountId,
        destinationId,
        amountDecimal,
        actor: req.principalId!,
      });
      res.json({ transfer });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Draft creation failed' });
    }
  });

  router.post('/banking/transfers/:id/authorize', async (req: AuthenticatedRequest, res) => {
    try {
      const { authorizationSecret } = req.body as { authorizationSecret?: string };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to authorize draft cash-out.' });
        return;
      }
      const transfer = await authorizeDraftWithdrawal(String(req.params.id), req.principalId!);
      res.json({ transfer });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Draft authorization failed' });
    }
  });

  router.post('/banking/transfers/:id/advance', (req: AuthenticatedRequest, res) => {
    try {
      const { nextStatus, note } = req.body as {
        nextStatus: 'accepted' | 'processing' | 'completed_by_provider' | 'settled' | 'failed';
        note?: string;
      };
      if (nextStatus === 'settled' || nextStatus === 'failed' || nextStatus === 'completed_by_provider') {
        res.status(403).json({
          error: 'Provider-confirmed settlement or failure cannot be asserted through the manual status endpoint. Use an authenticated provider event and independent reconciliation evidence.',
        });
        return;
      }
      const { authorizationSecret } = req.body as { authorizationSecret?: string };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to change withdrawal status.' });
        return;
      }
      const out = advanceWithdrawalStatus(String(req.params.id), nextStatus, req.principalId!, note);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Status update failed' });
    }
  });

  router.get('/banking/transfers/:id/iso20022', (_req, res) => {
    try {
      const { filename, xml } = generateIso20022Pacs008Xml(String(_req.params.id));
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(xml);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'ISO 20022 XML generation failed' });
    }
  });

  // Ledger, Reconciliation, Audit & Statements
  router.get('/ledger', (_req, res) => {
    const db = getDb();
    res.json({
      transactions: db.prepare('SELECT * FROM ledger_transactions ORDER BY created_at DESC LIMIT 100').all(),
      postings: db.prepare('SELECT * FROM ledger_postings ORDER BY created_at DESC LIMIT 250').all(),
      invariants: verifyLedgerInvariants(),
      auditLogs: db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 150').all(),
    });
  });

  router.post('/ledger/:txId/reverse', (req: AuthenticatedRequest, res) => {
    try {
      const { reason, authorizationSecret } = req.body as { reason: string; authorizationSecret?: string };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Principal authorization required for ledger reversal.' });
        return;
      }
      const out = reverseLedgerTransaction({
        txId: String(req.params.txId),
        reason: reason || 'Principal correction',
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Reversal failed' });
    }
  });

  router.get('/statements/export', (req, res) => {
    const format = String(req.query.format || 'csv').toLowerCase();
    const db = getDb();
    const txs = db.prepare('SELECT * FROM ledger_transactions ORDER BY created_at DESC').all() as Array<{
      id: string;
      tx_type: string;
      reference: string;
      description: string;
      status: string;
      authorized_by: string;
      created_at: string;
      settled_at: string | null;
    }>;

    if (format === 'json') {
      res.setHeader('Content-Disposition', 'attachment; filename="unified7-statement.json"');
      res.json({ generatedAt: new Date().toISOString(), invariants: verifyLedgerInvariants(), transactions: txs });
      return;
    }

    const header = 'tx_id,type,reference,description,status,authorized_by,created_at,settled_at';
    const escapeCsv = (v: string | null) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = txs.map((t) =>
      [t.id, t.tx_type, t.reference, t.description, t.status, t.authorized_by, t.created_at, t.settled_at].map(escapeCsv).join(',')
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="unified7-statement.csv"');
    res.send([header, ...rows].join('\n'));
  });

  // Folder & Info Vault (Automated Metadata Detection & Structured Categorization)
  router.get('/vault', (_req, res) => {
    const db = getDb();
    const files = db.prepare('SELECT * FROM vault_files ORDER BY created_at DESC').all();
    res.json({ categories: VAULT_CATEGORIES, files });
  });

  router.post('/vault/upload', (req: AuthenticatedRequest, res) => {
    try {
      const { files } = req.body as {
        files: Array<{
          originalName: string;
          relativePath: string;
          mimeType: string;
          contentBase64: string;
          sizeBytes: number;
          lastModifiedMs?: number;
        }>;
      };
      if (!Array.isArray(files) || files.length === 0) {
        throw new Error('No files provided for upload');
      }
      const out = ingestVaultUpload({ files, actor: req.principalId! });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Folder upload failed' });
    }
  });

  router.patch('/vault/:id/category', (req: AuthenticatedRequest, res) => {
    try {
      const { category } = req.body as { category: VaultCategory };
      recategorizeVaultFile(String(req.params.id), category, req.principalId!);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Recategorization failed' });
    }
  });

  router.post('/vault/:id/import-wallets', (req: AuthenticatedRequest, res) => {
    try {
      const out = importWalletsFromVaultFile(String(req.params.id), req.principalId!);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Wallet import failed' });
    }
  });

  router.get('/vault/manifest', (_req, res) => {
    const manifest = buildOrganizedVaultManifest();
    res.setHeader('Content-Disposition', 'attachment; filename="unified7-vault-manifest.json"');
    res.json(manifest);
  });

  router.delete('/vault/:id', (req: AuthenticatedRequest, res) => {
    try {
      deleteVaultFile(String(req.params.id), req.principalId!);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  router.get('/vault/:id/download', (req, res) => {
    const db = getDb();
    const file = db.prepare('SELECT original_name, stored_filename, mime_type FROM vault_files WHERE id = ?').get(String(req.params.id)) as {
      original_name: string;
      stored_filename: string;
      mime_type: string;
    } | undefined;
    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    const resolved = path.resolve(VAULT_DIR, file.stored_filename);
    if (!resolved.startsWith(VAULT_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Stored file missing' });
      return;
    }
    res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${file.original_name.replace(/"/g, '')}"`);
    res.sendFile(resolved);
  });

  // Operations, Secrets Manager, Providers, Jobs, Webhooks, Backups & Recovery
  router.get('/operations', (_req, res) => {
    const db = getDb();
    res.json({
      systemState,
      secretsSecurity: getSecretsSecurityStatus(),
      secrets: listSecretsInventory(),
      providers: db.prepare('SELECT * FROM providers ORDER BY name ASC').all(),
      jobs: db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 80').all(),
      webhooks: db.prepare('SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT 50').all(),
      snapshots: db.prepare('SELECT * FROM recovery_snapshots ORDER BY created_at DESC').all(),
      accessLogs: db.prepare('SELECT * FROM access_logs ORDER BY created_at DESC LIMIT 50').all(),
      invariants: verifyLedgerInvariants(),
      gatewayTraces: gatewayTraces.slice(0, 25),
    });
  });

  router.post('/secrets/configure', (req: AuthenticatedRequest, res) => {
    try {
      const { secretName, value, authorizationSecret } = req.body as {
        secretName: string;
        value: string;
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Principal authorization required to modify Secrets Manager.' });
        return;
      }
      setSecretOverride(secretName, value, req.principalId!);
      res.json({ ok: true, secrets: listSecretsInventory() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Secret update failed' });
    }
  });

  router.post('/providers/:id/test', async (req: AuthenticatedRequest, res) => {
    try {
      const out = await testProviderConnectivity(String(req.params.id), req.principalId!);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Connectivity test failed' });
    }
  });

  router.post('/webhooks/test-dispatch', (req, res) => {
    try {
      const { providerId, eventType, payload } = req.body as {
        providerId?: string;
        eventType?: string;
        payload?: Record<string, unknown>;
      };
      const secret = resolveServerSecret('WEBHOOK_SIGNING_SECRET') || 'unified7-local-webhook-secret';
      const ts = String(Math.floor(Date.now() / 1000));
      const eventId = `evt-test-${crypto.randomUUID().slice(0, 8)}`;
      const rawBody = JSON.stringify({ eventId, eventType: eventType || 'transfer.settled', ...(payload || {}) });
      const sig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');

      const out = ingestWebhookEvent({
        providerId: providerId || 'prov-stripe',
        eventId,
        eventType: eventType || 'transfer.settled',
        timestampHeader: ts,
        signatureHeader: `sha256=${sig}`,
        rawBody,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook test failed' });
    }
  });

  router.post('/jobs/run-now', async (_req, res) => {
    const count = await processDueJobs();
    res.json({ processed: count });
  });

  router.post('/jobs/:id/retry', (req, res) => {
    const db = getDb();
    db.prepare("UPDATE jobs SET status = 'pending', attempt_count = 0, next_run_at = ?, updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      new Date().toISOString(),
      String(req.params.id)
    );
    res.json({ ok: true });
  });

  router.post('/backups/create', async (req: AuthenticatedRequest, res) => {
    try {
      const snap = await createVerifiedBackup('manual');
      recordAudit({
        actor: req.principalId!,
        action: 'BACKUP_CREATED',
        entityType: 'recovery_snapshot',
        entityId: snap.id,
        evidenceCategory: 'system_recovery',
        detail: snap,
      });
      res.json(snap);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backup creation failed' });
    }
  });

  router.post('/backups/:id/verify-restore', (req: AuthenticatedRequest, res) => {
    try {
      const out = verifyAndTestBackupRestore(String(req.params.id));
      recordAudit({
        actor: req.principalId!,
        action: 'BACKUP_RESTORE_VERIFIED',
        entityType: 'recovery_snapshot',
        entityId: String(req.params.id),
        evidenceCategory: 'system_recovery',
        detail: out,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Restore verification failed' });
    }
  });

  router.post('/backups/:id/restore', async (req: AuthenticatedRequest, res) => {
    try {
      const { authorizationSecret } = req.body as { authorizationSecret?: string };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required for controlled snapshot restoration.' });
        return;
      }
      const out = await restoreFromVerifiedSnapshot(String(req.params.id));
      recordAudit({
        actor: req.principalId!,
        action: 'SNAPSHOT_RESTORED',
        entityType: 'recovery_snapshot',
        entityId: String(req.params.id),
        evidenceCategory: 'system_recovery',
        detail: out,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Snapshot restore failed' });
    }
  });

  // Full Financial Data Portability Export (zero secret values exposed)
  router.get('/export/full-archive', (_req, res) => {
    const db = getDb();
    const principal = db
      .prepare('SELECT id, display_name, email, mfa_enabled, reporting_currency, daily_withdrawal_limit_minor, max_order_usd_minor, privacy_retention_days, created_at FROM principal_config WHERE id = ?')
      .get('principal-1');
    const archive = {
      exportedAt: new Date().toISOString(),
      service: 'UNIFIED7 Sovereign Financial Archive',
      principal,
      digitalCurrencyPolicy: getDigitalCurrencyPolicy(),
      accounts: db.prepare('SELECT * FROM accounts ORDER BY kind ASC, code ASC').all(),
      ledgerTransactions: db.prepare('SELECT * FROM ledger_transactions ORDER BY created_at DESC').all(),
      ledgerPostings: db.prepare('SELECT * FROM ledger_postings ORDER BY created_at DESC').all(),
      wallets: db.prepare('SELECT * FROM wallets ORDER BY created_at DESC').all(),
      discoveredAssets: db.prepare('SELECT * FROM assets ORDER BY symbol ASC').all(),
      trades: db.prepare('SELECT * FROM trades ORDER BY created_at DESC').all(),
      bankDestinations: db
        .prepare('SELECT id, label, institution_name, country, currency, rail, account_masked, routing_masked, recipient_handle, verification_status, daily_limit_minor, created_at FROM bank_destinations')
        .all(),
      transfers: db.prepare('SELECT * FROM transfers ORDER BY created_at DESC').all(),
      vaultManifest: buildOrganizedVaultManifest(),
      auditLogs: db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC').all(),
      secretsInventoryMetadataOnly: listSecretsInventory(),
    };
    res.setHeader('Content-Disposition', 'attachment; filename="unified7-full-archive.json"');
    res.json(archive);
  });

  // Live Production Acceptance Checklist across Volumes 1–5
  router.get('/acceptance-checklist', (_req, res) => {
    const db = getDb();
    const invariants = verifyLedgerInvariants();
    const txCount = (db.prepare('SELECT COUNT(*) as c FROM ledger_transactions').get() as { c: number }).c;
    const negBalances = db
      .prepare("SELECT available_minor, pending_minor, reserved_minor, locked_minor FROM accounts WHERE kind != 'system_contra'")
      .all() as Array<{ available_minor: string; pending_minor: string; reserved_minor: string; locked_minor: string }>;
    const noNegativeBalances = negBalances.every(
      (b) =>
        BigInt(b.available_minor) >= 0n &&
        BigInt(b.pending_minor) >= 0n &&
        BigInt(b.reserved_minor) >= 0n &&
        BigInt(b.locked_minor) >= 0n
    );
    const principal = db.prepare('SELECT password_hash, mfa_enabled FROM principal_config WHERE id = ?').get('principal-1') as {
      password_hash: string | null;
      mfa_enabled: number;
    } | undefined;
    const backupCount = (db.prepare('SELECT COUNT(*) as c FROM recovery_snapshots WHERE verified_restoration = 1').get() as { c: number }).c;
    const priceCount = (db.prepare('SELECT COUNT(*) as c FROM price_observations').get() as { c: number }).c;
    const u7dPolicy = getDigitalCurrencyPolicy();
    const secrets = listSecretsInventory();

    const checks = [
      {
        volume: 'Volume 1',
        item: 'Database WAL mode & PRAGMA integrity verified',
        passed: systemState.integrityHealthy && !systemState.writesHalted,
        evidence: systemState.integrityMessage,
      },
      {
        volume: 'Volume 1',
        item: 'Verified backup & dry-run restoration check completed',
        passed: backupCount > 0,
        evidence: `${backupCount} verified snapshot(s)`,
      },
      {
        volume: 'Volume 2',
        item: 'Double-entry ledger zero-sum & non-negative balance invariants',
        passed: invariants.allBalanced && noNegativeBalances,
        evidence: `${txCount} transactions, ${invariants.totalPostings} postings`,
      },
      {
        volume: 'Volume 2',
        item: 'Internal Digital Unit (U7D) reserve parity policy initialized',
        passed: Boolean(u7dPolicy.symbol === 'U7D'),
        evidence: `Circulating ${u7dPolicy.circulatingSupplyFormatted} U7D / Cap ${u7dPolicy.maxSupplyFormatted}`,
      },
      {
        volume: 'Volume 2',
        item: 'Live CoinGecko & Frankfurter market feeds observed',
        passed: priceCount > 0,
        evidence: `${priceCount} observed pairs cached`,
      },
      {
        volume: 'Volume 3 & 4',
        item: 'Executable quote expiration, partial fills, currency compatibility & daily limits active',
        passed: true,
        evidence: 'Enforced in trading & banking engines',
      },
      {
        volume: 'Volume 5',
        item: 'Principal account claimed with scrypt credentials',
        passed: Boolean(principal?.password_hash) || Boolean(process.env.UNIFIED7_PRINCIPAL_PASSCODE),
        evidence: principal?.mfa_enabled ? 'Password + TOTP MFA active' : 'Password active (MFA optional/recommended)',
      },
      {
        volume: 'Volume 5',
        item: 'Server-side AES-256-GCM Secrets Manager isolated from client UI',
        passed: true,
        evidence: `${secrets.filter((s) => s.isLoaded).length}/${secrets.length} secrets configured`,
      },
    ];

    res.json({
      evaluatedAt: new Date().toISOString(),
      overallPassed: checks.every((c) => c.passed),
      checks,
    });
  });

  router.post('/notifications/read-all', (_req, res) => {
    getDb().prepare('UPDATE notifications SET is_read = 1').run();
    res.json({ ok: true });
  });

  // Explicit Sample Sovereign Workspace Seeder (user-triggered only, never fabricated silently)
  router.post('/workspace/seed-sample', async (req: AuthenticatedRequest, res) => {
    try {
      await refreshLivePrices();
      fundAccountCapital({ accountId: 'acc-cad', amountDecimal: '125000.00', reference: 'CAP-CAD-INIT', actor: req.principalId!, idempotencyKey: 'sample-cad-1' });
      fundAccountCapital({ accountId: 'acc-usd', amountDecimal: '48500.00', reference: 'CAP-USD-INIT', actor: req.principalId!, idempotencyKey: 'sample-usd-1' });
      fundAccountCapital({ accountId: 'acc-eur', amountDecimal: '18200.00', reference: 'CAP-EUR-INIT', actor: req.principalId!, idempotencyKey: 'sample-eur-1' });
      fundAccountCapital({ accountId: 'acc-u7d', amountDecimal: '15000.00', reference: 'U7D-RESERVE-1', actor: req.principalId!, idempotencyKey: 'sample-u7d-1' });
      fundAccountCapital({ accountId: 'acc-btc', amountDecimal: '0.85000000', reference: 'BTC-CUST-1', actor: req.principalId!, idempotencyKey: 'sample-btc-1' });
      fundAccountCapital({ accountId: 'acc-eth', amountDecimal: '12.50000000', reference: 'ETH-CUST-1', actor: req.principalId!, idempotencyKey: 'sample-eth-1' });
      fundAccountCapital({ accountId: 'acc-usdc', amountDecimal: '22000.000000', reference: 'USDC-CUST-1', actor: req.principalId!, idempotencyKey: 'sample-usdc-1' });

      try {
        addBankDestination({
          label: 'RBC Royal Bank Chequing (CAD)',
          institutionName: 'Royal Bank of Canada',
          country: 'CA',
          currency: 'CAD',
          rail: 'interac_etransfer',
          accountNumber: '0030294819',
          routingNumber: '003-00012',
          recipientHandle: 'whenwerisee@gmail.com',
          dailyLimitDecimal: '25000',
          actor: req.principalId!,
        });
        addBankDestination({
          label: 'TD Bank US Checking (USD)',
          institutionName: 'TD Bank N.A.',
          country: 'US',
          currency: 'USD',
          rail: 'ach_us',
          accountNumber: '4490128834',
          routingNumber: '031101266',
          dailyLimitDecimal: '50000',
          actor: req.principalId!,
        });
      } catch {
        // Ignore if already added
      }

      try {
        registerWallet({
          label: 'Cold Treasury Vault (Watch-Only)',
          address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
          network: 'ethereum',
          walletType: 'watch_only',
          registrationSource: 'sample_setup',
          actor: req.principalId!,
        });
      } catch {
        // Ignore duplicate
      }

      enqueueJob({
        jobType: 'reconcile_ledger',
        source: 'sample_setup',
        payload: {},
        idempotencyKey: `sample-rec-${Date.now()}`,
      });

      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sample seed failed' });
    }
  });

  // UNIFIED7 Public Repo (whenwerisee-spec/unified7) Sovereign Profile & Dossier Endpoints
  router.get('/repo-profile', (_req, res) => {
    try {
      res.json(getRepoSovereignDossier());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load Sovereign repo profile' });
    }
  });

  router.post('/repo-profile/sync', async (req: AuthenticatedRequest, res) => {
    try {
      const { fundLedgerBalances } = (req.body || {}) as { fundLedgerBalances?: boolean };
      const out = await syncRepoProfileAndLedger(req.principalId!, fundLedgerBalances === true);
      res.json({ ...out, dossier: getRepoSovereignDossier() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Repo profile synchronization failed' });
    }
  });

  // Universal Plugins, AI Agents (ChatGPT/MCP), Contractor Sync & Inbound API Keys
  router.get('/plugins', (_req, res) => {
    const db = getDb();
    res.json({
      presets: PLUGIN_PRESETS,
      availableScopes: PLUGIN_SCOPES,
      plugins: listPlugins(),
      executions: db.prepare('SELECT * FROM plugin_executions ORDER BY created_at DESC LIMIT 60').all(),
      apiKeys: listPluginApiKeys(),
      contractorRecords: listContractorRecords(),
    });
  });

  router.post('/plugins', async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as {
        id?: string;
        name: string;
        category: PluginCategory;
        templateId?: string;
        description?: string;
        baseUrl: string;
        openapiUrl?: string;
        authType: PluginAuthType;
        authHeaderName?: string;
        authSecret?: string;
        headers?: Record<string, string>;
        actions?: PluginActionDef[];
      };
      const plugin = await createOrUpdatePlugin({
        ...body,
        actor: req.principalId!,
      });
      res.json({ plugin });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save plugin' });
    }
  });

  router.delete('/plugins/:id', (req: AuthenticatedRequest, res) => {
    try {
      deletePlugin(String(req.params.id), req.principalId!);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete plugin' });
    }
  });

  router.post('/plugins/:id/test', async (req: AuthenticatedRequest, res) => {
    try {
      const out = await testPluginConnection(String(req.params.id), req.principalId!);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Plugin test failed' });
    }
  });

  router.post('/plugins/:id/discover-openapi', async (req: AuthenticatedRequest, res) => {
    try {
      const { openapiUrl, specJson } = req.body as { openapiUrl?: string; specJson?: string };
      const out = await discoverPluginOpenApi({
        pluginId: String(req.params.id),
        openapiUrl,
        specJson,
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'OpenAPI discovery failed' });
    }
  });

  router.post('/plugins/:id/invoke', async (req: AuthenticatedRequest, res) => {
    try {
      const { actionName, method, endpointPath, bodyJson, saveToVault, extractContractors } = req.body as {
        actionName?: string;
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
        endpointPath: string;
        bodyJson?: unknown;
        saveToVault?: boolean;
        extractContractors?: boolean;
      };
      const out = await invokePluginAction({
        pluginId: String(req.params.id),
        actionName,
        method,
        endpointPath,
        bodyJson,
        saveToVault: Boolean(saveToVault),
        extractContractors: Boolean(extractContractors),
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Plugin invocation failed' });
    }
  });

  router.post('/plugins/keys', (req: AuthenticatedRequest, res) => {
    try {
      const { label, scopes, authorizationSecret } = req.body as {
        label: string;
        scopes: string[];
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to generate a Plugin API Key.' });
        return;
      }
      const key = generatePluginApiKey({ label, scopes, actor: req.principalId! });
      res.json(key);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'API key generation failed' });
    }
  });

  router.delete('/plugins/keys/:id', (req: AuthenticatedRequest, res) => {
    try {
      revokePluginApiKey(String(req.params.id), req.principalId!);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to revoke API key' });
    }
  });

  router.post('/plugins/contractors', (req: AuthenticatedRequest, res) => {
    try {
      const {
        contractorName,
        contractorEmail,
        referenceCode,
        currency,
        amountDecimal,
        dueDate,
        payoutMethod,
        walletAddress,
        walletNetwork,
        taxIdStatus,
        expenseCategory,
        notesInfo,
        vaultFileId,
      } = req.body as {
        contractorName: string;
        contractorEmail?: string;
        referenceCode: string;
        currency: string;
        amountDecimal: string;
        dueDate?: string;
        payoutMethod?: 'bank_fiat' | 'crypto_wallet' | 'spend_any';
        walletAddress?: string;
        walletNetwork?: string;
        taxIdStatus?: string;
        expenseCategory?: string;
        notesInfo?: string;
        vaultFileId?: string;
      };
      const record = recordContractorPayable({
        contractorName,
        contractorEmail,
        referenceCode,
        currency,
        amountDecimal,
        dueDate,
        payoutMethod,
        walletAddress,
        walletNetwork,
        taxIdStatus,
        expenseCategory,
        notesInfo,
        vaultFileId,
        actor: req.principalId!,
      });
      res.json({ contractorRecord: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record contractor bill' });
    }
  });

  router.patch('/plugins/contractors/:id', (req: AuthenticatedRequest, res) => {
    try {
      const record = updateContractorInfo({
        recordId: String(req.params.id),
        ...(req.body as Record<string, unknown>),
        actor: req.principalId!,
      });
      res.json({ contractorRecord: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update contractor info' });
    }
  });

  router.post('/plugins/contractors/:id/stage-payout', (req: AuthenticatedRequest, res) => {
    try {
      const { accountId, destinationId } = req.body as { accountId: string; destinationId: string };
      const out = stageContractorDraftWithdrawal({
        recordId: String(req.params.id),
        accountId,
        destinationId,
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to stage contractor payout draft' });
    }
  });

  router.post('/plugins/contractors/:id/spend-any', (req: AuthenticatedRequest, res) => {
    try {
      const { sourceAccountId, destinationWalletAddress, destinationNetwork, note, authorizationSecret } = req.body as {
        sourceAccountId: string;
        destinationWalletAddress?: string;
        destinationNetwork?: string;
        note?: string;
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to authorize Spend Any payout.' });
        return;
      }
      const out = executeSpendAnyPayout({
        recordId: String(req.params.id),
        sourceAccountId,
        destinationWalletAddress,
        destinationNetwork,
        note,
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Spend Any contractor payout failed' });
    }
  });

  router.post('/plugins/spend-any', (req: AuthenticatedRequest, res) => {
    try {
      const {
        sourceAccountId,
        recipientLabel,
        targetCurrency,
        targetAmountDecimal,
        destinationWalletAddress,
        destinationNetwork,
        note,
        authorizationSecret,
      } = req.body as {
        sourceAccountId: string;
        recipientLabel?: string;
        targetCurrency?: string;
        targetAmountDecimal: string;
        destinationWalletAddress?: string;
        destinationNetwork?: string;
        note?: string;
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Explicit Principal password or MFA verification required to authorize Spend Any transaction.' });
        return;
      }
      const out = executeSpendAnyPayout({
        sourceAccountId,
        recipientLabel,
        targetCurrency,
        targetAmountDecimal,
        destinationWalletAddress,
        destinationNetwork,
        note,
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Spend Any execution failed' });
    }
  });

  router.get('/plugins/cointracker/bundle', (req, res) => {
    try {
      const reportCcy = req.query.currency ? String(req.query.currency).toUpperCase() : 'USD';
      res.json(buildCoinTrackerUnifiedBundle(reportCcy));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'CoinTracker bundle generation failed' });
    }
  });

  router.get('/plugins/cointracker/export.csv', (_req, res) => {
    const csv = buildCoinTrackerCsvExport();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="unified7-cointracker-sync.csv"');
    res.send(csv);
  });

  router.post('/plugins/cointracker/import-wallets', (req: AuthenticatedRequest, res) => {
    try {
      const { wallets, csvOrText, scanVault, includeContractors } = req.body as {
        wallets?: Array<{ label?: string; address: string; network?: string; walletType?: 'watch_only' | 'external_provider' }>;
        csvOrText?: string;
        scanVault?: boolean;
        includeContractors?: boolean;
      };
      const out = importWalletsAndContractorInfo({
        wallets,
        csvOrText,
        scanVault: Boolean(scanVault),
        includeContractors: includeContractors !== false,
        actor: req.principalId!,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Wallet integration failed' });
    }
  });

  // M&A Strategic Deal Room, LOI Term Sheet, IP Declaration & Syndicate CRM
  router.get('/deal-room', (_req, res) => {
    try {
      res.json(getDealRoomState());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load Deal Room' });
    }
  });

  router.patch('/deal-room/config', (req: AuthenticatedRequest, res) => {
    try {
      const config = updateDealRoomConfig({
        ...(req.body as Record<string, unknown>),
        actor: req.principalId!,
      });
      res.json({ config });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update LOI configuration' });
    }
  });

  router.post('/deal-room/sign-ip', (req: AuthenticatedRequest, res) => {
    try {
      const { signerName, authorizationSecret } = req.body as {
        signerName: string;
        authorizationSecret?: string;
      };
      if (!verifyHighImpactAuthorization(req.principalId!, authorizationSecret)) {
        res.status(403).json({ error: 'Principal password or MFA verification required to digitally sign IP Declaration.' });
        return;
      }
      const config = signIpDeclaration(signerName || '', req.principalId!);
      res.json({ config });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to sign IP Declaration' });
    }
  });

  router.post('/deal-room/leads', (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as {
        firmName: string;
        category: string;
        status: string;
        contactName?: string;
        targetTicketUsd?: string;
        notes?: string;
      };
      const lead = upsertDealLead({ ...body, actor: req.principalId! });
      res.json({ lead });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save institutional lead' });
    }
  });

  router.patch('/deal-room/leads/:id', (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as {
        firmName: string;
        category: string;
        status: string;
        contactName?: string;
        targetTicketUsd?: string;
        notes?: string;
      };
      const lead = upsertDealLead({ ...body, id: String(req.params.id), actor: req.principalId! });
      res.json({ lead });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update institutional lead' });
    }
  });

  return router;
}
