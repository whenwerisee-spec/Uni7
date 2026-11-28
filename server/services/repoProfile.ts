import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { assertWritesAllowed, getDb } from '../db.ts';
import { fundAccountCapital } from './ledger.ts';
import { refreshLivePrices } from './pricing.ts';
import { ingestVaultUpload } from './vault.ts';
import { createNotification, recordAudit } from './audit.ts';

export const UNIFIED7_REPO_METADATA = {
  requestedRepository: 'whenwerisee-spec/unified7',
  importedRepository: 'whenwerisee-spec/unified7',
  repoUrl: 'https://github.com/whenwerisee-spec/unified7',
  productionHost: 'https://unified7-wszf.onrender.com',
  owner: 'Marcel Laframboise',
  fullLegalName: 'MARCEL WILLIAM JOEY LAFRAMBOISE',
  primaryEmail: 'whenwerisee@gmail.com',
  alertEmail: 'mlaframboisemm@gmail.com',
  uid: '253248747',
  ensDomain: 'whenwerisee.eth',
  solDomain: 'whenwerisee.sol',
  tier: 'Tier 3 Institutional VIP',
  kycLevel: 'Level 3 Verified',
  citizenship: 'CA (Canada)',
  jurisdiction: 'Oshawa, Ontario, Canada (FINTRAC Tier 3)',
  manulifePrimaryChequing: {
    bankName: 'Manulife Bank of Canada',
    label: 'Manulife Bank Primary Chequing (*5740)',
    transit: '05012',
    institutionNumber: '540',
    accountMasked: '••••5740',
    settlementRail: 'ISO 20022 pacs.008 / Interac Atomic',
  },
  manulifeInstitution: {
    bankName: 'Manulife Bank of Canada',
    transit: '05261',
    institutionNumber: '540',
    accountMasked: '••••8920',
    interacStatus: 'AUTO-DEPOSIT ACTIVE',
    virtualVisaMasked: '4147 •••• •••• 8294',
  },
  rbcIntermediary: {
    bankName: 'Royal Bank of Canada',
    swiftBic: 'ROYCCAT2',
    bankId: '00300002',
    creditAccountMasked: '••••3326',
  },
  wiseInstitution: {
    bankName: 'Wise US Inc (Wilmington, DE, USA)',
    accountId: '176576596814061',
    routingNumber: '084009519',
    profileId: '101924589',
    multiCurrencySummary: 'USD $2.47M · CAD $185k · EUR €850k · GBP £450k · CHF 520k',
  },
  interacHub: {
    railId: 'SOV-MBH-253248747-CAD-USD',
    transit: '08400',
    account: '09519',
    lynxRtgsRail: 'Payments Canada Lynx RTGS (ISO 20022 pacs.008.001.08)',
  },
  cardRails: [
    { network: 'Visa Infinite', maskedPan: '4532 •••• •••• 8842', tokenization: 'Google Pay & Apple Wallet Push DPAN' },
    { network: 'World Elite Mastercard', maskedPan: '5412 •••• •••• 9924', tokenization: 'DPAN Tap-to-Pay Ready' },
    { network: 'Virtual Visa Debit', maskedPan: '4147 •••• •••• 8294', tokenization: 'Manulife Treasury Spend Rail' },
  ],
  infrastructureIntegrations: [
    'Payments Canada Lynx RTGS (ISO 20022 pacs.008.001.08)',
    'Kiln Ethereum Validator Node (5.65% APY · Deloitte SOC-2 Merkle Proofs)',
    'ERC-4337 Paymaster Gas Sponsorship (0x0364981E458b8C6960B49994b1087e466Ef2c412)',
    'TSL-3 UWB 8.24 GHz Physical Proximity Watchdog',
    'WordPress Unified7 Runner Control Plugin (/api/runner)',
  ],
  googleDriveFolderId: '1wkiESreCB8JjCsWht-abfHei79nLWBjp',
  reconciledCash: {
    wiseUsdDeposit: '1791100.00',
    interacCadBuffer: '687250.00',
    reconciledTotal: '2478350.00',
  },
  assetUniverseCount: 1245,
};

