import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { assertWritesAllowed, getDb } from '../db.ts';
import { decimalToMinor, minorToDecimal } from '../utils/money.ts';
import { computePortfolioAnalytics } from './analytics.ts';
import { recordAudit, createNotification } from './audit.ts';
import { createDraftWithdrawal } from './banking.ts';
import { registerWallet, validateAddressForNetwork } from './blockchain.ts';
import { postDoubleEntryTransaction } from './ledger.ts';
import { resolveRate } from './pricing.ts';
import { decryptSecretString, encryptSecretString } from './secrets.ts';
import { ingestVaultUpload } from './vault.ts';

export type PluginCategory =
  | 'ai_agent'
  | 'contractor_payroll'
  | 'accounting_erp'
  | 'payments_gateway'
  | 'custom_rest';

export type PluginAuthType = 'none' | 'bearer' | 'api_key_header' | 'basic' | 'hmac_sha256';

export interface PluginActionDef {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  description: string;
  sampleBody?: Record<string, unknown>;
}

export interface PluginPreset {
  templateId: string;
  name: string;
  category: PluginCategory;
  description: string;
  defaultBaseUrl: string;
  defaultOpenApiUrl?: string;
  authType: PluginAuthType;
  authHeaderName: string;
  testPath: string;
  docsHint: string;
  actions: PluginActionDef[];
}

export const PLUGIN_SCOPES = [
  'portfolio:read',
  'accounts:read',
  'wallets:read',
  'wallets:write',
  'quotes:create',
  'vault:write',
  'contractors:write',
] as const;

export type PluginScope = (typeof PLUGIN_SCOPES)[number];

export const PLUGIN_PRESETS: PluginPreset[] = [
  {
    templateId: 'chatgpt_openai',
    name: 'ChatGPT / OpenAI API & GPT Actions',
    category: 'ai_agent',
    description:
      'Connect OpenAI / ChatGPT models outbound for treasury briefs and connect UNIFIED7 inbound as a Custom GPT Action via OpenAPI 3.1.',
    defaultBaseUrl: 'https://api.openai.com',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    testPath: '/v1/models',
    docsHint: 'Use your OpenAI sk-... key for outbound calls, and copy the UNIFIED7 OpenAPI URL + Plugin API Key into ChatGPT Custom GPT Actions.',
    actions: [
      { name: 'List Models', method: 'GET', path: '/v1/models', description: 'Verify OpenAI credentials and list available GPT models' },
      {
        name: 'Treasury Brief Completion',
        method: 'POST',
        path: '/v1/chat/completions',
        description: 'Send a structured treasury/contractor summary prompt to GPT',
        sampleBody: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Summarize key FX & contractor cashflow risk controls in 3 concise bullets.' }],
        },
      },
    ],
  },
  {
    templateId: 'mcp_tool_server',
    name: 'MCP Server / AI Agent Tool Endpoint',
    category: 'ai_agent',
    description:
      'Connect any Model Context Protocol (MCP) HTTP bridge or external LLM tool server for bi-directional automated workflows.',
    defaultBaseUrl: 'https://mcp.example.com',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    testPath: '/health',
    docsHint: 'Supports Bearer or custom API key headers for remote MCP HTTP/JSON-RPC bridges and AI workflow engines.',
    actions: [
      { name: 'Server Health', method: 'GET', path: '/health', description: 'Check remote MCP / AI tool bridge availability' },
      {
        name: 'JSON-RPC Tools List',
        method: 'POST',
        path: '/mcp',
        description: 'Discover remote MCP tools',
        sampleBody: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      },
    ],
  },
  {
    templateId: 'contractor_deel_gusto',
    name: 'Contractor & Payroll Sync (Deel / Gusto / Rippling)',
    category: 'contractor_payroll',
    description:
      'Sync contractor invoices, milestones, and vendor bills from Deel, Gusto, Rippling, or custom HRIS endpoints and stage payouts.',
    defaultBaseUrl: 'https://api.letsdeel.com',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    testPath: '/rest/v2/contracts',
    docsHint: 'Syncs contractor payables into the Contractor Ledger so you can stage bank drafts with Principal double-check authorization.',
    actions: [
      { name: 'List Contracts', method: 'GET', path: '/rest/v2/contracts', description: 'Fetch active contractor agreements' },
      { name: 'Fetch Contractor Invoices', method: 'GET', path: '/rest/v2/invoices', description: 'Pull pending contractor invoices for payout staging' },
    ],
  },
  {
    templateId: 'contractor_stripe_connect',
    name: 'Stripe Connect / Payouts Connector',
    category: 'payments_gateway',
    description:
      'Query connected contractor accounts, vendor payout statuses, and balance transactions via Stripe Connect REST API.',
    defaultBaseUrl: 'https://api.stripe.com',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    testPath: '/v1/balance',
    docsHint: 'Provide your restricted Stripe key (rk_live_... or sk_...). Credentials remain AES-256-GCM encrypted server-side.',
    actions: [
      { name: 'Get Treasury Balance', method: 'GET', path: '/v1/balance', description: 'Fetch connected Stripe available & pending balances' },
      { name: 'List Connected Accounts', method: 'GET', path: '/v1/accounts?limit=10', description: 'List contractor Express/Custom Connect accounts' },
      { name: 'List Payouts', method: 'GET', path: '/v1/payouts?limit=10', description: 'Inspect recent contractor & bank payouts' },
    ],
  },
  {
    templateId: 'accounting_quickbooks_xero',
    name: 'Accounting & ERP Sync (QuickBooks / Xero)',
    category: 'accounting_erp',
    description:
      'Pull unpaid vendor bills, contractor AP invoices, or push ledger journal entries to QuickBooks Online, Xero, or NetSuite.',
    defaultBaseUrl: 'https://api.xero.com',
    authType: 'bearer',
    authHeaderName: 'Authorization',
    testPath: '/api.xro/2.0/Invoices',
    docsHint: 'Pair with an OAuth access token or middleware proxy URL to pull unpaid supplier/contractor bills directly.',
    actions: [
      { name: 'Fetch Unpaid Invoices', method: 'GET', path: '/api.xro/2.0/Invoices', description: 'Retrieve bills/invoices for reconciliation' },
    ],
  },
  {
    templateId: 'cointracker_sync',
    name: 'CoinTracker (All Wallets, Tax Lots & Spend Sync)',
    category: 'accounting_erp',
    description:
      'Integrate all UNIFIED7 wallets, discovered blockchain balances, contractor wallet payouts, and cost-basis/tax disposals with CoinTracker.',
    defaultBaseUrl: 'https://api.cointracker.io',
    authType: 'api_key_header',
    authHeaderName: 'X-Api-Key',
    testPath: '/v1/wallets',
    docsHint: 'Syncs all wallets and assets bidirectionally, exports CoinTracker Universal CSV, and logs Spend Any crypto disposals for tax lots.',
    actions: [
      { name: 'List Tracked Wallets', method: 'GET', path: '/v1/wallets', description: 'Retrieve wallets registered in CoinTracker' },
      { name: 'Pull Transactions & Tax Lots', method: 'GET', path: '/v1/transactions', description: 'Sync external CoinTracker transfers and cost-basis events' },
      {
        name: 'Register Wallet in CoinTracker',
        method: 'POST',
        path: '/v1/wallets',
        description: 'Push a UNIFIED7 public wallet address to CoinTracker',
        sampleBody: { address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', network: 'ethereum', label: 'UNIFIED7 Cold Treasury' },
      },
    ],
  },
  {
    templateId: 'wordpress_runner_control',
    name: 'WordPress Unified7 Runner Control',
    category: 'custom_rest',
    description:
      'Bridge to Unified7 Runner Control (/api/runner) for runner health polling and CI workflow dispatch without exposing ledger keys.',
    defaultBaseUrl: 'https://unified7-wszf.onrender.com',
    authType: 'api_key_header',
    authHeaderName: 'X-Runner-Control-Token',
    testPath: '/api/runner/status',
    docsHint: 'Matches wordpress/unified7-runner-control/unified7-runner-control.php from whenwerisee-spec/unified7.',
    actions: [
      { name: 'Runner Status', method: 'GET', path: '/api/runner/status', description: 'Fetch runner health & status summary' },
      {
        name: 'Dispatch CI Workflow',
        method: 'POST',
        path: '/api/runner/ci/dispatch',
        description: 'Trigger configured CI workflow (runner-ci.yml)',
        sampleBody: { workflow: 'runner-ci.yml' },
      },
    ],
  },
  {
    templateId: 'custom_rest_openapi',
    name: 'Universal REST / OpenAPI / Webhook Plugin',
    category: 'custom_rest',
    description:
      'Connect any external SaaS, contractor portal, AI agent, exchange, or internal HTTPS service by base URL or OpenAPI spec.',
    defaultBaseUrl: 'https://api.example.com',
    authType: 'api_key_header',
    authHeaderName: 'X-API-Key',
    testPath: '/',
    docsHint: 'Import an OpenAPI/Swagger JSON URL or paste a schema to auto-discover every callable endpoint.',
    actions: [
      { name: 'Root Probe', method: 'GET', path: '/', description: 'Test base endpoint connectivity' },
    ],
  },
];

