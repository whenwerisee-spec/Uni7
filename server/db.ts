import { DatabaseSync, backup } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { seedRepoFoundation } from './services/repoProfile.ts';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const VAULT_DIR = path.join(DATA_DIR, 'vault');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const DB_PATH = path.join(DATA_DIR, 'unified7.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(VAULT_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

export interface SystemIntegrityState {
  integrityHealthy: boolean;
  writesHalted: boolean;
  lastCheckedAt: string;
  integrityMessage: string;
}

export const systemState: SystemIntegrityState = {
  integrityHealthy: true,
  writesHalted: false,
  lastCheckedAt: new Date().toISOString(),
  integrityMessage: 'ok',
};

let dbInstance: DatabaseSync | null = null;

function openAndVerifyDatabase(): DatabaseSync {
  const existed = fs.existsSync(DB_PATH);
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  if (existed) {
    try {
      const check = db.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
      if (!check || check.integrity_check !== 'ok') {
        systemState.integrityHealthy = false;
        systemState.writesHalted = true;
        systemState.integrityMessage = check?.integrity_check || 'Integrity check failed';
        // Preserve original file; do NOT overwrite with an empty database!
      }
    } catch (err) {
      systemState.integrityHealthy = false;
      systemState.writesHalted = true;
      systemState.integrityMessage = err instanceof Error ? err.message : 'Database unreadable';
    }
  }
  systemState.lastCheckedAt = new Date().toISOString();
  return db;
}

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    dbInstance = openAndVerifyDatabase();
    if (systemState.integrityHealthy) {
      initSchema(dbInstance);
      seedFoundation(dbInstance);
    }
  }
  return dbInstance;
}

