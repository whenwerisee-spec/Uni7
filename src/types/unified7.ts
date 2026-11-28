export interface AuthStatus {
  claimed: boolean;
  envPasscodeActive: boolean;
  mfaEnabled: boolean;
  displayName: string;
  email: string;
  reportingCurrency: string;
  dailyWithdrawalLimitFormatted?: string;
  maxOrderUsdFormatted?: string;
  privacyRetentionDays?: number;
}

export interface PortfolioAnalyticsResponse {
  reportingCurrency: string;
  totalEstimatedValue: string;
  currencyExposure: {
    fiat: string;
    stablecoins: string;
    crypto: string;
    internalDigital: string;
  };
  allocation: Array<{
    label: string;
    currency: string;
    kind: string;
    valueReporting: number;
    valueFormatted: string;
    sharePct: string;
  }>;
  performance: {
    realizedGainLoss: string;
    unrealizedGainLoss: string;
    totalFeesPaid: string;
    costBasisPositions: Array<{
      asset: string;
      trackedQty: string;
      avgCostReporting: string;
      currentPriceReporting: string;
      unrealizedGainReporting: string;
    }>;
    taxEvents: Array<{
      tradeId: string;
      date: string;
      action: string;
      asset: string;
      quantity: string;
      proceedsReporting: string;
      costBasisReporting: string;
      realizedGainReporting: string;
    }>;
  };
}

export interface DigitalCurrencyPolicy {
  symbol: string;
  name: string;
  denomination: string;
  maxSupplyFormatted: string;
  totalIssuedFormatted: string;
  totalRedeemedFormatted: string;
  circulatingSupplyFormatted: string;
  accountBalanceFormatted: string;
  reserveCurrency: string;
  reserveAvailableFormatted: string;
  redemptionModel: string;
  updatedAt: string;
}

export interface AccountRecord {
  id: string;
  code: string;
  name: string;
  kind: 'fiat' | 'digital_internal' | 'crypto_custody';
  currency: string;
  decimals: number;
  availableFormatted: string;
  pendingFormatted: string;
  reservedFormatted: string;
  lockedFormatted: string;
  settledFormatted: string;
  status: string;
  lastReconciledAt: string;
  rateToReporting: string | null;
  rateFreshness: 'fresh' | 'stale' | 'unavailable';
  estimatedValueReporting: string | null;
}

export interface PriceObservation {
  pair: string;
  baseAsset: string;
  quoteCurrency: string;
  priceDecimal: string;
  source: string;
  freshness: 'fresh' | 'stale' | 'unavailable';
  observedAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  category: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  related_id: string | null;
  is_read: number;
  created_at: string;
}

export interface PortfolioResponse {
  reportingCurrency: string;
  principal: {
    displayName: string;
    email: string;
    mfaEnabled: boolean;
    dailyWithdrawalLimitFormatted: string;
  };
  summary: {
    totalPortfolioEstimated: string;
    settledFiatCashValue: string;
    internalDigitalValue: string;
    cryptoCustodyValue: string;
    externalWalletValue: string;
    valuationFreshness: string;
  };
  accounts: AccountRecord[];
  prices: PriceObservation[];
  notifications: NotificationItem[];
}

export interface WalletRecord {
  id: string;
  label: string;
  address: string;
  network: string;
  wallet_type: string;
  registration_source: string;
  authorization_status: string;
  connection_health: string;
  last_sync_at: string | null;
  last_block_height: number | null;
  error_message: string | null;
  created_at: string;
}

export interface NetworkRecord {
  id: string;
  name: string;
  chain_type: string;
  native_symbol: string;
  rpc_url_env: string;
  explorer_url: string;
  status: string;
  latency_ms: number | null;
  last_block: number | null;
  last_checked_at: string | null;
  last_error: string | null;
}

export interface DiscoveredAsset {
  id: string;
  canonical_id: string;
  wallet_id: string | null;
  network: string;
  symbol: string;
  name: string;
  contract_address: string | null;
  decimals: number;
  balance_formatted: string;
  is_verified: number;
  is_spam: number;
  spam_reason: string | null;
  source: string;
  last_synced_at: string;
}