// Strict SSRF IP check blocking loopback, private RFC1918, link-local metadata, CGNAT, and reserved addresses
function isBlockedIpAddress(ipRaw: string): boolean {
  let ip = ipRaw.trim().toLowerCase();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (!net.isIP(ip)) return true;

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 cloud metadata / link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  // IPv6 checks
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // Unique local fc00::/7
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // Link-local fe80::/10
  if (ip.startsWith('ff')) return true; // Multicast
  return false;
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid plugin URL format');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('External plugin URLs must use HTTPS for credential and transport safety');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs must not embed credentials; configure authentication in the encrypted credential field instead');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked restricted local/internal hostname: ${host}`);
  }

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error(`Blocked non-public IP destination: ${host}`);
    }
    return parsed;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Unable to resolve plugin hostname: ${host}`);
  }

  if (!resolved || resolved.length === 0) {
    throw new Error(`No DNS records found for plugin hostname: ${host}`);
  }

  for (const entry of resolved) {
    if (isBlockedIpAddress(entry.address)) {
      throw new Error(`Blocked SSRF destination resolving to non-public IP (${entry.address})`);
    }
  }

  return parsed;
}

async function safeFetchExternal(
  url: string,
  init: RequestInit,
  maxBytes = 2 * 1024 * 1024
): Promise<{ ok: boolean; status: number; headers: Headers; text: string }> {
  await assertSafeExternalUrl(url);
  const res = await fetch(url, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    throw new Error(`External endpoint returned redirect (${res.status}) to ${loc || 'unknown'}; configure the canonical target URL directly.`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  const clipped = buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
  return {
    ok: res.ok,
    status: res.status,
    headers: res.headers,
    text: clipped.toString('utf8'),
  };
}

function sanitizeEndpointPath(rawPath: string): string {
  const trimmed = (rawPath || '/').trim();
  if (/^https?:\/\//i.test(trimmed)) {
    throw new Error('Endpoint path must be relative to the plugin Base URL (e.g. /v1/models)');
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function parseOpenApiSpecToActions(spec: unknown): {
  title?: string;
  baseUrl?: string;
  actions: PluginActionDef[];
} {
  if (!spec || typeof spec !== 'object') {
    throw new Error('OpenAPI specification must be a JSON object');
  }
  const doc = spec as Record<string, unknown>;
  const info = (doc.info && typeof doc.info === 'object' ? doc.info : {}) as Record<string, unknown>;
  const servers = Array.isArray(doc.servers) ? (doc.servers as Array<{ url?: string }>) : [];
  const baseUrl =
    servers[0]?.url && /^https:\/\//i.test(servers[0].url)
      ? servers[0].url.replace(/\/+$/, '')
      : typeof doc.host === 'string' && doc.host
      ? `https://${doc.host}${typeof doc.basePath === 'string' ? doc.basePath : ''}`.replace(/\/+$/, '')
      : undefined;

  const paths = doc.paths;
  if (!paths || typeof paths !== 'object') {
    throw new Error('OpenAPI document has no "paths" object');
  }

  const actions: PluginActionDef[] = [];
  const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

  for (const [pathKey, pathItem] of Object.entries(paths as Record<string, unknown>)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    for (const [methodKey, opVal] of Object.entries(pathItem as Record<string, unknown>)) {
      const upper = methodKey.toUpperCase();
      if (!allowedMethods.has(upper)) continue;
      const op = (opVal && typeof opVal === 'object' ? opVal : {}) as Record<string, unknown>;
      const name = String(op.summary || op.operationId || `${upper} ${pathKey}`).slice(0, 72);
      const description = String(op.description || op.summary || `Invoke ${upper} ${pathKey}`).slice(0, 200);
      actions.push({
        name,
        method: upper as PluginActionDef['method'],
        path: pathKey.startsWith('/') ? pathKey : `/${pathKey}`,
        description,
      });
      if (actions.length >= 40) break;
    }
    if (actions.length >= 40) break;
  }

  if (actions.length === 0) {
    throw new Error('No HTTP operations found inside OpenAPI paths');
  }

  return {
    title: typeof info.title === 'string' ? info.title : undefined,
    baseUrl,
    actions,
  };
}

function sanitizeCustomHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    const cleanKey = k.trim();
    if (!cleanKey || cleanKey.length > 64) continue;
    if (/[\r\n]/.test(cleanKey) || /[\r\n]/.test(String(v))) continue;
    out[cleanKey] = String(v).trim();
  }
  return out;
}

export function listPlugins() {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, name, category, template_id, description, base_url, openapi_url, auth_type, auth_header_name,
              CASE WHEN auth_secret_enc IS NOT NULL AND auth_secret_enc != '' THEN 1 ELSE 0 END AS has_credential,
              headers_json, actions_json, status, last_tested_at, last_latency_ms, last_error, created_at, updated_at
       FROM plugins ORDER BY created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => {
    let parsedHeaders: Record<string, string> = {};
    try {
      parsedHeaders = JSON.parse(String(r.headers_json || '{}'));
    } catch {
      parsedHeaders = {};
    }
    // Redact sensitive header values if any were manually placed
    const maskedHeaders: Record<string, string> = {};
    for (const [hk, hv] of Object.entries(parsedHeaders)) {
      if (/auth|key|secret|token/i.test(hk)) {
        maskedHeaders[hk] = hv.length > 6 ? `${hv.slice(0, 3)}••••${hv.slice(-2)}` : '••••';
      } else {
        maskedHeaders[hk] = hv;
      }
    }

    let parsedActions: PluginActionDef[] = [];
    try {
      parsedActions = JSON.parse(String(r.actions_json || '[]'));
    } catch {
      parsedActions = [];
    }

    return {
      id: String(r.id),
      name: String(r.name),
      category: String(r.category) as PluginCategory,
      templateId: String(r.template_id),
      description: String(r.description),
      baseUrl: String(r.base_url),
      openapiUrl: r.openapi_url ? String(r.openapi_url) : null,
      authType: String(r.auth_type) as PluginAuthType,
      authHeaderName: r.auth_header_name ? String(r.auth_header_name) : 'Authorization',
      hasCredential: Number(r.has_credential) === 1,
      headers: maskedHeaders,
      actions: parsedActions,
      status: String(r.status),
      lastTestedAt: r.last_tested_at ? String(r.last_tested_at) : null,
      lastLatencyMs: r.last_latency_ms !== null && r.last_latency_ms !== undefined ? Number(r.last_latency_ms) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  });
}

export async function createOrUpdatePlugin(params: {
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
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const cleanName = (params.name || '').trim();
  if (!cleanName) throw new Error('Plugin name is required');

  const safeUrl = await assertSafeExternalUrl(params.baseUrl);
  const cleanBaseUrl = safeUrl.toString().replace(/\/+$/, '');
  const cleanOpenApi = params.openapiUrl?.trim() ? (await assertSafeExternalUrl(params.openapiUrl)).toString() : null;

  const preset = PLUGIN_PRESETS.find((p) => p.templateId === params.templateId);
  const actions = params.actions && params.actions.length > 0 ? params.actions : preset?.actions || [];
  const cleanHeaders = sanitizeCustomHeaders(params.headers);
  const authHeaderName = (params.authHeaderName || preset?.authHeaderName || 'Authorization').trim();
  const now = new Date().toISOString();

  let enc: { ciphertext: string; iv: string; authTag: string } | null = null;
  if (params.authSecret && params.authSecret.trim().length > 0) {
    enc = encryptSecretString(params.authSecret.trim());
  }

  if (params.id) {
    const existing = db.prepare('SELECT id FROM plugins WHERE id = ?').get(params.id) as { id: string } | undefined;
    if (!existing) throw new Error('Plugin not found');

    if (enc) {
      db.prepare(`
        UPDATE plugins
        SET name = ?, category = ?, template_id = ?, description = ?, base_url = ?, openapi_url = ?,
            auth_type = ?, auth_header_name = ?, auth_secret_enc = ?, auth_iv = ?, auth_tag = ?,
            headers_json = ?, actions_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        cleanName,
        params.category,
        params.templateId || 'custom_rest_openapi',
        (params.description || preset?.description || 'Custom external plugin connector').trim(),
        cleanBaseUrl,
        cleanOpenApi,
        params.authType,
        authHeaderName,
        enc.ciphertext,
        enc.iv,
        enc.authTag,
        JSON.stringify(cleanHeaders),
        JSON.stringify(actions),
        now,
        params.id
      );
    } else {
      db.prepare(`
        UPDATE plugins
        SET name = ?, category = ?, template_id = ?, description = ?, base_url = ?, openapi_url = ?,
            auth_type = ?, auth_header_name = ?, headers_json = ?, actions_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        cleanName,
        params.category,
        params.templateId || 'custom_rest_openapi',
        (params.description || preset?.description || 'Custom external plugin connector').trim(),
        cleanBaseUrl,
        cleanOpenApi,
        params.authType,
        authHeaderName,
        JSON.stringify(cleanHeaders),
        JSON.stringify(actions),
        now,
        params.id
      );
    }

    recordAudit({
      actor: params.actor,
      action: 'PLUGIN_UPDATED',
      entityType: 'plugin',
      entityId: params.id,
      evidenceCategory: 'security_control',
      detail: { name: cleanName, baseUrl: cleanBaseUrl, authType: params.authType, credentialRotated: Boolean(enc) },
    });

    return listPlugins().find((p) => p.id === params.id)!;
  }

  const id = `plg-${crypto.randomUUID().slice(0, 10)}`;
  db.prepare(`
    INSERT INTO plugins (id, name, category, template_id, description, base_url, openapi_url, auth_type, auth_header_name, auth_secret_enc, auth_iv, auth_tag, headers_json, actions_json, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'configured', ?, ?)
  `).run(
    id,
    cleanName,
    params.category,
    params.templateId || 'custom_rest_openapi',
    (params.description || preset?.description || 'External plugin connector').trim(),
    cleanBaseUrl,
    cleanOpenApi,
    params.authType,
    authHeaderName,
    enc?.ciphertext || null,
    enc?.iv || null,
    enc?.authTag || null,
    JSON.stringify(cleanHeaders),
    JSON.stringify(actions),
    now,
    now
  );

  recordAudit({
    actor: params.actor,
    action: 'PLUGIN_CONNECTED',
    entityType: 'plugin',
    entityId: id,
    evidenceCategory: 'security_control',
    detail: { name: cleanName, category: params.category, baseUrl: cleanBaseUrl, authType: params.authType },
  });

  createNotification({
    category: 'plugin',
    severity: 'info',
    title: `Plugin Configured: ${cleanName}`,
    message: `Connected ${params.category.replace('_', ' ')} endpoint (${cleanBaseUrl}) with server-side encrypted credentials.`,
    relatedId: id,
  });

  return listPlugins().find((p) => p.id === id)!;
}

export function deletePlugin(pluginId: string, actor: string): void {
  assertWritesAllowed();
  const db = getDb();
  const existing = db.prepare('SELECT id, name FROM plugins WHERE id = ?').get(pluginId) as { id: string; name: string } | undefined;
  if (!existing) throw new Error('Plugin not found');

  db.prepare('DELETE FROM plugins WHERE id = ?').run(pluginId);
  recordAudit({
    actor,
    action: 'PLUGIN_REMOVED',
    entityType: 'plugin',
    entityId: pluginId,
    evidenceCategory: 'security_control',
    detail: { name: existing.name },
  });
}

function buildAuthHeaders(pluginRow: {
  auth_type: PluginAuthType;
  auth_header_name: string | null;
  auth_secret_enc: string | null;
  auth_iv: string | null;
  auth_tag: string | null;
  headers_json: string;
}, bodyStr: string): Record<string, string> {
  let baseHeaders: Record<string, string> = {};
  try {
    baseHeaders = JSON.parse(pluginRow.headers_json || '{}');
  } catch {
    baseHeaders = {};
  }

  if (pluginRow.auth_type === 'none' || !pluginRow.auth_secret_enc || !pluginRow.auth_iv || !pluginRow.auth_tag) {
    return baseHeaders;
  }

  const secret = decryptSecretString(pluginRow.auth_secret_enc, pluginRow.auth_iv, pluginRow.auth_tag);
  const headerName = pluginRow.auth_header_name || 'Authorization';

  if (pluginRow.auth_type === 'bearer') {
    baseHeaders[headerName] = secret.startsWith('Bearer ') ? secret : `Bearer ${secret}`;
  } else if (pluginRow.auth_type === 'api_key_header') {
    baseHeaders[headerName] = secret;
  } else if (pluginRow.auth_type === 'basic') {
    const encoded = secret.includes(':') ? Buffer.from(secret).toString('base64') : secret;
    baseHeaders[headerName] = `Basic ${encoded}`;
  } else if (pluginRow.auth_type === 'hmac_sha256') {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = crypto.createHmac('sha256', secret).update(`${ts}.${bodyStr}`).digest('hex');
    baseHeaders['X-Unified7-Timestamp'] = ts;
    baseHeaders['X-Unified7-Signature'] = `sha256=${sig}`;
  }

  return baseHeaders;
}

export async function discoverPluginOpenApi(params: {
  pluginId: string;
  openapiUrl?: string;
  specJson?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const plugin = db.prepare('SELECT * FROM plugins WHERE id = ?').get(params.pluginId) as Record<string, unknown> | undefined;
  if (!plugin) throw new Error('Plugin not found');

  let specObj: unknown;
  if (params.specJson && params.specJson.trim()) {
    specObj = JSON.parse(params.specJson);
  } else {
    const targetUrl = params.openapiUrl?.trim() || (plugin.openapi_url ? String(plugin.openapi_url) : `${plugin.base_url}/openapi.json`);
    const resp = await safeFetchExternal(targetUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) {
      throw new Error(`OpenAPI schema fetch failed with HTTP ${resp.status}`);
    }
    specObj = JSON.parse(resp.text);
  }

  const parsed = parseOpenApiSpecToActions(specObj);
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE plugins SET actions_json = ?, openapi_url = COALESCE(?, openapi_url), updated_at = ? WHERE id = ?
  `).run(JSON.stringify(parsed.actions), params.openapiUrl?.trim() || null, now, params.pluginId);

  recordAudit({
    actor: params.actor,
    action: 'PLUGIN_OPENAPI_IMPORTED',
    entityType: 'plugin',
    entityId: params.pluginId,
    evidenceCategory: 'security_control',
    detail: { actionCount: parsed.actions.length, title: parsed.title },
  });

  return { actionCount: parsed.actions.length, title: parsed.title, actions: parsed.actions };
}

export async function testPluginConnection(pluginId: string, actor: string) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM plugins WHERE id = ?').get(pluginId) as {
    id: string;
    name: string;
    template_id: string;
    base_url: string;
    auth_type: PluginAuthType;
    auth_header_name: string | null;
    auth_secret_enc: string | null;
    auth_iv: string | null;
    auth_tag: string | null;
    headers_json: string;
    actions_json: string;
  } | undefined;
  if (!row) throw new Error('Plugin not found');

  const preset = PLUGIN_PRESETS.find((p) => p.templateId === row.template_id);
  let actions: PluginActionDef[] = [];
  try {
    actions = JSON.parse(row.actions_json || '[]');
  } catch {
    actions = [];
  }
  const firstGet = actions.find((a) => a.method === 'GET');
  const probePath = sanitizeEndpointPath(preset?.testPath || firstGet?.path || '/');
  const fullUrl = `${row.base_url.replace(/\/+$/, '')}${probePath}`;

  const start = Date.now();
  let ok = false;
  let status = 0;
  let errorMsg: string | null = null;
  let preview = '';

  try {
    const headers = buildAuthHeaders(row, '');
    const resp = await safeFetchExternal(fullUrl, {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers },
    });
    status = resp.status;
    ok = resp.ok;
    preview = resp.text.slice(0, 600);
    if (!ok) errorMsg = `HTTP ${resp.status}`;
  } catch (err) {
    ok = false;
    errorMsg = err instanceof Error ? err.message : 'Connection failed';
    preview = errorMsg;
  }

  const durationMs = Date.now() - start;
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE plugins SET status = ?, last_tested_at = ?, last_latency_ms = ?, last_error = ?, updated_at = ? WHERE id = ?
  `).run(ok ? 'connected' : 'error', now, durationMs, errorMsg, now, row.id);

  db.prepare(`
    INSERT INTO plugin_executions (id, plugin_id, direction, action_name, method, endpoint_path, request_summary, response_status, response_preview, duration_ms, status, created_at)
    VALUES (?, ?, 'outbound', 'Connectivity Test', 'GET', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `pex-${crypto.randomUUID().slice(0, 10)}`,
    row.id,
    probePath,
    `GET ${fullUrl}`,
    status || null,
    preview,
    durationMs,
    ok ? 'success' : 'error',
    now
  );

  recordAudit({
    actor,
    action: 'PLUGIN_CONNECTIVITY_TEST',
    entityType: 'plugin',
    entityId: row.id,
    evidenceCategory: 'security_control',
    detail: { ok, status, durationMs, error: errorMsg },
  });

  return { pluginId: row.id, ok, status, durationMs, error: errorMsg, preview };
}

function tryExtractContractorsFromPayload(pluginId: string, parsed: unknown, actor: string): number {
  const candidates = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
    ? ((parsed as Record<string, unknown>).data as unknown[]) ||
      ((parsed as Record<string, unknown>).invoices as unknown[]) ||
      ((parsed as Record<string, unknown>).contractors as unknown[]) ||
      ((parsed as Record<string, unknown>).items as unknown[]) ||
      ((parsed as Record<string, unknown>).results as unknown[]) ||
      []
    : [];

  if (!Array.isArray(candidates)) return 0;

  let imported = 0;
  for (const item of candidates.slice(0, 25)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = String(rec.contractor_name || rec.contractorName || rec.vendor || rec.recipient || rec.name || '').trim();
    const amountRaw = rec.amount_decimal ?? rec.amount ?? rec.total ?? rec.amount_due;
    const ccy = String(rec.currency || 'USD').toUpperCase();
    if (!name || amountRaw === undefined || amountRaw === null) continue;
    const amountNum = Number(amountRaw);
    if (!Number.isFinite(amountNum) || amountNum <= 0) continue;

    recordContractorPayable({
      pluginId,
      contractorName: name,
      contractorEmail: rec.email ? String(rec.email) : rec.contractor_email ? String(rec.contractor_email) : undefined,
      referenceCode: String(rec.reference || rec.invoice_number || rec.id || `INV-${crypto.randomUUID().slice(0, 6).toUpperCase()}`),
      currency: ccy,
      amountDecimal: amountNum.toFixed(ccy === 'JPY' ? 0 : 2),
      dueDate: rec.due_date ? String(rec.due_date) : undefined,
      metadata: rec,
      actor,
    });
    imported++;
  }
  return imported;
}

export async function invokePluginAction(params: {
  pluginId: string;
  actionName?: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  endpointPath: string;
  bodyJson?: unknown;
  saveToVault?: boolean;
  extractContractors?: boolean;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const row = db.prepare('SELECT * FROM plugins WHERE id = ?').get(params.pluginId) as {
    id: string;
    name: string;
    base_url: string;
    auth_type: PluginAuthType;
    auth_header_name: string | null;
    auth_secret_enc: string | null;
    auth_iv: string | null;
    auth_tag: string | null;
    headers_json: string;
  } | undefined;
  if (!row) throw new Error('Plugin not found');

  const method = String(params.method || 'GET').toUpperCase() as PluginActionDef['method'];
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    throw new Error(`Unsupported HTTP method: ${method}`);
  }

  const relPath = sanitizeEndpointPath(params.endpointPath);
  const fullUrl = `${row.base_url.replace(/\/+$/, '')}${relPath}`;
  const hasBody = method !== 'GET' && method !== 'DELETE' && params.bodyJson !== undefined && params.bodyJson !== null && params.bodyJson !== '';
  const bodyStr = hasBody ? (typeof params.bodyJson === 'string' ? params.bodyJson : JSON.stringify(params.bodyJson)) : '';

  const start = Date.now();
  let status = 0;
  let ok = false;
  let responseText = '';
  let parsedResponse: unknown = null;
  let errorMsg: string | null = null;

  try {
    const authHeaders = buildAuthHeaders(row, bodyStr);
    const reqHeaders: Record<string, string> = {
      Accept: 'application/json',
      ...authHeaders,
    };
    if (hasBody && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }

    const resp = await safeFetchExternal(fullUrl, {
      method,
      headers: reqHeaders,
      body: hasBody ? bodyStr : undefined,
    });
    status = resp.status;
    ok = resp.ok;
    responseText = resp.text;
    try {
      parsedResponse = JSON.parse(responseText);
    } catch {
      parsedResponse = responseText;
    }
    if (!ok) errorMsg = `HTTP ${resp.status}`;
  } catch (err) {
    ok = false;
    errorMsg = err instanceof Error ? err.message : 'Invocation failed';
    responseText = errorMsg;
  }

  const durationMs = Date.now() - start;
  const now = new Date().toISOString();
  const execId = `pex-${crypto.randomUUID().slice(0, 10)}`;
  db.prepare(`
    INSERT INTO plugin_executions (id, plugin_id, direction, action_name, method, endpoint_path, request_summary, response_status, response_preview, duration_ms, status, created_at)
    VALUES (?, ?, 'outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    execId,
    row.id,
    params.actionName || `${method} ${relPath}`,
    method,
    relPath,
    `${method} ${fullUrl}`,
    status || null,
    responseText.slice(0, 1200),
    durationMs,
    ok ? 'success' : 'error',
    now
  );

  db.prepare('UPDATE plugins SET status = ?, last_tested_at = ?, last_latency_ms = ?, last_error = ?, updated_at = ? WHERE id = ?').run(
    ok ? 'connected' : 'error',
    now,
    durationMs,
    errorMsg,
    now,
    row.id
  );

  let contractorsExtracted = 0;
  let vaultFileId: string | null = null;
  if (ok && params.extractContractors) {
    contractorsExtracted = tryExtractContractorsFromPayload(row.id, parsedResponse, params.actor);
  }
  if (ok && params.saveToVault) {
    const safeName = `${row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${execId}.json`;
    const vaultRes = ingestVaultUpload({
      actor: params.actor,
      files: [
        {
          originalName: safeName,
          relativePath: `plugins/${row.id}/${safeName}`,
          mimeType: 'application/json',
          contentBase64: Buffer.from(
            JSON.stringify({ plugin: row.name, executedAt: now, method, endpointPath: relPath, response: parsedResponse }, null, 2),
            'utf8'
          ).toString('base64'),
          sizeBytes: Buffer.byteLength(responseText, 'utf8'),
        },
      ],
    });
    vaultFileId = vaultRes.files[0]?.id ? String(vaultRes.files[0].id) : null;
  }

  recordAudit({
    actor: params.actor,
    action: 'PLUGIN_ACTION_INVOKED',
    entityType: 'plugin_execution',
    entityId: execId,
    evidenceCategory: 'security_control',
    detail: { pluginId: row.id, method, endpointPath: relPath, status, durationMs, contractorsExtracted, vaultFileId },
  });

  return {
    executionId: execId,
    ok,
    status,
    durationMs,
    error: errorMsg,
    response: parsedResponse,
    contractorsExtracted,
    vaultFileId,
  };
}

// Inbound Plugin API Keys (hashed with SHA-256; raw key shown once at creation)
export function listPluginApiKeys() {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, label, key_prefix, scopes_json, is_active, last_used_at, created_at FROM plugin_api_keys ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.label),
    keyPrefix: String(r.key_prefix),
    scopes: JSON.parse(String(r.scopes_json || '[]')) as string[],
    isActive: Number(r.is_active) === 1,
    lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
    createdAt: String(r.created_at),
  }));
}