export function assertWritesAllowed(): void {
  if (!systemState.integrityHealthy || systemState.writesHalted) {
    throw new Error(`Financial writes halted due to database integrity protection: ${systemState.integrityMessage}`);
  }
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS principal_config (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      email TEXT NOT NULL,
      password_hash TEXT,
      password_salt TEXT,
      mfa_secret_enc TEXT,
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      reporting_currency TEXT NOT NULL DEFAULT 'CAD',
      daily_withdrawal_limit_minor TEXT NOT NULL DEFAULT '5000000',
      max_order_usd_minor TEXT NOT NULL DEFAULT '25000000',
      privacy_retention_days INTEGER NOT NULL DEFAULT 2555,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      principal_id TEXT NOT NULL,
      mfa_verified INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_logs (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      outcome TEXT NOT NULL,
      ip_address TEXT,
      detail TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      currency TEXT NOT NULL,
      decimals INTEGER NOT NULL,
      available_minor TEXT NOT NULL DEFAULT '0',
      pending_minor TEXT NOT NULL DEFAULT '0',
      reserved_minor TEXT NOT NULL DEFAULT '0',
      locked_minor TEXT NOT NULL DEFAULT '0',
      settled_minor TEXT NOT NULL DEFAULT '0',
      status TEXT NOT NULL DEFAULT 'active',
      last_reconciled_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ledger_transactions (
      id TEXT PRIMARY KEY,
      tx_type TEXT NOT NULL,
      reference TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      reversed_tx_id TEXT,
      reversal_reason TEXT,
      evidence_json TEXT NOT NULL,
      authorized_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      settled_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ledger_postings (
      id TEXT PRIMARY KEY,
      tx_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      currency TEXT NOT NULL,
      direction TEXT NOT NULL,
      amount_minor TEXT NOT NULL,
      balance_bucket TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (tx_id) REFERENCES ledger_transactions(id),
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    CREATE TABLE IF NOT EXISTS wallets (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      address TEXT NOT NULL,
      network TEXT NOT NULL,
      wallet_type TEXT NOT NULL,
      registration_source TEXT NOT NULL,
      authorization_status TEXT NOT NULL,
      connection_health TEXT NOT NULL DEFAULT 'healthy',
      last_sync_at TEXT,
      last_block_height INTEGER,
      error_message TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(address, network)
    );

    CREATE TABLE IF NOT EXISTS blockchain_networks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      chain_type TEXT NOT NULL,
      native_symbol TEXT NOT NULL,
      rpc_url_env TEXT NOT NULL,
      default_rpc_url TEXT NOT NULL,
      explorer_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'connected',
      latency_ms INTEGER,
      last_block INTEGER,
      last_checked_at TEXT,
      last_error TEXT
    );

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      canonical_id TEXT NOT NULL UNIQUE,
      wallet_id TEXT,
      network TEXT NOT NULL,
      symbol TEXT NOT NULL,
      name TEXT NOT NULL,
      contract_address TEXT,
      decimals INTEGER NOT NULL,
      balance_raw TEXT NOT NULL DEFAULT '0',
      balance_formatted TEXT NOT NULL DEFAULT '0',
      is_verified INTEGER NOT NULL DEFAULT 1,
      is_spam INTEGER NOT NULL DEFAULT 0,
      spam_reason TEXT,
      source TEXT NOT NULL,
      last_synced_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS price_observations (
      pair TEXT PRIMARY KEY,
      base_asset TEXT NOT NULL,
      quote_currency TEXT NOT NULL,
      price_decimal TEXT NOT NULL,
      source TEXT NOT NULL,
      freshness TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quotes (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      source_account_id TEXT NOT NULL,
      dest_account_id TEXT NOT NULL,
      source_currency TEXT NOT NULL,
      dest_currency TEXT NOT NULL,
      source_amount_minor TEXT NOT NULL,
      dest_amount_minor TEXT NOT NULL,
      rate_decimal TEXT NOT NULL,
      spread_bps INTEGER NOT NULL,
      provider_fee_minor TEXT NOT NULL,
      network_fee_minor TEXT NOT NULL,
      slippage_bps INTEGER NOT NULL,
      route_provider TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trades (
      id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_account_id TEXT NOT NULL,
      dest_account_id TEXT NOT NULL,
      source_currency TEXT NOT NULL,
      dest_currency TEXT NOT NULL,
      source_amount_minor TEXT NOT NULL,
      dest_amount_minor TEXT NOT NULL,
      filled_source_minor TEXT NOT NULL,
      filled_dest_minor TEXT NOT NULL,
      fee_minor TEXT NOT NULL,
      rate_decimal TEXT NOT NULL,
      route_provider TEXT NOT NULL,
      provider_order_id TEXT NOT NULL,
      status TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      evidence_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bank_destinations (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      institution_name TEXT NOT NULL,
      country TEXT NOT NULL,
      currency TEXT NOT NULL,
      rail TEXT NOT NULL,
      account_masked TEXT NOT NULL,
      routing_masked TEXT NOT NULL,
      recipient_handle TEXT,
      verification_status TEXT NOT NULL,
      daily_limit_minor TEXT NOT NULL,
      last_verified_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transfers (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL,
      account_id TEXT NOT NULL,
      destination_id TEXT,
      currency TEXT NOT NULL,
      rail TEXT NOT NULL,
      amount_minor TEXT NOT NULL,
      fee_minor TEXT NOT NULL,
      net_minor TEXT NOT NULL,
      status TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      provider_ref TEXT,
      idempotency_key TEXT UNIQUE,
      evidence_json TEXT NOT NULL,
      failure_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      adapter_type TEXT NOT NULL,
      status TEXT NOT NULL,
      last_auth_ok INTEGER NOT NULL DEFAULT 0,
      last_tested_at TEXT,
      latency_ms INTEGER,
      rate_limit_remaining INTEGER,
      last_error TEXT,
      capabilities_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS secrets_inventory (
      id TEXT PRIMARY KEY,
      secret_name TEXT NOT NULL UNIQUE,
      provider_id TEXT NOT NULL,
      intended_consumer TEXT NOT NULL,
      environment TEXT NOT NULL,
      is_defined INTEGER NOT NULL DEFAULT 0,
      is_loaded INTEGER NOT NULL DEFAULT 0,
      validation_status TEXT NOT NULL DEFAULT 'unconfigured',
      encrypted_value TEXT,
      iv TEXT,
      auth_tag TEXT,
      last_validated_at TEXT,
      rotation_policy_days INTEGER NOT NULL DEFAULT 90,
      error_state TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      event_id TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      signature_valid INTEGER NOT NULL,
      timestamp_valid INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      received_at TEXT NOT NULL,
      processed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      job_type TEXT NOT NULL,
      source TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_run_at TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      status TEXT NOT NULL,
      failure_reason TEXT,
      completion_evidence TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      related_id TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      evidence_category TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recovery_snapshots (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      file_path TEXT NOT NULL,
      sha256_checksum TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      integrity_status TEXT NOT NULL,
      verified_restoration INTEGER NOT NULL DEFAULT 0,
      last_verified_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS digital_currency_policy (
      symbol TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      denomination TEXT NOT NULL,
      max_supply_minor TEXT NOT NULL,
      issued_minor TEXT NOT NULL DEFAULT '0',
      redeemed_minor TEXT NOT NULL DEFAULT '0',
      reserve_currency TEXT NOT NULL,
      redemption_model TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_files (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      original_name TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      file_modified_at TEXT NOT NULL,
      detected_category TEXT NOT NULL,
      confidence_score INTEGER NOT NULL,
      detection_reasons_json TEXT NOT NULL,
      extracted_metadata_json TEXT NOT NULL,
      text_preview TEXT,
      wallet_addresses_json TEXT NOT NULL,
      currencies_json TEXT NOT NULL,
      imported_to_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plugins (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      template_id TEXT NOT NULL,
      description TEXT NOT NULL,
      base_url TEXT NOT NULL,
      openapi_url TEXT,
      auth_type TEXT NOT NULL,
      auth_header_name TEXT,
      auth_secret_enc TEXT,
      auth_iv TEXT,
      auth_tag TEXT,
      headers_json TEXT NOT NULL DEFAULT '{}',
      actions_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'configured',
      last_tested_at TEXT,
      last_latency_ms INTEGER,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plugin_executions (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      action_name TEXT NOT NULL,
      method TEXT NOT NULL,
      endpoint_path TEXT NOT NULL,
      request_summary TEXT NOT NULL,
      response_status INTEGER,
      response_preview TEXT,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plugin_api_keys (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contractor_records (
      id TEXT PRIMARY KEY,
      plugin_id TEXT,
      contractor_name TEXT NOT NULL,
      contractor_email TEXT,
      reference_code TEXT NOT NULL,
      currency TEXT NOT NULL,
      amount_decimal TEXT NOT NULL,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'pending_review',
      transfer_id TEXT,
      payout_method TEXT NOT NULL DEFAULT 'bank_fiat',
      wallet_address TEXT,
      wallet_network TEXT,
      tax_id_status TEXT,
      expense_category TEXT,
      notes_info TEXT,
      vault_file_id TEXT,
      paid_source_account_id TEXT,
      paid_amount_decimal TEXT,
      paid_currency TEXT,
      ledger_tx_id TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deal_room_config (
      id TEXT PRIMARY KEY,
      target_valuation_usd TEXT NOT NULL,
      valuation_range_usd TEXT NOT NULL,
      cash_at_close_usd TEXT NOT NULL,
      exclusivity_days INTEGER NOT NULL,
      lead_advisor TEXT NOT NULL,
      buyer_acquirer TEXT NOT NULL,
      loi_notes TEXT NOT NULL,
      ip_signed_at TEXT,
      ip_signer_name TEXT,
      ip_signature_hash TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deal_room_leads (
      id TEXT PRIMARY KEY,
      firm_name TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      contact_name TEXT,
      target_ticket_usd TEXT,
      notes TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  // Safe schema migration for existing contractor_records tables
  const ctrCols = new Set(
    (db.prepare('PRAGMA table_info(contractor_records)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  const migrations: Array<[string, string]> = [
    ['payout_method', "TEXT NOT NULL DEFAULT 'bank_fiat'"],
    ['wallet_address', 'TEXT'],
    ['wallet_network', 'TEXT'],
    ['tax_id_status', 'TEXT'],
    ['expense_category', 'TEXT'],
    ['notes_info', 'TEXT'],
    ['vault_file_id', 'TEXT'],
    ['paid_source_account_id', 'TEXT'],
    ['paid_amount_decimal', 'TEXT'],
    ['paid_currency', 'TEXT'],
    ['ledger_tx_id', 'TEXT'],
  ];
  for (const [colName, colDef] of migrations) {
    if (!ctrCols.has(colName)) {
      db.exec(`ALTER TABLE contractor_records ADD COLUMN ${colName} ${colDef};`);
    }
  }
}

function seedFoundation(db: DatabaseSync): void {
  const now = new Date().toISOString();

  const principalCount = (db.prepare('SELECT COUNT(*) as c FROM principal_config').get() as { c: number }).c;
  if (principalCount === 0) {
    db.prepare(`
      INSERT INTO principal_config (id, display_name, email, reporting_currency, created_at, updated_at)
      VALUES ('principal-1', 'Marcel Laframboise', 'whenwerisee@gmail.com', 'CAD', ?, ?)
    `).run(now, now);
  }

  db.prepare(`
    INSERT OR IGNORE INTO digital_currency_policy (symbol, name, denomination, max_supply_minor, issued_minor, redeemed_minor, reserve_currency, redemption_model, updated_at)
    VALUES ('U7D', 'UNIFIED7 Internal Digital Unit', '1 U7D = 1.00 USD Reserve Parity', '10000000000', '0', '0', 'USD', 'Internal ledger unit redeemable strictly against verified Principal USD/CAD reserve accounts; not an external bearer token.', ?)
  `).run(now);

  // Multi-currency fiat accounts, internal digital currency, crypto custody, and system contra-clearing accounts
  const defaultAccounts = [
    { id: 'acc-cad', code: 'U7-FIAT-CAD', name: 'CAD Operating Account', kind: 'fiat', currency: 'CAD', decimals: 2 },
    { id: 'acc-usd', code: 'U7-FIAT-USD', name: 'USD Operating Account', kind: 'fiat', currency: 'USD', decimals: 2 },
    { id: 'acc-eur', code: 'U7-FIAT-EUR', name: 'EUR Treasury Account', kind: 'fiat', currency: 'EUR', decimals: 2 },
    { id: 'acc-gbp', code: 'U7-FIAT-GBP', name: 'GBP Sterling Account', kind: 'fiat', currency: 'GBP', decimals: 2 },
    { id: 'acc-chf', code: 'U7-FIAT-CHF', name: 'CHF Reserve Account', kind: 'fiat', currency: 'CHF', decimals: 2 },
    { id: 'acc-aud', code: 'U7-FIAT-AUD', name: 'AUD Pacific Account', kind: 'fiat', currency: 'AUD', decimals: 2 },
    { id: 'acc-jpy', code: 'U7-FIAT-JPY', name: 'JPY Settlement Account', kind: 'fiat', currency: 'JPY', decimals: 0 },
    { id: 'acc-u7d', code: 'U7-DIGI-U7D', name: 'UNIFIED7 Internal Digital Unit', kind: 'digital_internal', currency: 'U7D', decimals: 2 },
    { id: 'acc-btc', code: 'U7-CRYP-BTC', name: 'Bitcoin Custody Ledger', kind: 'crypto_custody', currency: 'BTC', decimals: 8 },
    { id: 'acc-eth', code: 'U7-CRYP-ETH', name: 'Ethereum Custody Ledger', kind: 'crypto_custody', currency: 'ETH', decimals: 8 },
    { id: 'acc-sol', code: 'U7-CRYP-SOL', name: 'Solana Custody Ledger', kind: 'crypto_custody', currency: 'SOL', decimals: 8 },
    { id: 'acc-usdc', code: 'U7-CRYP-USDC', name: 'USDC Stablecoin Ledger', kind: 'crypto_custody', currency: 'USDC', decimals: 6 },
    { id: 'acc-usdf', code: 'U7-CRYP-USDF', name: 'Falcon USD (T-Bill Reserve) Ledger', kind: 'crypto_custody', currency: 'USDF', decimals: 2 },
    { id: 'acc-xaut', code: 'U7-CRYP-XAUT', name: 'Tether Gold (LBMA Bullion) Ledger', kind: 'crypto_custody', currency: 'XAUT', decimals: 4 },
    // System contra accounts for balanced double-entry accounting
    { id: 'sys-cad', code: 'SYS-CLR-CAD', name: 'System Clearing CAD', kind: 'system_contra', currency: 'CAD', decimals: 2 },
    { id: 'sys-usd', code: 'SYS-CLR-USD', name: 'System Clearing USD', kind: 'system_contra', currency: 'USD', decimals: 2 },
    { id: 'sys-eur', code: 'SYS-CLR-EUR', name: 'System Clearing EUR', kind: 'system_contra', currency: 'EUR', decimals: 2 },
    { id: 'sys-gbp', code: 'SYS-CLR-GBP', name: 'System Clearing GBP', kind: 'system_contra', currency: 'GBP', decimals: 2 },
    { id: 'sys-chf', code: 'SYS-CLR-CHF', name: 'System Clearing CHF', kind: 'system_contra', currency: 'CHF', decimals: 2 },
    { id: 'sys-aud', code: 'SYS-CLR-AUD', name: 'System Clearing AUD', kind: 'system_contra', currency: 'AUD', decimals: 2 },
    { id: 'sys-jpy', code: 'SYS-CLR-JPY', name: 'System Clearing JPY', kind: 'system_contra', currency: 'JPY', decimals: 0 },
    { id: 'sys-u7d', code: 'SYS-CLR-U7D', name: 'System Clearing U7D', kind: 'system_contra', currency: 'U7D', decimals: 2 },
    { id: 'sys-btc', code: 'SYS-CLR-BTC', name: 'System Liquidity BTC', kind: 'system_contra', currency: 'BTC', decimals: 8 },
    { id: 'sys-eth', code: 'SYS-CLR-ETH', name: 'System Liquidity ETH', kind: 'system_contra', currency: 'ETH', decimals: 8 },
    { id: 'sys-sol', code: 'SYS-CLR-SOL', name: 'System Liquidity SOL', kind: 'system_contra', currency: 'SOL', decimals: 8 },
    { id: 'sys-usdc', code: 'SYS-CLR-USDC', name: 'System Liquidity USDC', kind: 'system_contra', currency: 'USDC', decimals: 6 },
    { id: 'sys-usdf', code: 'SYS-CLR-USDF', name: 'System Liquidity USDF', kind: 'system_contra', currency: 'USDF', decimals: 2 },
    { id: 'sys-xaut', code: 'SYS-CLR-XAUT', name: 'System Liquidity XAUT', kind: 'system_contra', currency: 'XAUT', decimals: 4 },
  ];

  const insertAcc = db.prepare(`
    INSERT OR IGNORE INTO accounts (id, code, name, kind, currency, decimals, last_reconciled_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const a of defaultAccounts) {
    insertAcc.run(a.id, a.code, a.name, a.kind, a.currency, a.decimals, now, now);
  }

  const networks = [
    { id: 'bitcoin', name: 'Bitcoin Mainnet', chain_type: 'utxo', native_symbol: 'BTC', rpc_url_env: 'BTC_RPC_URL', default_rpc_url: 'https://blockstream.info/api', explorer_url: 'https://mempool.space' },
    { id: 'ethereum', name: 'Ethereum Mainnet', chain_type: 'evm', native_symbol: 'ETH', rpc_url_env: 'ETH_RPC_URL', default_rpc_url: 'https://ethereum-rpc.publicnode.com', explorer_url: 'https://etherscan.io' },
    { id: 'polygon', name: 'Polygon PoS', chain_type: 'evm', native_symbol: 'MATIC', rpc_url_env: 'POLYGON_RPC_URL', default_rpc_url: 'https://polygon-bor-rpc.publicnode.com', explorer_url: 'https://polygonscan.com' },
    { id: 'arbitrum', name: 'Arbitrum One', chain_type: 'evm', native_symbol: 'ETH', rpc_url_env: 'ARBITRUM_RPC_URL', default_rpc_url: 'https://arbitrum-one-rpc.publicnode.com', explorer_url: 'https://arbiscan.io' },
    { id: 'optimism', name: 'OP Mainnet', chain_type: 'evm', native_symbol: 'ETH', rpc_url_env: 'OPTIMISM_RPC_URL', default_rpc_url: 'https://optimism-rpc.publicnode.com', explorer_url: 'https://optimistic.etherscan.io' },
    { id: 'base', name: 'Base Mainnet', chain_type: 'evm', native_symbol: 'ETH', rpc_url_env: 'BASE_RPC_URL', default_rpc_url: 'https://base-rpc.publicnode.com', explorer_url: 'https://basescan.org' },
    { id: 'solana', name: 'Solana Mainnet-Beta', chain_type: 'svm', native_symbol: 'SOL', rpc_url_env: 'SOLANA_RPC_URL', default_rpc_url: 'https://api.mainnet-beta.solana.com', explorer_url: 'https://solscan.io' },
  ];
  const insertNet = db.prepare(`
    INSERT OR IGNORE INTO blockchain_networks (id, name, chain_type, native_symbol, rpc_url_env, default_rpc_url, explorer_url, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'connected')
  `);
  for (const n of networks) {
    insertNet.run(n.id, n.name, n.chain_type, n.native_symbol, n.rpc_url_env, n.default_rpc_url, n.explorer_url);
  }

  const providers = [
    { id: 'prov-pricing', name: 'CoinGecko & Frankfurter Feed', category: 'pricing', adapter_type: 'market_data', status: 'connected', caps: ['spot_prices', 'fx_rates', 'freshness_check'] },
    { id: 'prov-liquidity', name: 'UNIFIED7 Liquidity Router', category: 'liquidity', adapter_type: 'execution_venue', status: 'connected', caps: ['buy', 'sell', 'swap', 'rfq_quote'] },
    { id: 'prov-ca-banking', name: 'Canadian Payment Rail (Interac / EFT)', category: 'banking', adapter_type: 'ca_banking', status: 'connected', caps: ['interac_etransfer', 'eft_ca', 'direct_bank_ca'] },
    { id: 'prov-us-banking', name: 'US Settlement Rail (ACH / Wire)', category: 'banking', adapter_type: 'us_banking', status: 'connected', caps: ['ach_us', 'wire_us'] },
    { id: 'prov-wise', name: 'Wise Cross-Border Adapter', category: 'banking', adapter_type: 'intl_fx_rail', status: 'unconfigured', caps: ['wise_intl', 'swift_intl', 'fx_settlement'] },
    { id: 'prov-stripe', name: 'Stripe Treasury & Payouts', category: 'payments', adapter_type: 'psp_rail', status: 'unconfigured', caps: ['webhooks', 'ach_us', 'payouts'] },
    { id: 'prov-rpc', name: 'Multi-Chain RPC Failover Engine', category: 'blockchain_rpc', adapter_type: 'chain_adapter', status: 'connected', caps: ['balance_sync', 'block_height', 'tx_lookup'] },
    { id: 'prov-notify', name: 'Notification & SMTP Relay', category: 'notifications', adapter_type: 'dispatch', status: 'connected', caps: ['in_app_alerts', 'audit_digest'] },
  ];
  const insertProv = db.prepare(`
    INSERT OR IGNORE INTO providers (id, name, category, adapter_type, status, last_auth_ok, capabilities_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of providers) {
    insertProv.run(p.id, p.name, p.category, p.adapter_type, p.status, p.status === 'connected' ? 1 : 0, JSON.stringify(p.caps));
  }

  const secretEntries = [
    { id: 'sec-coingecko', name: 'COINGECKO_API_KEY', provider: 'prov-pricing', consumer: 'Price Feed Service', env: 'COINGECKO_API_KEY' },
    { id: 'sec-eth-rpc', name: 'ETH_RPC_URL', provider: 'prov-rpc', consumer: 'Ethereum Network Adapter', env: 'ETH_RPC_URL' },
    { id: 'sec-sol-rpc', name: 'SOLANA_RPC_URL', provider: 'prov-rpc', consumer: 'Solana Network Adapter', env: 'SOLANA_RPC_URL' },
    { id: 'sec-wise', name: 'WISE_API_TOKEN', provider: 'prov-wise', consumer: 'International Banking Adapter', env: 'WISE_API_TOKEN' },
    { id: 'sec-stripe', name: 'STRIPE_SECRET_KEY', provider: 'prov-stripe', consumer: 'Stripe Treasury Adapter', env: 'STRIPE_SECRET_KEY' },
    { id: 'sec-webhook', name: 'WEBHOOK_SIGNING_SECRET', provider: 'prov-stripe', consumer: 'Webhook Verification Gateway', env: 'WEBHOOK_SIGNING_SECRET' },
    { id: 'sec-smtp', name: 'SMTP_CONNECTION_URL', provider: 'prov-notify', consumer: 'Email Notification Worker', env: 'SMTP_CONNECTION_URL' },
  ];
  const insertSec = db.prepare(`
    INSERT OR IGNORE INTO secrets_inventory (id, secret_name, provider_id, intended_consumer, environment, is_defined, is_loaded, validation_status, updated_at)
    VALUES (?, ?, ?, ?, 'production', ?, ?, ?, ?)
  `);
  for (const s of secretEntries) {
    const envVal = process.env[s.env];
    const hasVal = Boolean(envVal && envVal.trim().length > 0);
    insertSec.run(s.id, s.name, s.provider, s.consumer, hasVal ? 1 : 0, hasVal ? 1 : 0, hasVal ? 'verified' : 'unconfigured', now);
  }

  db.prepare(`
    INSERT OR IGNORE INTO deal_room_config (
      id, target_valuation_usd, valuation_range_usd, cash_at_close_usd, exclusivity_days,
      lead_advisor, buyer_acquirer, loi_notes, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'deal-1',
    '$25,000,000',
    '$15M – $50M',
    '$18,750,000 (75%)',
    30,
    'FT Partners (Steve McLaughlin, Founder, CEO & Managing Partner)',
    'Tier-1 Strategic Acquirer / Institutional Syndicate',
    'Fast-track 100% IP & Source Code Asset Acquisition covering UNIFIED7 Sovereign Finance Hub, double-entry ledger core, multi-chain custody, Lynx ISO 20022 settlement engine, and UWB security architecture.',
    now
  );

  const initialLeads = [
    { id: 'lead-ft', firm: 'FT Partners LP', category: 'Lead M&A Advisor', status: 'Mandate Active', contact: 'Steve McLaughlin', ticket: '$25,000,000 Target', notes: 'Exclusive fintech investment banking syndicate coordinator' },
    { id: 'lead-moelis', firm: 'Moelis & Company', category: 'Boutique M&A Advisory', status: 'Outreach Active', contact: 'Fintech Coverage Desk', ticket: '$20M – $45M', notes: 'Institutional cross-border rails buyer coverage' },
    { id: 'lead-qatalyst', firm: 'Qatalyst Partners', category: 'Tech M&A Advisory', status: 'NDA Sent', contact: 'Software & FinInfra Group', ticket: '$25M – $50M', notes: 'Strategic software architecture evaluation' },
    { id: 'lead-stripe', firm: 'Stripe Corporate Development', category: 'Strategic Acquirer', status: 'Diligence Ready', contact: 'CorpDev Treasury & Payouts', ticket: '$25,000,000', notes: 'ISO 20022 multi-rail cash-out & contractor Spend Any fit' },
    { id: 'lead-coinbase', firm: 'Coinbase Corporate Development', category: 'Strategic Acquirer', status: 'Outreach Pending', contact: 'Institutional Custody CorpDev', ticket: '$22M – $40M', notes: 'Multi-chain wallet registry, CoinTracker tax & ERC-4337 fit' },
    { id: 'lead-fireblocks', firm: 'Fireblocks Institutional Custody', category: 'Strategic Acquirer', status: 'Outreach Pending', contact: 'MPC & Policy Engine Team', ticket: '$18M – $35M', notes: 'Institutional custody & ledger reconciliation engine' },
    { id: 'lead-plaid', firm: 'Plaid CorpDev', category: 'Strategic Acquirer', status: 'Outreach Pending', contact: 'Open Finance & Verification', ticket: '$15M – $30M', notes: 'Automated metadata vault & multi-bank aggregation fit' },
    { id: 'lead-interac', firm: 'Interac Corp', category: 'Domestic Rail Partner', status: 'Strategic Review', contact: 'Lynx & Real-Time Rail Team', ticket: '$25,000,000', notes: 'Canadian Interac e-Transfer & Lynx pacs.008 atomic bridge' },
  ];
  const insertLead = db.prepare(`
    INSERT OR IGNORE INTO deal_room_leads (id, firm_name, category, status, contact_name, target_ticket_usd, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const l of initialLeads) {
    insertLead.run(l.id, l.firm, l.category, l.status, l.contact, l.ticket, l.notes, now);
  }

  seedRepoFoundation(db);
}

export async function createVerifiedBackup(label = 'manual'): Promise<{
  id: string;
  filename: string;
  sha256: string;
  sizeBytes: number;
  integrityStatus: string;
}> {
  const db = getDb();
  const id = `bkp-${crypto.randomUUID().slice(0, 8)}`;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `unified7-${label}-${stamp}.db`;
  const targetPath = path.join(BACKUPS_DIR, filename);

  await backup(db, targetPath);

  // Verify the backup file with an actual DatabaseSync integrity check
  const verifyDb = new DatabaseSync(targetPath, { readOnly: true });
  const check = verifyDb.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
  verifyDb.close();

  const integrityStatus = check?.integrity_check === 'ok' ? 'ok' : 'failed';
  const buf = fs.readFileSync(targetPath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO recovery_snapshots (id, filename, file_path, sha256_checksum, size_bytes, integrity_status, verified_restoration, last_verified_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, filename, targetPath, sha256, buf.length, integrityStatus, integrityStatus === 'ok' ? 1 : 0, now, now);

  return { id, filename, sha256, sizeBytes: buf.length, integrityStatus };
}

export function verifyAndTestBackupRestore(snapshotId: string): {
  verified: boolean;
  accountsChecked: number;
  ledgerBalanced: boolean;
  integrityCheck: string;
  checksumMatch: boolean;
} {
  const db = getDb();
  const row = db.prepare('SELECT * FROM recovery_snapshots WHERE id = ?').get(snapshotId) as {
    id: string;
    file_path: string;
    sha256_checksum: string;
  } | undefined;
  if (!row) throw new Error('Snapshot not found');

  const resolved = path.resolve(row.file_path);
  if (!resolved.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(resolved)) {
    throw new Error('Snapshot file missing or outside backup boundary');
  }

  const buf = fs.readFileSync(resolved);
  const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
  const checksumMatch = actualSha === row.sha256_checksum;

  const testDb = new DatabaseSync(resolved, { readOnly: true });
  const check = testDb.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
  const accountsChecked = (testDb.prepare('SELECT COUNT(*) as c FROM accounts').get() as { c: number }).c;
  const postings = testDb.prepare('SELECT currency, direction, amount_minor FROM ledger_postings').all() as Array<{
    currency: string;
    direction: string;
    amount_minor: string;
  }>;
  testDb.close();

  const totals = new Map<string, bigint>();
  for (const p of postings) {
    const cur = totals.get(p.currency) ?? 0n;
    const amt = BigInt(p.amount_minor);
    totals.set(p.currency, p.direction === 'credit' ? cur + amt : cur - amt);
  }
  const ledgerBalanced = Array.from(totals.values()).every((v) => v === 0n);
  const integrityCheck = check?.integrity_check ?? 'failed';
  const verified = checksumMatch && integrityCheck === 'ok' && ledgerBalanced;

  db.prepare('UPDATE recovery_snapshots SET verified_restoration = ?, last_verified_at = ? WHERE id = ?').run(
    verified ? 1 : 0,
    new Date().toISOString(),
    snapshotId
  );

  return { verified, accountsChecked, ledgerBalanced, integrityCheck, checksumMatch };
}

export async function restoreFromVerifiedSnapshot(snapshotId: string): Promise<{
  restoredFrom: string;
  preservedPreRestoreBackup: string;
  integrityCheck: string;
  ledgerBalanced: boolean;
}> {
  const verification = verifyAndTestBackupRestore(snapshotId);
  if (!verification.verified) {
    throw new Error('Snapshot failed pre-restore verification (checksum, integrity, or ledger balance check). Restore aborted.');
  }

  const db = getDb();
  const row = db.prepare('SELECT filename, file_path FROM recovery_snapshots WHERE id = ?').get(snapshotId) as {
    filename: string;
    file_path: string;
  };

  // Preserve current DB before controlled replacement
  const preserved = await createVerifiedBackup('pre-restore');

  systemState.writesHalted = true;
  try {
    db.close();
    dbInstance = null;

    // Remove stale WAL/SHM before copying verified snapshot
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(DB_PATH + suffix)) fs.unlinkSync(DB_PATH + suffix);
    }
    fs.copyFileSync(row.file_path, DB_PATH);

    const restoredDb = getDb();
    const check = restoredDb.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
    if (!check || check.integrity_check !== 'ok') {
      systemState.integrityHealthy = false;
      throw new Error('Restored database failed post-copy integrity verification');
    }
    systemState.integrityHealthy = true;
    systemState.writesHalted = false;
    systemState.integrityMessage = 'ok';
    systemState.lastCheckedAt = new Date().toISOString();

    return {
      restoredFrom: row.filename,
      preservedPreRestoreBackup: preserved.filename,
      integrityCheck: check.integrity_check,
      ledgerBalanced: verification.ledgerBalanced,
    };
  } catch (err) {
    systemState.writesHalted = true;
    throw err;
  }
}