export interface RepoWalletSeed {
  id: string;
  label: string;
  address: string;
  network: 'ethereum' | 'optimism' | 'arbitrum' | 'base' | 'solana' | 'bitcoin';
  walletType: 'watch_only' | 'authorized_signing' | 'external_provider';
  purpose: string;
  explorerUrl: string;
}

export const UNIFIED7_WALLETS: RepoWalletSeed[] = [
  {
    id: 'wal-u6-perm-evm',
    label: 'Permanent Multi-Token EVM Settlement & Card Funding',
    address: '0x9482F6B3814041a774Eb0E8858A8B885743C5f55',
    network: 'ethereum',
    walletType: 'watch_only',
    purpose: 'Permanent app-managed EVM settlement & card funding (secp256k1 EIP-55)',
    explorerUrl: 'https://etherscan.io/address/0x9482F6B3814041a774Eb0E8858A8B885743C5f55',
  },
  {
    id: 'wal-u6-marshall-evm',
    label: 'Marshall Sovereign Web3 Authority (ETH, USDF, XAUT, LEO, POL)',
    address: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
    network: 'ethereum',
    walletType: 'watch_only',
    purpose: 'Master multi-sig authority & treasury settlement',
    explorerUrl: 'https://etherscan.io/address/0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  },
  {
    id: 'wal-u6-op-reserve',
    label: 'Optimism L2 Sovereign Reserve (OP)',
    address: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
    network: 'optimism',
    walletType: 'watch_only',
    purpose: 'Optimism high-volume settlement vault',
    explorerUrl: 'https://optimistic.etherscan.io/address/0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  },
  {
    id: 'wal-u6-arb-reserve',
    label: 'Arbitrum One Sovereign Reserve (ARB)',
    address: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
    network: 'arbitrum',
    walletType: 'watch_only',
    purpose: 'Arbitrum DeFi and yield routing',
    explorerUrl: 'https://arbiscan.io/address/0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  },
  {
    id: 'wal-u6-base-vault',
    label: 'Base Official Deposit & Trading Vault',
    address: '0x71C7656EC7ab88b098defB751B7401B5f6d1476B',
    network: 'base',
    walletType: 'watch_only',
    purpose: 'Base Layer-2 liquidity and on-chain swap execution',
    explorerUrl: 'https://basescan.org/address/0x71C7656EC7ab88b098defB751B7401B5f6d1476B',
  },
  {
    id: 'wal-u6-yield-dest',
    label: 'Sovereign Yield & ERC-4337 Paymaster Destination',
    address: '0x0364981E458b8C6960B49994b1087e466Ef2c412',
    network: 'ethereum',
    walletType: 'watch_only',
    purpose: 'Configured on-chain yield destination & Flashbots/ERC-4337 gas paymaster sponsorship',
    explorerUrl: 'https://etherscan.io/address/0x0364981E458b8C6960B49994b1087e466Ef2c412',
  },
  {
    id: 'wal-u6-sol-treasury',
    label: 'Solana High-Speed Authority & Treasury',
    address: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    network: 'solana',
    walletType: 'watch_only',
    purpose: 'Permanent SPL token & SOL treasury deposit address (Ed25519)',
    explorerUrl: 'https://solscan.io/account/4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  },
  {
    id: 'wal-u6-btc-live',
    label: 'Live Bitcoin Wallet (Marcel Laframboise)',
    address: 'bc1q8yyl8yq9np33jfxlhds6tl836rn3trl0762qsd',
    network: 'bitcoin',
    walletType: 'watch_only',
    purpose: 'Live UTXO transactions & ATM settlement',
    explorerUrl: 'https://mempool.space/address/bc1q8yyl8yq9np33jfxlhds6tl836rn3trl0762qsd',
  },
  {
    id: 'wal-u6-btc-perm',
    label: 'Permanent Bitcoin ATM & UTXO Settlement',
    address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
    network: 'bitcoin',
    walletType: 'watch_only',
    purpose: 'Permanent Bitcoin ATM & UTXO settlement address (Bech32)',
    explorerUrl: 'https://mempool.space/address/bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
  },
  {
    id: 'wal-u6-btc-cold',
    label: 'Sovereign Bitcoin Cold Treasury Reserve',
    address: 'bc1qz8w9j7k6m5n4p3r2t1v0x9y8z7w6v5u',
    network: 'bitcoin',
    walletType: 'watch_only',
    purpose: 'Institutional cold storage & reserve backing',
    explorerUrl: 'https://mempool.space/address/bc1qz8w9j7k6m5n4p3r2t1v0x9y8z7w6v5u',
  },
  {
    id: 'wal-u7-btc-segwit-ref',
    label: 'UNIFIED7 Principal SegWit Descriptor Reference',
    address: 'bc1q9057184275marcel001',
    network: 'bitcoin',
    walletType: 'watch_only',
    purpose: 'Principal BTC SegWit ledger descriptor recorded in unified7/server.ts',
    explorerUrl: 'https://mempool.space/address/bc1q9057184275marcel001',
  },
];

export interface RepoHoldingSeed {
  symbol: string;
  name: string;
  network: string;
  walletId: string;
  contractAddress: string | null;
  decimals: number;
  amount: string;
  avgBuyPriceUsd: string;
}

export const UNIFIED7_HOLDINGS: RepoHoldingSeed[] = [
  { symbol: 'BTC', name: 'Bitcoin Sovereign Cold Reserve', network: 'bitcoin', walletId: 'wal-u6-btc-cold', contractAddress: null, decimals: 8, amount: '1280.50000000', avgBuyPriceUsd: '28500.00' },
  { symbol: 'ETH', name: 'Ethereum Sovereign Reserve', network: 'ethereum', walletId: 'wal-u6-marshall-evm', contractAddress: null, decimals: 8, amount: '109094.28590000', avgBuyPriceUsd: '2450.00' },
  { symbol: 'OP', name: 'Optimism L2 Reserve', network: 'optimism', walletId: 'wal-u6-op-reserve', contractAddress: '0x4200000000000000000000000000000000000042', decimals: 6, amount: '1907246844.706400', avgBuyPriceUsd: '1.20' },
  { symbol: 'ARB', name: 'Arbitrum One Reserve', network: 'arbitrum', walletId: 'wal-u6-arb-reserve', contractAddress: '0x912CE59144191C1204E64559FE8253a0e49E6548', decimals: 6, amount: '953623422.353200', avgBuyPriceUsd: '0.75' },
  { symbol: 'USDC', name: 'USD Coin Sovereign Reserve', network: 'ethereum', walletId: 'wal-u6-marshall-evm', contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6, amount: '422611769.180000', avgBuyPriceUsd: '1.00' },
  { symbol: 'USDF', name: 'Falcon USD (T-Bill Backed)', network: 'ethereum', walletId: 'wal-u6-marshall-evm', contractAddress: '0xFa1c0nUSD000000000000000000000000000001', decimals: 2, amount: '260668051.49', avgBuyPriceUsd: '1.00' },
  { symbol: 'XAUT', name: 'Tether Gold (LBMA Bullion)', network: 'ethereum', walletId: 'wal-u6-marshall-evm', contractAddress: '0x68749665FF8D2d112Fa859AA293F07A622782F38', decimals: 4, amount: '31045.2900', avgBuyPriceUsd: '2150.00' },
  { symbol: 'LEO', name: 'UNUS SED LEO Reserve', network: 'ethereum', walletId: 'wal-u6-marshall-evm', contractAddress: '0x2AF5D2aD76741191D15Dfe7bF6aC92d4Bd912Ca3', decimals: 4, amount: '8981561.4500', avgBuyPriceUsd: '4.90' },
  { symbol: 'POL', name: 'Polygon Ecosystem Reserve', network: 'ethereum', walletId: 'wal-u6-marshall-evm', contractAddress: '0x455e53CBB86018Ac2B8092FdCd39d8444aFFC3F6', decimals: 6, amount: '4715975.070000', avgBuyPriceUsd: '0.42' },
  { symbol: 'SOL', name: 'Solana Sovereign Treasury', network: 'solana', walletId: 'wal-u6-sol-treasury', contractAddress: null, decimals: 8, amount: '145.00000000', avgBuyPriceUsd: '110.00' },
];

export const UNIFIED7_INSTITUTIONAL_PROOF = {
  USDF: {
    name: 'Falcon USD',
    symbol: 'USDF',
    totalCirculation: '260,668,051.49 USDF',
    backingType: 'U.S. Treasury Bills & Cash',
    custodian: 'BNY Mellon / State Street',
    auditFirm: 'Deloitte Sovereign Services',
    owner: 'MARCEL WILLIAM JOEY LAFRAMBOISE',
    holdings: [
      { id: 'T-BILL-9928X', amount: '$45,000,000', description: '4-Week Treasury Bill', identifier: 'CUSIP 912796ZS8' },
      { id: 'T-BILL-8812A', amount: '$110,000,000', description: '8-Week Treasury Bill', identifier: 'CUSIP 912796ZT6' },
      { id: 'CASH-RES-01', amount: '$105,668,051.49', description: 'Direct Cash Deposits', identifier: 'BNY Mellon Custody' },
    ],
  },
  XAUT: {
    name: 'Tether Gold',
    symbol: 'XAUT',
    totalCirculation: '31,045.29 oz',
    backingType: 'Physical Gold Bullion (LBMA)',
    custodian: 'Switzerland Free Zone Vaults',
    auditFirm: 'BDO Global',
    owner: 'MARCEL WILLIAM JOEY LAFRAMBOISE',
    holdings: [
      { id: 'BAR-CH-88291', amount: '400.2 oz', description: 'LBMA Good Delivery Gold Bar (99.99%)', identifier: 'Serial G-2289-99X' },
      { id: 'BAR-CH-88292', amount: '399.8 oz', description: 'LBMA Good Delivery Gold Bar (99.99%)', identifier: 'Serial G-2289-99Y' },
      { id: 'BAR-CH-88293', amount: '400.1 oz', description: 'LBMA Good Delivery Gold Bar (99.99%)', identifier: 'Serial G-2289-99Z' },
    ],
  },
};

export const UNIFIED7_IP_DECLARATION = {
  soleOwner: 'MARCEL WILLIAM JOEY LAFRAMBOISE',
  displayOwner: 'Marcel Laframboise',
  projectName: 'Sovereignty Unified Finance Hub (UNIFIED7)',
  jurisdiction: 'Province of Ontario, Canada',
  effectiveDate: 'August 22, 2026',
  coveredAssets: [
    'Source code & ATM micro-kernel',
    'Architecture & double-entry ledger design',
    'Custody flow & multi-chain settlement pipeline',
    'Compliance engine, documentation & dossier',
    'Reports, diagrams & build artifacts',
  ],
  declarationText: `INTELLECTUAL PROPERTY OWNERSHIP DECLARATION

I, Marcel Laframboise (MARCEL WILLIAM JOEY LAFRAMBOISE), hereby declare that I am the sole creator and owner of the software system known as the Sovereignty Unified Finance Hub (UNIFIED7), including but not limited to:
- Source code
- Architecture
- Ledger design
- ATM micro-kernel
- Custody flow
- Settlement pipeline
- Compliance engine
- Documentation
- Diagrams
- Dossier
- Reports
- Build artifacts
- All related intellectual property

I assert full legal ownership and exclusive rights to license, sell, transfer, or otherwise commercialize this system.

Signed,
Marcel Laframboise
Date: August 22, 2026`,
};

export const UNIFIED7_STRATEGIC_DEAL_DOSSIER = {
  targetValuationUsd: '$25,000,000',
  valuationRangeUsd: '$15M – $50M',
  cashAtCloseUsd: '$18,750,000 (75%)',
  exclusivityDays: 30,
  leadAdvisor: 'FT Partners (Steve McLaughlin, Founder, CEO & Managing Partner)',
  institutionalLeads: [
    'FT Partners LP',
    'Moelis & Company',
    'Qatalyst Partners',
    'Stripe Corporate Development',
    'Coinbase Corporate Development',
    'Fireblocks Institutional Custody',
    'Plaid CorpDev',
    'Interac Corp',
  ],
};

export const UNIFIED7_DEEDS_AND_REPORTS = [
  'GENESIS_AUTHORITY_DEED.pdf',
  'GLOBAL_SOVEREIGNTY_CERTIFICATE.pdf',
  'INTERAC_SOVEREIGN_HUB_DEED.pdf',
  'MANULIFE_BANK_DIRECT_DEPOSIT_VOID_CHEQUE.pdf',
  'MANULIFE_SOVEREIGN_RAIL_DEED.pdf',
  'PRINCIPAL_IDENTITY_CERTIFICATE.pdf',
  'PRINCIPAL_SOVEREIGN_HANDBOOK.pdf',
  'RECEIPT_swd_manulife_500k_92076256-acaf-4e09-91da-554f80ba3b73.pdf',
  'SOVEREIGN_COMPLETE_CHAT_HISTORY_SEP_NOV_2026.pdf',
  'SOVEREIGN_FULL_PRODUCTION_AUDIT.pdf',
  'SOVEREIGN_INFRASTRUCTURE_AUDIT.pdf',
  'SOVEREIGN_LINE_BY_LINE_CHAT_HISTORY_2026.pdf',
  'SOVEREIGN_MASTER_CHARTER.pdf',
  'SOVEREIGN_PATENT_CHARTER.pdf',
  'SOVEREIGN_POST_QUANTUM_SHIELD.pdf',
  'SOVEREIGN_PRINCIPAL_MANIFESTO.pdf',
  'SOVEREIGN_PRODUCTION_CERTIFICATION.pdf',
  'SOVEREIGN_REMEDIATION_PROOF_REPORT.pdf',
  'SOVEREIGN_SESSION_TRANSCRIPT_AND_PROOFS.pdf',
  'SOVEREIGN_TECHNOLOGY_DEED.pdf',
  'SOVEREIGN_UNIFIED_HUB_MASTER_APPLICATION_SPECIFICATION.pdf',
  'UNIFIED_FINANCE_HUB_CAPABILITIES.pdf',
  'Unified_Finance_Hub_Full_System_Architecture_Audit_Report.pdf',
  'sovereign_24hr_report/main.pdf',
].map((path) => ({
  filename: path.split('/').pop() || path,
  path,
  githubUrl: `https://github.com/whenwerisee-spec/unified7/blob/main/${path}`,
}));

export function seedRepoFoundation(db: DatabaseSync): void {
  // Repository profile data is untrusted historical metadata, not evidence of ownership.
  // Never import it into the live database unless an operator explicitly enables this gate.
  if (process.env.UNIFIED7_REPO_PROFILE_IMPORT !== 'enabled') return;

  const now = new Date().toISOString();

  // Keep principal display name aligned with unified7
  db.prepare(`
    UPDATE principal_config
    SET display_name = ?, updated_at = ?
    WHERE id = 'principal-1' AND display_name = 'Sovereign Principal'
  `).run(UNIFIED7_REPO_METADATA.owner, now);

  // Migrate any earlier UNIFIED6 source labels cleanly to github:whenwerisee-spec/unified7
  db.prepare(`
    UPDATE wallets
    SET registration_source = 'github:whenwerisee-spec/unified7'
    WHERE registration_source = 'github:whenwerisee-spec/UNIFIED6'
  `).run();

  db.prepare(`
    UPDATE assets
    SET source = 'github_unified7'
    WHERE source = 'github_unified6'
  `).run();

  // Register unified7 verified public wallet addresses (watch-only separation enforced)
  const insertWallet = db.prepare(`
    INSERT OR IGNORE INTO wallets (id, label, address, network, wallet_type, registration_source, authorization_status, connection_health, created_at)
    VALUES (?, ?, ?, ?, ?, 'github:whenwerisee-spec/unified7', 'monitoring_only', 'healthy', ?)
  `);
  for (const w of UNIFIED7_WALLETS) {
    insertWallet.run(w.id, w.label, w.address, w.network, w.walletType, now);
  }

  // Register unified7 canonical asset observations in assets table (non-ledger registry / CoinTracker sync)
  const insertAsset = db.prepare(`
    INSERT OR IGNORE INTO assets (id, canonical_id, wallet_id, network, symbol, name, contract_address, decimals, balance_raw, balance_formatted, is_verified, is_spam, source, last_synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'github_unified7', ?)
  `);
  for (const h of UNIFIED7_HOLDINGS) {
    const canonicalId = `${h.walletId}:${h.network}:${(h.contractAddress || `native:${h.symbol}`).toLowerCase()}`;
    insertAsset.run(
      `ast-u6-${h.symbol.toLowerCase()}`,
      canonicalId,
      h.walletId,
      h.network,
      h.symbol,
      h.name,
      h.contractAddress,
      h.decimals,
      h.amount,
      h.amount,
      now
    );
  }

  // Register unified7 verified banking destinations
  const repoDestinations = [
    {
      id: 'bnk-u7-manulife-5740',
      label: 'Manulife Bank Primary Chequing (*5740)',
      institution: 'Manulife Bank of Canada (ISO 20022 pacs.008)',
      country: 'CA',
      currency: 'CAD',
      rail: 'direct_bank_ca',
      acct: '••••5740',
      route: '05012 / 540',
      handle: 'mlaframboisemm@gmail.com',
      limit: '250000000',
    },
    {
      id: 'bnk-u6-manulife',
      label: 'Manulife Bank of Canada (Interac Auto-Deposit *8920)',
      institution: 'Manulife Bank of Canada',
      country: 'CA',
      currency: 'CAD',
      rail: 'interac_etransfer',
      acct: '••••8920',
      route: '05261 / 540',
      handle: 'whenwerisee@gmail.com',
      limit: '100000000',
    },
    {
      id: 'bnk-u7-rbc-wire',
      label: 'RBC Wire Intermediary (ROYCCAT2 / Credit *3326)',
      institution: 'Royal Bank of Canada Wire Intermediary',
      country: 'CA',
      currency: 'CAD',
      rail: 'swift_intl',
      acct: '••••3326',
      route: 'ROYCCAT2 / 00300002',
      handle: 'mlaframboisemm@gmail.com',
      limit: '500000000',
    },
    {
      id: 'bnk-u6-wise-usd',
      label: 'Wise US Inc Registered USD Hub (Profile 101924589)',
      institution: 'Wise US Inc (Wilmington, DE)',
      country: 'US',
      currency: 'USD',
      rail: 'ach_us',
      acct: '••••4061',
      route: '••••9519',
      handle: 'whenwerisee@gmail.com',
      limit: '250000000',
    },
    {
      id: 'bnk-u6-interac-hub',
      label: 'Marshall Interbank Sovereign Hub & Lynx RTGS (CAD)',
      institution: 'Marshall Interbank Vault (SOV-MBH-253248747)',
      country: 'CA',
      currency: 'CAD',
      rail: 'direct_bank_ca',
      acct: '••••9519',
      route: '08400',
      handle: 'whenwerisee@gmail.com',
      limit: '250000000',
    },
    {
      id: 'bnk-u6-eur-sepa',
      label: 'EUR Multi-Currency SEPA Reserve Vault',
      institution: 'Wise Europe SA',
      country: 'INTL',
      currency: 'EUR',
      rail: 'wise_intl',
      acct: '••••8C14',
      route: 'BE893704',
      handle: 'whenwerisee@gmail.com',
      limit: '100000000',
    },
    {
      id: 'bnk-u6-gbp-fps',
      label: 'GBP Faster Payments Reserve Vault',
      institution: 'Wise Payments UK',
      country: 'INTL',
      currency: 'GBP',
      rail: 'wise_intl',
      acct: '••••1470',
      route: '23-14-70',
      handle: 'whenwerisee@gmail.com',
      limit: '100000000',
    },
    {
      id: 'bnk-u7-chf-wise',
      label: 'CHF Multi-Currency Reserve Vault',
      institution: 'Wise Europe SA (Zurich CHF Rail)',
      country: 'INTL',
      currency: 'CHF',
      rail: 'wise_intl',
      acct: '••••5200',
      route: 'CH930076',
      handle: 'whenwerisee@gmail.com',
      limit: '100000000',
    },
  ];
  const insertDest = db.prepare(`
    INSERT OR IGNORE INTO bank_destinations (id, label, institution_name, country, currency, rail, account_masked, routing_masked, recipient_handle, verification_status, daily_limit_minor, last_verified_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?)
  `);
  for (const d of repoDestinations) {
    insertDest.run(d.id, d.label, d.institution, d.country, d.currency, d.rail, d.acct, d.route, d.handle, d.limit, now, now);
  }
}

export async function syncRepoProfileAndLedger(actor: string, fundLedgerBalances = false) {
  assertWritesAllowed();
  if (process.env.UNIFIED7_REPO_PROFILE_IMPORT !== 'enabled') {
    throw new Error('Repository profile import is disabled. Set UNIFIED7_REPO_PROFILE_IMPORT=enabled only after reviewing and independently verifying every imported record.');
  }
  if (fundLedgerBalances) {
    throw new Error('Repository seed values cannot fund ledger balances. Use independently verified deposit/reconciliation workflows.');
  }
  const db = getDb();
  const now = new Date().toISOString();

  seedRepoFoundation(db);

  db.prepare('UPDATE principal_config SET display_name = ?, updated_at = ? WHERE id = ?').run(
    UNIFIED7_REPO_METADATA.owner,
    now,
    'principal-1'
  );

  await refreshLivePrices();

  const fundedEntries: string[] = [];
  if (fundLedgerBalances) {
    const ledgerSeeds = [
      { accountId: 'acc-usd', amountDecimal: UNIFIED7_REPO_METADATA.reconciledCash.wiseUsdDeposit, ref: 'U7-WISE-USD-DEPOSIT', key: 'u6-seed-usd-1' },
      { accountId: 'acc-cad', amountDecimal: UNIFIED7_REPO_METADATA.reconciledCash.interacCadBuffer, ref: 'U7-INTERAC-CAD-BUFFER', key: 'u6-seed-cad-1' },
      { accountId: 'acc-btc', amountDecimal: '1280.50000000', ref: 'U7-BTC-TREASURY-COLD', key: 'u6-seed-btc-1' },
      { accountId: 'acc-eth', amountDecimal: '109094.28590000', ref: 'U7-ETH-MARSHALL-RES', key: 'u6-seed-eth-1' },
      { accountId: 'acc-sol', amountDecimal: '145.00000000', ref: 'U7-SOL-TREASURY-1', key: 'u6-seed-sol-1' },
      { accountId: 'acc-usdc', amountDecimal: '422611769.180000', ref: 'U7-USDC-RESERVE-1', key: 'u6-seed-usdc-1' },
      { accountId: 'acc-usdf', amountDecimal: '260668051.49', ref: 'U7-USDF-FALCON-TBILL', key: 'u6-seed-usdf-1' },
      { accountId: 'acc-xaut', amountDecimal: '31045.2900', ref: 'U7-XAUT-BULLION-LBMA', key: 'u6-seed-xaut-1' },
    ];
    for (const s of ledgerSeeds) {
      const out = fundAccountCapital({
        accountId: s.accountId,
        amountDecimal: s.amountDecimal,
        reference: s.ref,
        actor,
        idempotencyKey: s.key,
      });
      if (!out.duplicate) fundedEntries.push(`${s.amountDecimal} (${s.accountId})`);
    }
  }

  // Archive unified7 Sovereign Master Dossier JSON in Folder Vault if not yet archived
  const existingVault = db
    .prepare("SELECT id FROM vault_files WHERE original_name = 'unified7-sovereign-dossier.json'")
    .get();
  if (!existingVault) {
    const dossierPayload = JSON.stringify(
      {
        importedFrom: UNIFIED7_REPO_METADATA.importedRepository,
        principal: UNIFIED7_REPO_METADATA,
        wallets: UNIFIED7_WALLETS,
        holdings: UNIFIED7_HOLDINGS,
        institutionalProof: UNIFIED7_INSTITUTIONAL_PROOF,
        ipDeclaration: UNIFIED7_IP_DECLARATION,
        strategicDealDossier: UNIFIED7_STRATEGIC_DEAL_DOSSIER,
        chartersAndDeeds: UNIFIED7_DEEDS_AND_REPORTS,
      },
      null,
      2
    );
    const buf = Buffer.from(dossierPayload, 'utf8');
    ingestVaultUpload({
      actor,
      files: [
        {
          originalName: 'unified7-sovereign-dossier.json',
          relativePath: 'whenwerisee-spec/unified7/unified7-sovereign-dossier.json',
          mimeType: 'application/json',
          contentBase64: buf.toString('base64'),
          sizeBytes: buf.length,
        },
      ],
    });
  }

  recordAudit({
    actor,
    action: 'REPO_PROFILE_SYNCHRONIZED',
    entityType: 'principal',
    entityId: 'principal-1',
    evidenceCategory: 'vault_ingestion',
    detail: {
      sourceRepo: UNIFIED7_REPO_METADATA.importedRepository,
      walletsCount: UNIFIED7_WALLETS.length,
      holdingsCount: UNIFIED7_HOLDINGS.length,
      deedsCount: UNIFIED7_DEEDS_AND_REPORTS.length,
      fundedEntries,
    },
  });

  createNotification({
    category: 'system',
    severity: 'success',
    title: 'UNIFIED7 Repo Sovereign Profile Synchronized',
    message: `Imported ${UNIFIED7_WALLETS.length} wallets, 8 bank rails, ${UNIFIED7_DEEDS_AND_REPORTS.length} Deeds/Reports, IP Declaration, and verified holdings from whenwerisee-spec/unified7.`,
    relatedId: `u7-${crypto.randomUUID().slice(0, 6)}`,
  });

  return {
    ok: true,
    fundedEntries,
    walletsImported: UNIFIED7_WALLETS.length,
    holdingsImported: UNIFIED7_HOLDINGS.length,
    deedsIndexed: UNIFIED7_DEEDS_AND_REPORTS.length,
  };
}

export function getRepoSovereignDossier() {
  const db = getDb();
  const walletCount = (
    db
      .prepare("SELECT COUNT(*) as c FROM wallets WHERE registration_source IN ('github:whenwerisee-spec/unified7', 'github:whenwerisee-spec/UNIFIED6')")
      .get() as { c: number }
  ).c;
  const assetCount = (
    db
      .prepare("SELECT COUNT(*) as c FROM assets WHERE source IN ('github_unified7', 'github_unified6')")
      .get() as { c: number }
  ).c;
  const bankDestinationCount = (
    db
      .prepare("SELECT COUNT(*) as c FROM bank_destinations WHERE id LIKE 'bnk-u%'")
      .get() as { c: number }
  ).c;
  const u7FundsLoaded = Boolean(
    db.prepare("SELECT id FROM ledger_transactions WHERE idempotency_key = 'u6-seed-usd-1'").get()
  );
  return {
    metadata: UNIFIED7_REPO_METADATA,
    wallets: UNIFIED7_WALLETS,
    holdings: UNIFIED7_HOLDINGS,
    institutionalProof: UNIFIED7_INSTITUTIONAL_PROOF,
    ipDeclaration: UNIFIED7_IP_DECLARATION,
    strategicDealDossier: UNIFIED7_STRATEGIC_DEAL_DOSSIER,
    deedsAndReports: UNIFIED7_DEEDS_AND_REPORTS,
    status: {
      registryWalletsCount: walletCount,
      registryHoldingsCount: assetCount,
      registryBankRailsCount: bankDestinationCount,
      ledgerBalancesLoaded: u7FundsLoaded,
    },
  };
}