export interface RouteComparisonItem {
  route: string;
  selected: boolean;
  rateDecimal: string;
  feeFormatted: string;
  destAmountFormatted: string;
  spreadBps: number;
  health: string;
}

export interface ExecutableQuote {
  id: string;
  kind: 'buy' | 'sell' | 'swap' | 'fx';
  sourceAccountId: string;
  destAccountId: string;
  sourceCurrency: string;
  destCurrency: string;
  sourceAmountFormatted: string;
  destAmountFormatted: string;
  providerFeeFormatted: string;
  rateDecimal: string;
  spreadBps: number;
  slippageBps: number;
  routeProvider: string;
  routeComparison?: RouteComparisonItem[];
  priceFreshness: 'fresh' | 'stale' | 'unavailable';
  priceObservedAt: string | null;
  expiresAt: string;
  sufficientFunds: boolean;
  availableFormatted: string;
}

export interface TradeRecord {
  id: string;
  quote_id: string;
  kind: string;
  source_currency: string;
  dest_currency: string;
  source_amount_minor: string;
  dest_amount_minor: string;
  filled_source_minor?: string;
  filled_dest_minor?: string;
  fee_minor: string;
  rate_decimal: string;
  route_provider: string;
  provider_order_id: string;
  status: string;
  evidence_json: string;
  created_at: string;
}

export interface BankDestination {
  id: string;
  label: string;
  institution_name: string;
  country: string;
  currency: string;
  rail: string;
  account_masked: string;
  routing_masked: string;
  recipient_handle: string | null;
  verification_status: string;
  daily_limit_minor: string;
  last_verified_at: string | null;
}