export function generatePluginApiKey(params: { label: string; scopes: string[]; actor: string }) {
  assertWritesAllowed();
  const db = getDb();
  const cleanLabel = (params.label || '').trim();
  if (!cleanLabel) throw new Error('API key label is required');

  const validScopes = Array.from(
    new Set((params.scopes || []).filter((s): s is PluginScope => (PLUGIN_SCOPES as readonly string[]).includes(s)))
  );
  if (validScopes.length === 0) {
    throw new Error('Select at least one valid plugin permission scope');
  }

  const rawKey = `u7p_${crypto.randomBytes(24).toString('hex')}`;
  const keyPrefix = rawKey.slice(0, 12);
  const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
  const id = `pkey-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO plugin_api_keys (id, label, key_prefix, key_hash, scopes_json, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)
  `).run(id, cleanLabel, keyPrefix, keyHash, JSON.stringify(validScopes), now);

  recordAudit({
    actor: params.actor,
    action: 'PLUGIN_API_KEY_CREATED',
    entityType: 'plugin_api_key',
    entityId: id,
    evidenceCategory: 'security_control',
    detail: { label: cleanLabel, keyPrefix, scopes: validScopes },
  });

  return {
    id,
    label: cleanLabel,
    keyPrefix,
    scopes: validScopes,
    rawKey,
    createdAt: now,
  };
}

export function revokePluginApiKey(keyId: string, actor: string): void {
  assertWritesAllowed();
  const db = getDb();
  const row = db.prepare('SELECT id, label FROM plugin_api_keys WHERE id = ?').get(keyId) as { id: string; label: string } | undefined;
  if (!row) throw new Error('Plugin API key not found');

  db.prepare('UPDATE plugin_api_keys SET is_active = 0 WHERE id = ?').run(keyId);
  recordAudit({
    actor,
    action: 'PLUGIN_API_KEY_REVOKED',
    entityType: 'plugin_api_key',
    entityId: keyId,
    evidenceCategory: 'security_control',
    detail: { label: row.label },
  });
}

export function verifyPluginApiKey(rawKey: string, requiredScope?: PluginScope): {
  keyId: string;
  label: string;
  scopes: string[];
} | null {
  if (!rawKey || !rawKey.startsWith('u7p_')) return null;
  const db = getDb();
  const keyHash = crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
  const row = db
    .prepare('SELECT id, label, scopes_json, is_active FROM plugin_api_keys WHERE key_hash = ?')
    .get(keyHash) as { id: string; label: string; scopes_json: string; is_active: number } | undefined;
  if (!row || row.is_active !== 1) return null;

  const scopes = JSON.parse(row.scopes_json || '[]') as string[];
  if (requiredScope && !scopes.includes(requiredScope)) return null;

  db.prepare('UPDATE plugin_api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  return { keyId: row.id, label: row.label, scopes };
}

export function recordPluginInboundExecution(params: {
  pluginId: string;
  actionName: string;
  method: string;
  endpointPath: string;
  requestSummary: string;
  responseStatus: number;
  responsePreview: string;
  durationMs: number;
  status: 'success' | 'error' | 'rejected';
}) {
  const db = getDb();
  db.prepare(`
    INSERT INTO plugin_executions (id, plugin_id, direction, action_name, method, endpoint_path, request_summary, response_status, response_preview, duration_ms, status, created_at)
    VALUES (?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `pex-${crypto.randomUUID().slice(0, 10)}`,
    params.pluginId,
    params.actionName,
    params.method,
    params.endpointPath,
    params.requestSummary.slice(0, 300),
    params.responseStatus,
    params.responsePreview.slice(0, 1200),
    params.durationMs,
    params.status,
    new Date().toISOString()
  );
}

// Contractor Payables & Staged Banking Drafts
export function listContractorRecords() {
  const db = getDb();
  return db.prepare('SELECT * FROM contractor_records ORDER BY created_at DESC LIMIT 100').all();
}

export function recordContractorPayable(params: {
  pluginId?: string | null;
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
  metadata?: Record<string, unknown>;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const name = (params.contractorName || '').trim();
  if (!name) throw new Error('Contractor name is required');
  const ccy = (params.currency || 'USD').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(ccy)) throw new Error('Invalid currency code');
  const amtNum = Number(params.amountDecimal);
  if (!Number.isFinite(amtNum) || amtNum <= 0) throw new Error('Contractor amount must be greater than zero');

  const cleanWallet = params.walletAddress?.trim() || null;
  const cleanNetwork = params.walletNetwork?.trim().toLowerCase() || (cleanWallet ? 'ethereum' : null);
  if (cleanWallet && cleanNetwork && !validateAddressForNetwork(cleanWallet, cleanNetwork)) {
    throw new Error(`Contractor wallet address is invalid for ${cleanNetwork}`);
  }

  const id = `ctr-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const dec = ccy === 'JPY' ? 0 : ['BTC', 'ETH', 'SOL'].includes(ccy) ? 8 : ccy === 'USDC' ? 6 : 2;

  db.prepare(`
    INSERT INTO contractor_records (
      id, plugin_id, contractor_name, contractor_email, reference_code, currency, amount_decimal,
      due_date, status, payout_method, wallet_address, wallet_network, tax_id_status, expense_category,
      notes_info, vault_file_id, metadata_json, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.pluginId || null,
    name,
    params.contractorEmail?.trim() || null,
    (params.referenceCode || `INV-${id.slice(-4).toUpperCase()}`).trim(),
    ccy,
    amtNum.toFixed(dec),
    params.dueDate?.trim() || null,
    params.payoutMethod || (cleanWallet ? 'crypto_wallet' : 'bank_fiat'),
    cleanWallet,
    cleanNetwork,
    params.taxIdStatus?.trim() || null,
    params.expenseCategory?.trim() || null,
    params.notesInfo?.trim() || null,
    params.vaultFileId?.trim() || null,
    JSON.stringify(params.metadata || {}),
    now
  );

  recordAudit({
    actor: params.actor,
    action: 'CONTRACTOR_PAYABLE_RECORDED',
    entityType: 'contractor_record',
    entityId: id,
    evidenceCategory: 'security_control',
    detail: {
      contractorName: name,
      currency: ccy,
      amount: amtNum.toFixed(dec),
      referenceCode: params.referenceCode,
      walletAddress: cleanWallet,
    },
  });

  return db.prepare('SELECT * FROM contractor_records WHERE id = ?').get(id);
}

export function updateContractorInfo(params: {
  recordId: string;
  contractorEmail?: string;
  payoutMethod?: 'bank_fiat' | 'crypto_wallet' | 'spend_any';
  walletAddress?: string;
  walletNetwork?: string;
  taxIdStatus?: string;
  expenseCategory?: string;
  notesInfo?: string;
  vaultFileId?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const existing = db.prepare('SELECT id FROM contractor_records WHERE id = ?').get(params.recordId) as { id: string } | undefined;
  if (!existing) throw new Error('Contractor record not found');

  const cleanWallet = params.walletAddress !== undefined ? params.walletAddress.trim() || null : undefined;
  const cleanNetwork = params.walletNetwork !== undefined ? params.walletNetwork.trim().toLowerCase() || null : undefined;
  if (cleanWallet && cleanNetwork && !validateAddressForNetwork(cleanWallet, cleanNetwork)) {
    throw new Error(`Invalid wallet address format for ${cleanNetwork}`);
  }

  db.prepare(`
    UPDATE contractor_records
    SET contractor_email = COALESCE(?, contractor_email),
        payout_method = COALESCE(?, payout_method),
        wallet_address = COALESCE(?, wallet_address),
        wallet_network = COALESCE(?, wallet_network),
        tax_id_status = COALESCE(?, tax_id_status),
        expense_category = COALESCE(?, expense_category),
        notes_info = COALESCE(?, notes_info),
        vault_file_id = COALESCE(?, vault_file_id)
    WHERE id = ?
  `).run(
    params.contractorEmail !== undefined ? params.contractorEmail.trim() || null : null,
    params.payoutMethod ?? null,
    cleanWallet ?? null,
    cleanNetwork ?? null,
    params.taxIdStatus !== undefined ? params.taxIdStatus.trim() || null : null,
    params.expenseCategory !== undefined ? params.expenseCategory.trim() || null : null,
    params.notesInfo !== undefined ? params.notesInfo.trim() || null : null,
    params.vaultFileId !== undefined ? params.vaultFileId.trim() || null : null,
    params.recordId
  );

  recordAudit({
    actor: params.actor,
    action: 'CONTRACTOR_INFO_UPDATED',
    entityType: 'contractor_record',
    entityId: params.recordId,
    evidenceCategory: 'security_control',
    detail: { walletNetwork: cleanNetwork, taxIdStatus: params.taxIdStatus, expenseCategory: params.expenseCategory },
  });

  return db.prepare('SELECT * FROM contractor_records WHERE id = ?').get(params.recordId);
}

export function stageContractorDraftWithdrawal(params: {
  recordId: string;
  accountId: string;
  destinationId: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const rec = db.prepare('SELECT * FROM contractor_records WHERE id = ?').get(params.recordId) as {
    id: string;
    contractor_name: string;
    reference_code: string;
    currency: string;
    amount_decimal: string;
    status: string;
    transfer_id: string | null;
  } | undefined;
  if (!rec) throw new Error('Contractor record not found');
  if (rec.transfer_id) throw new Error('Bank draft already staged for this contractor record');

  const transfer = createDraftWithdrawal({
    accountId: params.accountId,
    destinationId: params.destinationId,
    amountDecimal: rec.amount_decimal,
    actor: params.actor,
  }) as { id: string };

  db.prepare("UPDATE contractor_records SET status = 'draft_staged', transfer_id = ? WHERE id = ?").run(transfer.id, rec.id);

  recordAudit({
    actor: params.actor,
    action: 'CONTRACTOR_PAYOUT_DRAFT_STAGED',
    entityType: 'contractor_record',
    entityId: rec.id,
    evidenceCategory: 'provider_submission',
    detail: { transferId: transfer.id, contractorName: rec.contractor_name, referenceCode: rec.reference_code },
  });

  createNotification({
    category: 'contractor',
    severity: 'info',
    title: `Contractor Payout Draft Staged`,
    message: `${rec.amount_decimal} ${rec.currency} staged for ${rec.contractor_name} (${rec.reference_code}). Authorize in Banking & Cash-Out.`,
    relatedId: transfer.id,
  });

  return {
    contractorRecord: db.prepare('SELECT * FROM contractor_records WHERE id = ?').get(rec.id),
    transfer,
  };
}

// Spend Any: Pay any contractor bill or general recipient using ANY fiat, U7D, stablecoin, or crypto custody account
export function executeSpendAnyPayout(params: {
  recordId?: string;
  sourceAccountId: string;
  recipientLabel?: string;
  targetCurrency?: string;
  targetAmountDecimal?: string;
  destinationWalletAddress?: string;
  destinationNetwork?: string;
  note?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();

  const srcAcc = db.prepare('SELECT * FROM accounts WHERE id = ? AND kind != ?').get(params.sourceAccountId, 'system_contra') as {
    id: string;
    code: string;
    name: string;
    kind: string;
    currency: string;
    decimals: number;
    available_minor: string;
  } | undefined;
  if (!srcAcc) throw new Error('Source spend account not found');

  let contractor: {
    id: string;
    contractor_name: string;
    reference_code: string;
    currency: string;
    amount_decimal: string;
    status: string;
    wallet_address: string | null;
    wallet_network: string | null;
  } | undefined;

  if (params.recordId) {
    contractor = db.prepare('SELECT * FROM contractor_records WHERE id = ?').get(params.recordId) as typeof contractor;
    if (!contractor) throw new Error('Contractor record not found');
    if (contractor.status === 'settled_spend_any') {
      throw new Error('This contractor bill has already been settled via Spend Any');
    }
  }

  const targetCcy = (contractor?.currency || params.targetCurrency || srcAcc.currency).trim().toUpperCase();
  const targetAmtStr = contractor?.amount_decimal || params.targetAmountDecimal || '';
  const targetAmtNum = Number(targetAmtStr);
  if (!Number.isFinite(targetAmtNum) || targetAmtNum <= 0) {
    throw new Error('Spend amount must be greater than zero');
  }

  const walletDest = (params.destinationWalletAddress || contractor?.wallet_address || '').trim() || null;
  const walletNet = (params.destinationNetwork || contractor?.wallet_network || '').trim().toLowerCase() || null;
  if (walletDest && walletNet && !validateAddressForNetwork(walletDest, walletNet)) {
    throw new Error(`Recipient wallet address invalid for ${walletNet}`);
  }

  let conversionRate = '1';
  let spendSourceDecimal = targetAmtNum.toFixed(srcAcc.decimals);
  if (srcAcc.currency !== targetCcy) {
    // Resolve target -> source rate (how many source units equal 1 target unit)
    const targetToSource = resolveRate(targetCcy, srcAcc.currency);
    if (!targetToSource.rateDecimal || targetToSource.freshness === 'unavailable') {
      throw new Error(`No live rate available to convert ${srcAcc.currency} to ${targetCcy}. Refresh prices first.`);
    }
    conversionRate = targetToSource.rateDecimal;
    const rawSpend = targetAmtNum * Number(targetToSource.rateDecimal);
    spendSourceDecimal = rawSpend.toFixed(srcAcc.decimals);
  }

  const spendMinor = decimalToMinor(spendSourceDecimal, srcAcc.decimals);
  if (spendMinor <= 0n) {
    throw new Error('Calculated source spend amount is zero; increase spend amount');
  }
  if (BigInt(srcAcc.available_minor) < spendMinor) {
    throw new Error(
      `Insufficient ${srcAcc.currency} available (${minorToDecimal(srcAcc.available_minor, srcAcc.decimals)} ${srcAcc.currency} available, need ${spendSourceDecimal} ${srcAcc.currency})`
    );
  }

  const sysContra = `sys-${srcAcc.currency.toLowerCase()}`;
  const ref = contractor ? `SPEND-${contractor.reference_code}` : `SPEND-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const label = contractor ? contractor.contractor_name : (params.recipientLabel || walletDest || 'External Spend Recipient').trim();

  const txRes = postDoubleEntryTransaction({
    txType: 'spend_any_payout',
    reference: ref,
    description: `Spend Any payout: ${spendSourceDecimal} ${srcAcc.currency} for ${targetAmtNum} ${targetCcy} to ${label}${walletDest ? ` (${walletDest.slice(0, 12)}...)` : ''}`,
    status: 'settled',
    idempotencyKey: contractor ? `spend-ctr-${contractor.id}` : undefined,
    authorizedBy: params.actor,
    evidence: {
      spendMode: 'spend_any',
      contractorId: contractor?.id || null,
      recipient: label,
      sourceAccountId: srcAcc.id,
      sourceCurrency: srcAcc.currency,
      sourceAmountDecimal: spendSourceDecimal,
      targetCurrency: targetCcy,
      targetAmountDecimal: targetAmtStr,
      conversionRate,
      destinationWalletAddress: walletDest,
      destinationNetwork: walletNet,
      coinTrackerTag: srcAcc.kind === 'crypto_custody' ? 'payment' : 'fiat_spend',
      note: params.note || null,
    },
    postings: [
      { accountId: srcAcc.id, currency: srcAcc.currency, direction: 'debit', amountMinor: spendMinor, balanceBucket: 'available' },
      { accountId: sysContra, currency: srcAcc.currency, direction: 'credit', amountMinor: spendMinor, balanceBucket: 'available' },
    ],
  });

  if (contractor) {
    db.prepare(`
      UPDATE contractor_records
      SET status = 'settled_spend_any',
          payout_method = 'spend_any',
          paid_source_account_id = ?,
          paid_amount_decimal = ?,
          paid_currency = ?,
          ledger_tx_id = ?
      WHERE id = ?
    `).run(srcAcc.id, spendSourceDecimal, srcAcc.currency, txRes.txId, contractor.id);
  }

  recordAudit({
    actor: params.actor,
    action: 'SPEND_ANY_EXECUTED',
    entityType: contractor ? 'contractor_record' : 'ledger_transaction',
    entityId: contractor?.id || txRes.txId,
    evidenceCategory: 'provider_submission',
    detail: {
      txId: txRes.txId,
      sourceCurrency: srcAcc.currency,
      spendSourceDecimal,
      targetCurrency: targetCcy,
      targetAmountDecimal: targetAmtStr,
      recipient: label,
      walletDest,
    },
  });

  createNotification({
    category: 'spend',
    severity: 'success',
    title: `Spend Any Settled (${srcAcc.currency})`,
    message: `Spent ${spendSourceDecimal} ${srcAcc.currency} (${targetAmtStr} ${targetCcy}) to ${label}. Ref: ${ref}.`,
    relatedId: txRes.txId,
  });

  return {
    txId: txRes.txId,
    sourceCurrency: srcAcc.currency,
    spendSourceDecimal,
    targetCurrency: targetCcy,
    targetAmountDecimal: targetAmtStr,
    conversionRate,
    contractorRecord: contractor ? db.prepare('SELECT * FROM contractor_records WHERE id = ?').get(contractor.id) : null,
  };
}

// CoinTracker Unified Bundle: All Wallets, All Non-Spam Assets, Accounts, Contractor Info & Tax Cost-Basis
export function buildCoinTrackerUnifiedBundle(reportingCurrency = 'USD') {
  const db = getDb();
  const principal = db.prepare('SELECT reporting_currency FROM principal_config WHERE id = ?').get('principal-1') as {
    reporting_currency: string;
  } | undefined;
  const reportCcy = (reportingCurrency || principal?.reporting_currency || 'USD').toUpperCase();

  const wallets = db.prepare('SELECT * FROM wallets ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
  const assets = db.prepare('SELECT * FROM assets WHERE is_spam = 0 ORDER BY symbol ASC').all() as Array<Record<string, unknown>>;
  const accountsRaw = db.prepare("SELECT * FROM accounts WHERE kind != 'system_contra' ORDER BY kind ASC, code ASC").all() as Array<{
    id: string;
    code: string;
    name: string;
    kind: string;
    currency: string;
    decimals: number;
    available_minor: string;
    reserved_minor: string;
  }>;

  const accounts = accountsRaw.map((a) => ({
    id: a.id,
    code: a.code,
    name: a.name,
    kind: a.kind,
    currency: a.currency,
    available: minorToDecimal(a.available_minor, a.decimals),
    reserved: minorToDecimal(a.reserved_minor, a.decimals),
  }));

  const contractors = db.prepare('SELECT * FROM contractor_records ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
  const vaultFiles = db
    .prepare('SELECT id, original_name, relative_path, detected_category, wallet_addresses_json, currencies_json, created_at FROM vault_files ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;

  const analytics = computePortfolioAnalytics(reportCcy);

  // Also include contractor wallets not yet registered in main wallets table
  const trackedAddresses = new Set(wallets.map((w) => `${String(w.network).toLowerCase()}:${String(w.address).toLowerCase()}`));
  const contractorWallets = contractors
    .filter((c) => Boolean(c.wallet_address))
    .map((c) => ({
      contractorId: c.id,
      contractorName: c.contractor_name,
      address: String(c.wallet_address),
      network: String(c.wallet_network || 'ethereum'),
      trackedInMainRegistry: trackedAddresses.has(`${String(c.wallet_network || 'ethereum').toLowerCase()}:${String(c.wallet_address).toLowerCase()}`),
    }));

  return {
    generatedAt: new Date().toISOString(),
    reportingCurrency: reportCcy,
    summary: {
      registeredWallets: wallets.length,
      discoveredOnChainAssets: assets.length,
      custodyAndFiatAccounts: accounts.length,
      contractorsWithWalletInfo: contractorWallets.length,
      totalContractors: contractors.length,
      vaultFilesCount: vaultFiles.length,
      totalEstimatedValueReporting: analytics.totalEstimatedValue,
    },
    wallets,
    assets,
    accounts,
    contractors,
    contractorWallets,
    vaultFiles,
    taxAndCostBasis: analytics.performance,
  };
}

export function buildCoinTrackerCsvExport(): string {
  const db = getDb();
  const header = 'Date,Received Quantity,Received Currency,Sent Quantity,Sent Currency,Fee Amount,Fee Currency,Tag';
  const lines: string[] = [header];

  const trades = db
    .prepare("SELECT * FROM trades WHERE status IN ('settled', 'filled', 'partially_filled') ORDER BY created_at ASC")
    .all() as Array<{
      kind: string;
      source_currency: string;
      dest_currency: string;
      filled_source_minor: string;
      filled_dest_minor: string;
      source_amount_minor: string;
      dest_amount_minor: string;
      fee_minor: string;
      created_at: string;
    }>;

  const accRows = db.prepare('SELECT currency, decimals FROM accounts').all() as Array<{ currency: string; decimals: number }>;
  const decMap = new Map(accRows.map((a) => [a.currency, a.decimals]));

  for (const t of trades) {
    const srcDec = decMap.get(t.source_currency) ?? 2;
    const dstDec = decMap.get(t.dest_currency) ?? 2;
    const sentAmt = minorToDecimal(t.filled_source_minor || t.source_amount_minor, srcDec);
    const recvAmt = minorToDecimal(t.filled_dest_minor || t.dest_amount_minor, dstDec);
    const feeAmt = minorToDecimal(t.fee_minor || '0', srcDec);
    const dateFmt = t.created_at.replace('T', ' ').slice(0, 19);
    lines.push(`${dateFmt},${recvAmt},${t.dest_currency},${sentAmt},${t.source_currency},${feeAmt},${t.source_currency},trade`);
  }

  const spendTxs = db
    .prepare("SELECT created_at, evidence_json FROM ledger_transactions WHERE tx_type = 'spend_any_payout' ORDER BY created_at ASC")
    .all() as Array<{ created_at: string; evidence_json: string }>;

  for (const s of spendTxs) {
    try {
      const ev = JSON.parse(s.evidence_json) as {
        sourceCurrency?: string;
        sourceAmountDecimal?: string;
        coinTrackerTag?: string;
      };
      if (ev.sourceCurrency && ev.sourceAmountDecimal) {
        const dateFmt = s.created_at.replace('T', ' ').slice(0, 19);
        lines.push(`${dateFmt},,,${ev.sourceAmountDecimal},${ev.sourceCurrency},0,,${ev.coinTrackerTag || 'payment'}`);
      }
    } catch {
      // Ignore malformed evidence
    }
  }

  return lines.join('\n');
}

// Integrate wallets & contractor info from CoinTracker JSON/CSV or across all Folder Vault files
export function importWalletsAndContractorInfo(params: {
  wallets?: Array<{ label?: string; address: string; network?: string; walletType?: 'watch_only' | 'authorized_signing' | 'custodial' | 'external_provider' }>;
  csvOrText?: string;
  scanVault?: boolean;
  includeContractors?: boolean;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();

  const candidates: Array<{ label: string; address: string; network: string; walletType: 'watch_only' | 'external_provider' }> = [];

  if (Array.isArray(params.wallets)) {
    for (const w of params.wallets) {
      if (w?.address) {
        candidates.push({
          label: (w.label || `CoinTracker ${w.network || 'ethereum'} Wallet`).trim(),
          address: w.address.trim(),
          network: (w.network || (w.address.startsWith('bc1') ? 'bitcoin' : w.address.startsWith('0x') ? 'ethereum' : 'solana')).toLowerCase(),
          walletType: w.walletType === 'watch_only' ? 'watch_only' : 'external_provider',
        });
      }
    }
  }

  const extractAddressesFromBlob = (text: string, sourceLabel: string) => {
    const evms = text.match(/\b0x[a-fA-F0-9]{40}\b/g) || [];
    for (const addr of evms) {
      candidates.push({ label: `${sourceLabel} (EVM)`, address: addr, network: 'ethereum', walletType: 'external_provider' });
    }
    const btcs = text.match(/\bbc1[a-zA-HJ-NP-Z0-9]{25,59}\b/g) || [];
    for (const addr of btcs) {
      candidates.push({ label: `${sourceLabel} (BTC)`, address: addr, network: 'bitcoin', walletType: 'external_provider' });
    }
  };

  if (params.csvOrText && params.csvOrText.trim()) {
    extractAddressesFromBlob(params.csvOrText, 'CoinTracker Import');
  }

  if (params.scanVault) {
    const vaultRows = db.prepare('SELECT id, original_name, wallet_addresses_json, text_preview FROM vault_files').all() as Array<{
      id: string;
      original_name: string;
      wallet_addresses_json: string;
      text_preview: string | null;
    }>;
    for (const vf of vaultRows) {
      try {
        const parsedAddrs = JSON.parse(vf.wallet_addresses_json || '[]') as Array<{ address: string; network: string }>;
        for (const pa of parsedAddrs) {
          candidates.push({
            label: `Vault: ${vf.original_name}`,
            address: pa.address,
            network: pa.network || 'ethereum',
            walletType: 'watch_only',
          });
        }
      } catch {
        // ignore
      }
      if (vf.text_preview) {
        extractAddressesFromBlob(vf.text_preview, `Vault: ${vf.original_name}`);
      }
    }
  }

  if (params.includeContractors !== false) {
    const ctrs = db
      .prepare('SELECT contractor_name, wallet_address, wallet_network FROM contractor_records WHERE wallet_address IS NOT NULL')
      .all() as Array<{ contractor_name: string; wallet_address: string; wallet_network: string | null }>;
    for (const c of ctrs) {
      candidates.push({
        label: `Contractor: ${c.contractor_name}`,
        address: c.wallet_address,
        network: (c.wallet_network || 'ethereum').toLowerCase(),
        walletType: 'external_provider',
      });
    }
  }

  const existingRows = db.prepare('SELECT address, network FROM wallets').all() as Array<{ address: string; network: string }>;
  const existingSet = new Set(existingRows.map((e) => `${e.network.toLowerCase()}:${e.address.toLowerCase()}`));

  let importedCount = 0;
  let skippedDuplicate = 0;
  const imported: Array<{ id: string; address: string; network: string; label: string }> = [];

  for (const cand of candidates) {
    const key = `${cand.network}:${cand.address.toLowerCase()}`;
    if (existingSet.has(key)) {
      skippedDuplicate++;
      continue;
    }
    try {
      const reg = registerWallet({
        label: cand.label,
        address: cand.address,
        network: cand.network,
        walletType: cand.walletType,
        registrationSource: 'cointracker_integration',
        actor: params.actor,
      });
      existingSet.add(key);
      importedCount++;
      imported.push({ id: reg.id, address: reg.address, network: reg.network, label: reg.label });
    } catch {
      // Skip invalid format matches
    }
  }

  recordAudit({
    actor: params.actor,
    action: 'COINTRACKER_WALLETS_INTEGRATED',
    entityType: 'wallet_batch',
    entityId: `ct-${Date.now()}`,
    evidenceCategory: 'blockchain_observation',
    detail: { importedCount, skippedDuplicate, scannedVault: Boolean(params.scanVault) },
  });

  return { importedCount, skippedDuplicate, imported };
}

// OpenAPI 3.1 Schema for ChatGPT Custom GPT Actions, CoinTracker Bridges, Claude MCP, and Contractor Automation
export function buildUnified7OpenApiSchema(baseUrl: string) {
  const cleanServer = baseUrl.replace(/\/+$/, '');
  return {
    openapi: '3.1.0',
    info: {
      title: 'UNIFIED7 Sovereign Plugin & GPT Actions Gateway',
      version: '1.1.0',
      description:
        'Scoped bi-directional gateway for ChatGPT Custom GPT Actions, CoinTracker wallet/tax integrations, AI agents, and contractor payroll systems. Live cash-outs and Spend Any settlements remain gated by Principal authorization.',
    },
    servers: [{ url: cleanServer }],
    components: {
      securitySchemes: {
        PluginBearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Provide a scoped UNIFIED7 Plugin API Key (u7p_...) via Authorization: Bearer <key>',
        },
      },
    },
    security: [{ PluginBearerAuth: [] }],
    paths: {
      '/api/plugin-gateway/capabilities': {
        get: {
          operationId: 'getPluginCapabilities',
          summary: 'Inspect active API key scopes and available UNIFIED7 gateway operations',
          responses: {
            '200': { description: 'Active scopes and capabilities returned' },
          },
        },
      },
      '/api/plugin-gateway/portfolio': {
        get: {
          operationId: 'getPortfolioSummary',
          summary: 'Read multi-currency account balances and reporting valuation (requires portfolio:read)',
          parameters: [
            {
              name: 'currency',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'CAD' },
            },
          ],
          responses: {
            '200': { description: 'Portfolio summary and account balances' },
          },
        },
      },
      '/api/plugin-gateway/cointracker-sync': {
        get: {
          operationId: 'getCoinTrackerUnifiedWalletsAndInfo',
          summary: 'Read ALL wallets, on-chain assets, accounts, contractor wallet info, and cost-basis tax lots for CoinTracker sync (requires wallets:read)',
          parameters: [
            {
              name: 'currency',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'USD' },
            },
          ],
          responses: {
            '200': { description: 'Complete CoinTracker wallet, asset, contractor, and tax bundle' },
          },
        },
      },
      '/api/plugin-gateway/wallets-sync': {
        post: {
          operationId: 'syncWalletsFromCoinTrackerOrAgent',
          summary: 'Integrate external wallets from CoinTracker or AI agent payloads into UNIFIED7 (requires wallets:write)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    scanVault: { type: 'boolean', example: true },
                    wallets: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['address'],
                        properties: {
                          label: { type: 'string', example: 'CoinTracker Hardware Wallet' },
                          address: { type: 'string', example: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' },
                          network: { type: 'string', example: 'ethereum' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Wallets integrated into UNIFIED7' },
          },
        },
      },
      '/api/plugin-gateway/quote': {
        post: {
          operationId: 'createFxOrTradeQuote',
          summary: 'Request a 60-second executable FX or crypto quote without executing funds (requires quotes:create)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['kind', 'sourceAccountId', 'destAccountId', 'sourceAmountDecimal'],
                  properties: {
                    kind: { type: 'string', enum: ['buy', 'sell', 'swap', 'fx'] },
                    sourceAccountId: { type: 'string', example: 'acc-cad' },
                    destAccountId: { type: 'string', example: 'acc-usd' },
                    sourceAmountDecimal: { type: 'string', example: '1000.00' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Executable quote created' },
          },
        },
      },
      '/api/plugin-gateway/contractor-bill': {
        post: {
          operationId: 'submitContractorPayable',
          summary: 'Submit a contractor invoice, wallet info, tax status, and vault notes for Principal review and Spend Any / bank payout (requires contractors:write)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['contractorName', 'referenceCode', 'currency', 'amountDecimal'],
                  properties: {
                    contractorName: { type: 'string', example: 'Acme Engineering LLC' },
                    contractorEmail: { type: 'string', example: 'billing@acme.example' },
                    referenceCode: { type: 'string', example: 'INV-2026-114' },
                    currency: { type: 'string', example: 'USD' },
                    amountDecimal: { type: 'string', example: '2450.00' },
                    dueDate: { type: 'string', example: '2026-12-05' },
                    payoutMethod: { type: 'string', enum: ['bank_fiat', 'crypto_wallet', 'spend_any'] },
                    walletAddress: { type: 'string', example: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' },
                    walletNetwork: { type: 'string', example: 'ethereum' },
                    taxIdStatus: { type: 'string', example: 'W-9 Verified' },
                    expenseCategory: { type: 'string', example: 'Engineering' },
                    notesInfo: { type: 'string', example: 'Monthly retainer + GPU cluster expenses' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Contractor bill and info queued for Principal review' },
          },
        },
      },
      '/api/plugin-gateway/vault-note': {
        post: {
          operationId: 'uploadStructuredVaultNote',
          summary: 'Store a structured document or note into the Folder & Info Vault with automatic categorization (requires vault:write)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['filename', 'content'],
                  properties: {
                    filename: { type: 'string', example: 'chatgpt-treasury-brief.md' },
                    folder: { type: 'string', example: 'ai-briefs' },
                    content: { type: 'string', example: '# Weekly Treasury Summary\n...' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Document stored and categorized in Folder & Info Vault' },
          },
        },
      },
    },
  };
}