export interface TransferRecord {
  id: string;
  direction: string;
  account_id: string;
  destination_id: string | null;
  currency: string;
  rail: string;
  amount_minor: string;
  fee_minor: string;
  net_minor: string;
  status: string;
  provider_name: string;
  provider_ref: string | null;
  evidence_json: string;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface VaultFileRecord {
  id: string;
  batch_id: string;
  original_name: string;
  relative_path: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  file_modified_at: string;
  detected_category: string;
  confidence_score: number;
  detection_reasons_json: string;
  extracted_metadata_json: string;
  text_preview: string | null;
  wallet_addresses_json: string;
  currencies_json: string;
  imported_to_system: number;
  created_at: string;
}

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

export interface PluginRecord {
  id: string;
  name: string;
  category: PluginCategory;
  templateId: string;
  description: string;
  baseUrl: string;
  openapiUrl: string | null;
  authType: PluginAuthType;
  authHeaderName: string;
  hasCredential: boolean;
  headers: Record<string, string>;
  actions: PluginActionDef[];
  status: string;
  lastTestedAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginExecutionRecord {
  id: string;
  plugin_id: string;
  direction: 'outbound' | 'inbound';
  action_name: string;
  method: string;
  endpoint_path: string;
  request_summary: string;
  response_status: number | null;
  response_preview: string | null;
  duration_ms: number;
  status: string;
  created_at: string;
}

export interface PluginApiKeyRecord {
  id: string;
  label: string;
  keyPrefix: string;
  scopes: string[];
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface ContractorRecord {
  id: string;
  plugin_id: string | null;
  contractor_name: string;
  contractor_email: string | null;
  reference_code: string;
  currency: string;
  amount_decimal: string;
  due_date: string | null;
  status: string;
  transfer_id: string | null;
  payout_method?: string;
  wallet_address?: string | null;
  wallet_network?: string | null;
  tax_id_status?: string | null;
  expense_category?: string | null;
  notes_info?: string | null;
  vault_file_id?: string | null;
  paid_source_account_id?: string | null;
  paid_amount_decimal?: string | null;
  paid_currency?: string | null;
  ledger_tx_id?: string | null;
  metadata_json: string;
  created_at: string;
}

export interface CoinTrackerUnifiedBundle {
  generatedAt: string;
  reportingCurrency: string;
  summary: {
    registeredWallets: number;
    discoveredOnChainAssets: number;
    custodyAndFiatAccounts: number;
    contractorsWithWalletInfo: number;
    totalContractors: number;
    vaultFilesCount: number;
    totalEstimatedValueReporting: string;
  };
  wallets: WalletRecord[];
  assets: DiscoveredAsset[];
  contractorWallets: Array<{
    contractorId: string;
    contractorName: string;
    address: string;
    network: string;
    trackedInMainRegistry: boolean;
  }>;
}

export interface PluginsHubResponse {
  presets: PluginPreset[];
  availableScopes: string[];
  plugins: PluginRecord[];
  executions: PluginExecutionRecord[];
  apiKeys: PluginApiKeyRecord[];
  contractorRecords: ContractorRecord[];
}

export interface RepoSovereignDossier {
  metadata: {
    requestedRepository: string;
    importedRepository: string;
    repoUrl: string;
    productionHost: string;
    owner: string;
    fullLegalName: string;
    primaryEmail: string;
    alertEmail: string;
    uid: string;
    ensDomain: string;
    solDomain: string;
    tier: string;
    kycLevel: string;
    citizenship: string;
    jurisdiction: string;
    manulifePrimaryChequing: {
      bankName: string;
      label: string;
      transit: string;
      institutionNumber: string;
      accountMasked: string;
      settlementRail: string;
    };
    manulifeInstitution: {
      bankName: string;
      transit: string;
      institutionNumber: string;
      accountMasked: string;
      interacStatus: string;
      virtualVisaMasked: string;
    };
    rbcIntermediary: {
      bankName: string;
      swiftBic: string;
      bankId: string;
      creditAccountMasked: string;
    };
    wiseInstitution: {
      bankName: string;
      accountId: string;
      routingNumber: string;
      profileId: string;
      multiCurrencySummary: string;
    };
    interacHub: {
      railId: string;
      transit: string;
      account: string;
      lynxRtgsRail: string;
    };
    cardRails: Array<{
      network: string;
      maskedPan: string;
      tokenization: string;
    }>;
    infrastructureIntegrations: string[];
    googleDriveFolderId: string;
    reconciledCash: {
      wiseUsdDeposit: string;
      interacCadBuffer: string;
      reconciledTotal: string;
    };
    assetUniverseCount: number;
  };
  wallets: Array<{
    id: string;
    label: string;
    address: string;
    network: string;
    walletType: string;
    purpose: string;
    explorerUrl: string;
  }>;
  holdings: Array<{
    symbol: string;
    name: string;
    network: string;
    walletId: string;
    contractAddress: string | null;
    decimals: number;
    amount: string;
    avgBuyPriceUsd: string;
  }>;
  institutionalProof: {
    USDF: {
      name: string;
      symbol: string;
      totalCirculation: string;
      backingType: string;
      custodian: string;
      auditFirm: string;
      owner: string;
      holdings: Array<{ id: string; amount: string; description: string; identifier: string }>;
    };
    XAUT: {
      name: string;
      symbol: string;
      totalCirculation: string;
      backingType: string;
      custodian: string;
      auditFirm: string;
      owner: string;
      holdings: Array<{ id: string; amount: string; description: string; identifier: string }>;
    };
  };
  ipDeclaration: {
    soleOwner: string;
    displayOwner: string;
    projectName: string;
    jurisdiction: string;
    effectiveDate: string;
    coveredAssets: string[];
    declarationText: string;
  };
  strategicDealDossier: {
    targetValuationUsd: string;
    valuationRangeUsd: string;
    cashAtCloseUsd: string;
    exclusivityDays: number;
    leadAdvisor: string;
    institutionalLeads: string[];
  };
  deedsAndReports: Array<{
    filename: string;
    path: string;
    githubUrl: string;
  }>;
  status: {
    registryWalletsCount: number;
    registryHoldingsCount: number;
    registryBankRailsCount: number;
    ledgerBalancesLoaded: boolean;
  };
}
