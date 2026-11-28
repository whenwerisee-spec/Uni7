import React, { useEffect, useState } from 'react';
import {
  RefreshCw,
  ArrowUpRight,
  FolderUp,
  Database,
  Download,
  CheckCheck,
  ShieldCheck,
  ExternalLink,
  GitBranch,
  FileText,
  Sparkles,
  Copy,
  Check,
} from 'lucide-react';
import { apiRequest, downloadWithAuth } from '../lib/api';
import type { PortfolioAnalyticsResponse, PortfolioResponse, RepoSovereignDossier } from '../types/unified7';
import type { NavSection } from './Layout';
import {
  SovereignEmblem,
  computeEmblemSha256,
  downloadMintableEmblemMetadata,
  downloadMintableEmblemSvg,
} from './SovereignEmblem';

interface OverviewPageProps {
  portfolio: PortfolioResponse;
  onRefresh: () => Promise<void>;
  onNavigate: (tab: NavSection) => void;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({ portfolio, onRefresh, onNavigate }) => {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState<PortfolioAnalyticsResponse | null>(null);
  const [repoDossier, setRepoDossier] = useState<RepoSovereignDossier | null>(null);
  const [proofTab, setProofTab] = useState<'USDF' | 'XAUT'>('USDF');
  const [showAllDeeds, setShowAllDeeds] = useState(false);
  const [emblemSha256, setEmblemSha256] = useState<string>('');
  const [copiedIpDecl, setCopiedIpDecl] = useState(false);

  const loadRepoProfile = () => {
    apiRequest<RepoSovereignDossier>('/repo-profile')
      .then(setRepoDossier)
      .catch(() => undefined);
  };

  useEffect(() => {
    computeEmblemSha256().then(setEmblemSha256).catch(() => undefined);
    loadRepoProfile();
  }, []);

  useEffect(() => {
    apiRequest<PortfolioAnalyticsResponse>(`/portfolio/analytics?currency=${encodeURIComponent(portfolio.reportingCurrency)}`)
      .then(setAnalytics)
      .catch(() => undefined);
  }, [portfolio.reportingCurrency, portfolio.summary.totalPortfolioEstimated]);

  const handleRefreshPrices = async () => {
    setBusyAction('prices');
    setStatusMsg(null);
    try {
      const res = await apiRequest<{ updated: number; errors: string[] }>('/prices/refresh', { method: 'POST' });
      await onRefresh();
      setStatusMsg(
        res.errors.length > 0
          ? `Refreshed ${res.updated} market pairs (${res.errors[0]})`
          : `Refreshed ${res.updated} live FX and crypto market pairs.`
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Price refresh failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSeedSample = async () => {
    setBusyAction('sample');
    setStatusMsg(null);
    try {
      await apiRequest('/workspace/seed-sample', { method: 'POST' });
      await onRefresh();
      setStatusMsg('Initialized sample multi-currency balances, verified bank destinations, and watch-only vault.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Sample initialization failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncRepoCapital = async () => {
    setBusyAction('repo');
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        walletsImported: number;
        holdingsImported: number;
        deedsIndexed: number;
        fundedEntries: string[];
        dossier: RepoSovereignDossier;
      }>('/repo-profile/sync', {
        method: 'POST',
        body: JSON.stringify({ fundLedgerBalances: true }),
      });
      setRepoDossier(res.dossier);
      await onRefresh();
      setStatusMsg(
        `Synchronized whenwerisee-spec/unified7: ${res.walletsImported} wallets, ${res.holdingsImported} holdings, ${res.deedsIndexed} Deeds/Reports, and ${res.fundedEntries.length > 0 ? res.fundedEntries.length + ' double-entry ledger capital deposits' : 'verified ledger state'}.`
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Repository sync failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyIpDeclaration = async () => {
    if (!repoDossier?.ipDeclaration) return;
    try {
      await navigator.clipboard.writeText(repoDossier.ipDeclaration.declarationText);
      setCopiedIpDecl(true);
      setTimeout(() => setCopiedIpDecl(false), 2000);
    } catch {
      setStatusMsg('Unable to access clipboard; view declaration details in Sovereign Vault.');
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await apiRequest('/notifications/read-all', { method: 'POST' });
      await onRefresh();
    } catch {
      // Ignore transient error
    }
  };

  const fiatAccounts = portfolio.accounts.filter((a) => a.kind === 'fiat');
  const digitalAccounts = portfolio.accounts.filter((a) => a.kind !== 'fiat');
  const hasAnyFunds = portfolio.accounts.some((a) => Number(a.availableFormatted) > 0 || Number(a.reservedFormatted) > 0);
  const keyPrices = portfolio.prices.filter((p) =>
    ['BTC/CAD', 'BTC/USD', 'ETH/CAD', 'ETH/USD', 'SOL/USD', 'XAUT/USD', 'USD/CAD'].includes(p.pair)
  );

  const activeProof = repoDossier ? repoDossier.institutionalProof[proofTab] : null;
  const displayedDeeds = repoDossier
    ? showAllDeeds
      ? repoDossier.deedsAndReports
      : repoDossier.deedsAndReports.slice(0, 6)
    : [];

  return (
    <div className="space-y-8">
      {/* Primary Overview Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Consolidated Sovereign Wealth · Reporting in {portfolio.reportingCurrency} ·{' '}
            {portfolio.summary.valuationFreshness === 'fresh' ? 'Live Market Feeds' : 'Contains Unpriced or Stale Quotes'}
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-[#080D14] dark:text-[#F2F5F8] mt-1 font-mono tabular-nums">
            {portfolio.reportingCurrency}{' '}
            {Number(portfolio.summary.totalPortfolioEstimated).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Estimated total valuation across settled fiat, internal digital units, custody ledgers, and synchronized external wallets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {repoDossier && !repoDossier.status.ledgerBalancesLoaded && (
            <button
              type="button"
              onClick={handleSyncRepoCapital}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F4D98B] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span className="whitespace-nowrap shrink-0">
                {busyAction === 'repo' ? 'Syncing UNIFIED7 Repo...' : 'Sync & Fund UNIFIED7 Holdings'}
              </span>
            </button>
          )}
          {!hasAnyFunds && (
            <button
              type="button"
              onClick={handleSeedSample}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101B2A] text-[#080D14] dark:text-[#F2F5F8] rounded-lg hover:bg-slate-50 dark:hover:bg-[#080D14] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Database className="w-3.5 h-3.5" />
              <span>{busyAction === 'sample' ? 'Initializing...' : 'Load Sample Capital'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleRefreshPrices}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101B2A] text-[#080D14] dark:text-[#F2F5F8] rounded-lg hover:bg-slate-50 dark:hover:bg-[#080D14] transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'prices' ? 'animate-spin' : ''}`} />
            <span>Refresh Live Prices</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('trade')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F2F5F8] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>Trade & Convert</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-lg border border-slate-200 dark:border-[#D6AD55]/30 bg-white dark:bg-[#101B2A] text-xs text-slate-700 dark:text-[#F2F5F8]">
          {statusMsg}
        </div>
      )}

      {/* 4-Column Structural Breakdown */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Settled Fiat Cash</div>
          <div className="text-xl font-semibold font-mono tabular-nums text-[#080D14] dark:text-[#F2F5F8] mt-1.5">
            {portfolio.reportingCurrency}{' '}
            {Number(portfolio.summary.settledFiatCashValue).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-emerald-700 dark:text-emerald-400 mt-2">
            Authoritative ledger cash
          </div>
        </div>

        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Crypto & Reserve Custody</div>
          <div className="text-xl font-semibold font-mono tabular-nums text-[#080D14] dark:text-[#F2F5F8] mt-1.5">
            {portfolio.reportingCurrency}{' '}
            {Number(portfolio.summary.cryptoCustodyValue).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            BTC · ETH · SOL · USDC · USDF · XAUT
          </div>
        </div>

        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Internal Digital Unit (U7D)</div>
          <div className="text-xl font-semibold font-mono tabular-nums text-[#080D14] dark:text-[#F2F5F8] mt-1.5">
            {portfolio.reportingCurrency}{' '}
            {Number(portfolio.summary.internalDigitalValue).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            Distinct internal reserve unit
          </div>
        </div>

        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Synced Wallet Assets</div>
          <div className="text-xl font-semibold font-mono tabular-nums text-[#080D14] dark:text-[#F2F5F8] mt-1.5">
            {portfolio.reportingCurrency}{' '}
            {Number(portfolio.summary.externalWalletValue).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-[#9B702A] dark:text-[#D6AD55] mt-2">
            On-chain RPC &amp; UNIFIED7 repo registry
          </div>
        </div>
      </div>

      {/* Sovereign Principal Brand Identity, Mintable Crowned U7 Emblem & whenwerisee-spec/unified7 Dossier */}
      {repoDossier && (
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-[#D6AD55]/30 rounded-xl overflow-hidden">
          <div className="p-6 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-6 bg-slate-50/70 dark:bg-[#080D14]/60">
            <div className="flex items-start sm:items-center gap-4">
              <SovereignEmblem size={64} className="shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold tracking-[0.12em] text-[#9B702A] dark:text-[#D6AD55]">
                  UNIFIED7 · Your Wealth. Your Control. Our Technology.
                </div>
                <h2 className="text-lg font-bold text-[#080D14] dark:text-[#F2F5F8] mt-0.5">
                  {repoDossier.metadata.fullLegalName} · {repoDossier.metadata.tier}
                </h2>
                <div className="text-xs text-slate-600 dark:text-slate-400 mt-1 font-mono tabular-nums">
                  UID {repoDossier.metadata.uid} · {repoDossier.metadata.ensDomain} · {repoDossier.metadata.solDomain} · {repoDossier.metadata.jurisdiction}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Primary: {repoDossier.metadata.primaryEmail} · Alerts: {repoDossier.metadata.alertEmail} · Source:{' '}
                  <a
                    href={repoDossier.metadata.repoUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[#9B702A] dark:text-[#D6AD55] hover:underline"
                  >
                    {repoDossier.metadata.importedRepository}
                  </a>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={downloadMintableEmblemSvg}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#D6AD55]/40 bg-white dark:bg-[#101B2A] text-[#080D14] dark:text-[#F4D98B] rounded-lg hover:bg-slate-50 dark:hover:bg-[#080D14] cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Emblem SVG</span>
              </button>
              <button
                type="button"
                onClick={() => downloadMintableEmblemMetadata(emblemSha256, repoDossier.metadata.owner)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#D6AD55]/40 bg-white dark:bg-[#101B2A] text-[#080D14] dark:text-[#F4D98B] rounded-lg hover:bg-slate-50 dark:hover:bg-[#080D14] cursor-pointer whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Mintable JSON</span>
              </button>
              <button
                type="button"
                onClick={handleSyncRepoCapital}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F2F5F8] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg cursor-pointer whitespace-nowrap shrink-0"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>
                  {busyAction === 'repo'
                    ? 'Syncing...'
                    : repoDossier.status.ledgerBalancesLoaded
                      ? 'Re-Sync Repo & Vault'
                      : 'Sync & Fund UNIFIED7 Ledger'}
                </span>
              </button>
            </div>
          </div>

          <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-8 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
            {/* Left 6 cols: Banking Clearing Rails, Card Network Tokens & 24 Official Deeds/PDFs */}
            <div className="lg:col-span-6 space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 text-xs">
                <div className="pb-3 border-b border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="text-slate-500 dark:text-slate-400">Manulife Bank Primary Chequing (*5740)</div>
                  <div className="font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                    {repoDossier.metadata.manulifePrimaryChequing.label}
                  </div>
                  <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    Transit {repoDossier.metadata.manulifePrimaryChequing.transit} / Inst {repoDossier.metadata.manulifePrimaryChequing.institutionNumber} · {repoDossier.metadata.manulifePrimaryChequing.accountMasked}
                  </div>
                  <div className="font-mono text-[#9B702A] dark:text-[#D6AD55]">
                    {repoDossier.metadata.manulifePrimaryChequing.settlementRail}
                  </div>
                </div>

                <div className="pb-3 border-b border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="text-slate-500 dark:text-slate-400">Manulife Auto-Deposit (*8920) &amp; RBC Wire</div>
                  <div className="font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                    {repoDossier.metadata.rbcIntermediary.bankName} ({repoDossier.metadata.rbcIntermediary.swiftBic})
                  </div>
                  <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    Bank ID {repoDossier.metadata.rbcIntermediary.bankId} · Credit {repoDossier.metadata.rbcIntermediary.creditAccountMasked}
                  </div>
                  <div className="font-mono text-[#9B702A] dark:text-[#D6AD55]">
                    Manulife {repoDossier.metadata.manulifeInstitution.accountMasked} ({repoDossier.metadata.manulifeInstitution.transit}) · {repoDossier.metadata.interacHub.railId}
                  </div>
                </div>

                <div className="pb-3 border-b border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="text-slate-500 dark:text-slate-400">Wise Multi-Currency API (Profile {repoDossier.metadata.wiseInstitution.profileId})</div>
                  <div className="font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                    {repoDossier.metadata.wiseInstitution.bankName}
                  </div>
                  <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    Acct {repoDossier.metadata.wiseInstitution.accountId} · ABA {repoDossier.metadata.wiseInstitution.routingNumber}
                  </div>
                  <div className="font-mono text-emerald-700 dark:text-emerald-400">
                    {repoDossier.metadata.wiseInstitution.multiCurrencySummary}
                  </div>
                </div>

                <div className="pb-3 border-b border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="text-slate-500 dark:text-slate-400">Synchronized Registry &amp; Lynx RTGS</div>
                  <div className="font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                    {repoDossier.status.registryWalletsCount} Wallets · {repoDossier.status.registryHoldingsCount} Holdings · {repoDossier.status.registryBankRailsCount} Bank Rails
                  </div>
                  <div className="font-mono text-slate-600 dark:text-slate-300">
                    {repoDossier.metadata.interacHub.lynxRtgsRail}
                  </div>
                  <div className="font-mono text-[#9B702A] dark:text-[#D6AD55]">
                    Host: {repoDossier.metadata.productionHost}
                  </div>
                </div>
              </div>

              {/* Card Rails & Security Hardware */}
              <div className="text-xs space-y-2 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div className="font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                  Issued Card Rails &amp; Infrastructure Security
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono text-slate-600 dark:text-slate-300">
                  {repoDossier.metadata.cardRails.map((card) => (
                    <div key={card.maskedPan}>
                      <div className="font-medium text-[#080D14] dark:text-[#F2F5F8]">{card.network}</div>
                      <div className="tabular-nums text-[#9B702A] dark:text-[#D6AD55]">{card.maskedPan}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{card.tokenization}</div>
                    </div>
                  ))}
                </div>
                <div className="text-slate-500 dark:text-slate-400 pt-1">
                  {repoDossier.metadata.infrastructureIntegrations.slice(1).join(' · ')}
                </div>
              </div>

              {emblemSha256 && (
                <div className="text-xs pb-4 border-b border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400">Mintable Emblem SVG SHA-256: </span>
                  <span className="font-mono text-[#080D14] dark:text-[#F4D98B] break-all">{emblemSha256}</span>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                    <FileText className="w-3.5 h-3.5 text-[#9B702A] dark:text-[#D6AD55]" />
                    <span>Official Deeds, Void Cheque, Receipts &amp; Reports ({repoDossier.deedsAndReports.length})</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAllDeeds((s) => !s)}
                    className="text-xs text-[#9B702A] dark:text-[#D6AD55] hover:underline cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {showAllDeeds ? 'Show Fewer' : `View All ${repoDossier.deedsAndReports.length} PDFs`}
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
                  {displayedDeeds.map((d) => (
                    <a
                      key={d.path}
                      href={d.githubUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100 dark:border-slate-800/80 text-xs hover:text-[#9B702A] dark:hover:text-[#F4D98B] transition-colors truncate"
                    >
                      <span className="font-mono truncate text-[#080D14] dark:text-[#F2F5F8]">{d.filename}</span>
                      <ExternalLink className="w-3 h-3 shrink-0 text-[#9B702A] dark:text-[#D6AD55]" />
                    </a>
                  ))}
                </div>
              </div>
            </div>

            {/* Right 6 cols: Institutional Proof of Backing + IP Ownership & M&A LOI Dossier */}
            <div className="lg:col-span-6 lg:pl-8 pt-6 lg:pt-0 space-y-6">
              {activeProof && (
                <div className="space-y-4 pb-6 border-b border-slate-200 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#9B702A] dark:text-[#D6AD55]" />
                      <div>
                        <h3 className="text-sm font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                          Institutional Proof of Backing
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {activeProof.name} · {activeProof.backingType}
                        </p>
                      </div>
                    </div>
                    <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 overflow-hidden text-xs">
                      <button
                        type="button"
                        onClick={() => setProofTab('USDF')}
                        className={`px-3 py-1.5 font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                          proofTab === 'USDF'
                            ? 'bg-[#101B2A] text-[#F4D98B] dark:bg-[#D6AD55] dark:text-[#080D14]'
                            : 'bg-white dark:bg-[#080D14] text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        USDF (T-Bills)
                      </button>
                      <button
                        type="button"
                        onClick={() => setProofTab('XAUT')}
                        className={`px-3 py-1.5 font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                          proofTab === 'XAUT'
                            ? 'bg-[#101B2A] text-[#F4D98B] dark:bg-[#D6AD55] dark:text-[#080D14]'
                            : 'bg-white dark:bg-[#080D14] text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        XAUT (Gold)
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3 text-xs border-y border-slate-200 dark:border-slate-800 py-3">
                    <div>
                      <div className="text-slate-500 dark:text-slate-400">Beneficial Owner</div>
                      <div className="font-semibold text-[#080D14] dark:text-[#F2F5F8] mt-0.5 truncate">{activeProof.owner}</div>
                    </div>
                    <div>
                      <div className="text-slate-500 dark:text-slate-400">Circulation / Weight</div>
                      <div className="font-mono tabular-nums font-semibold text-[#080D14] dark:text-[#F4D98B] mt-0.5">
                        {activeProof.totalCirculation}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500 dark:text-slate-400">Auditor</div>
                      <div className="font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                        {activeProof.auditFirm}
                      </div>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {activeProof.holdings.map((h) => (
                      <div key={h.id} className="py-2 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-mono font-medium text-[#080D14] dark:text-[#F2F5F8]">{h.id}</div>
                          <div className="text-slate-500 dark:text-slate-400 truncate">
                            {h.description} · {h.identifier}
                          </div>
                        </div>
                        <div className="font-mono tabular-nums font-semibold text-[#080D14] dark:text-[#F2F5F8] shrink-0">
                          {h.amount}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Custodian: <span className="text-[#080D14] dark:text-[#F2F5F8] font-medium">{activeProof.custodian}</span>
                  </div>
                </div>
              )}

              {/* Sole Creator IP Ownership & Strategic M&A Deal Dossier */}
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                      Sole Creator IP Ownership &amp; Strategic M&amp;A Dossier
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {repoDossier.ipDeclaration.projectName} · Effective {repoDossier.ipDeclaration.effectiveDate}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyIpDeclaration}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#D6AD55]/40 rounded-lg hover:bg-slate-50 dark:hover:bg-[#080D14] text-[#080D14] dark:text-[#F4D98B] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedIpDecl ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedIpDecl ? 'Declaration Copied' : 'Copy IP Declaration'}</span>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-3 border-y border-slate-200 dark:border-slate-800 py-3">
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Fast-Track Valuation</div>
                    <div className="font-mono tabular-nums font-semibold text-[#080D14] dark:text-[#F4D98B] mt-0.5">
                      {repoDossier.strategicDealDossier.targetValuationUsd}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Cash at Close</div>
                    <div className="font-mono tabular-nums font-semibold text-[#080D14] dark:text-[#F2F5F8] mt-0.5">
                      {repoDossier.strategicDealDossier.cashAtCloseUsd}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Exclusivity</div>
                    <div className="font-mono tabular-nums font-semibold text-[#080D14] dark:text-[#F2F5F8] mt-0.5">
                      {repoDossier.strategicDealDossier.exclusivityDays} Days
                    </div>
                  </div>
                </div>

                <div className="space-y-1 text-slate-600 dark:text-slate-300">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Sole Legal Titleholder: </span>
                    <span className="font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                      {repoDossier.ipDeclaration.soleOwner} ({repoDossier.ipDeclaration.jurisdiction})
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Lead M&amp;A Advisor: </span>
                    <span className="font-medium text-[#080D14] dark:text-[#F2F5F8]">
                      {repoDossier.strategicDealDossier.leadAdvisor}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Protected IP Scope: </span>
                    <span>{repoDossier.ipDeclaration.coveredAssets.join(' · ')}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Institutional Buyer Syndicate: </span>
                    <span>{repoDossier.strategicDealDossier.institutionalLeads.join(' · ')}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Currency Accounts Table (Separate Balances Preserved) */}
      <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#080D14] dark:text-[#F2F5F8]">Separate Currency & Asset Accounts</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              CAD, USD, and foreign currency balances remain strictly segregated until an explicit FX or trade execution occurs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('accounts')}
            className="text-xs font-medium text-[#9B702A] dark:text-[#D6AD55] hover:underline whitespace-nowrap cursor-pointer"
          >
            Manage & Fund Accounts
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#080D14]/60">
                <th className="py-3 px-6 font-medium">Account</th>
                <th className="py-3 px-4 font-medium">Currency · Type</th>
                <th className="py-3 px-4 font-medium text-right">Available</th>
                <th className="py-3 px-4 font-medium text-right">Reserved / Pending</th>
                <th className="py-3 px-6 font-medium text-right">Est. Value ({portfolio.reportingCurrency})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {[...fiatAccounts, ...digitalAccounts].map((acc) => {
                const resPlusPend = Number(acc.reservedFormatted) + Number(acc.pendingFormatted);
                return (
                  <tr key={acc.id} className="hover:bg-slate-50/70 dark:hover:bg-[#080D14]/50 transition-colors">
                    <td className="py-3 px-6">
                      <div className="font-medium text-[#080D14] dark:text-[#F2F5F8]">{acc.name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">{acc.code}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {acc.currency} · {acc.kind === 'fiat' ? 'Fiat' : acc.kind === 'digital_internal' ? 'Internal Digital' : 'Crypto Custody'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#080D14] dark:text-[#F2F5F8]">
                      {acc.availableFormatted} {acc.currency}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {resPlusPend.toFixed(acc.decimals)} {acc.currency}
                    </td>
                    <td className="py-3 px-6 text-right font-mono tabular-nums text-[#080D14] dark:text-[#F2F5F8]">
                      {acc.estimatedValueReporting !== null
                        ? `${portfolio.reportingCurrency} ${Number(acc.estimatedValueReporting).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                        : 'Price unavailable'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Asset Allocation, Currency Exposure & Cost-Basis / Tax Performance */}
      {analytics && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                Asset Allocation & Currency Exposure
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">{analytics.reportingCurrency}</span>
            </div>

            {analytics.allocation.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Fund or sync accounts to compute live portfolio allocation weights.
              </p>
            ) : (
              <div className="space-y-3">
                {analytics.allocation.slice(0, 7).map((item) => (
                  <div key={`${item.label}-${item.currency}`} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-700 dark:text-slate-300 truncate">{item.label}</span>
                      <span className="font-mono tabular-nums text-[#080D14] dark:text-[#F2F5F8] shrink-0 ml-2">
                        {analytics.reportingCurrency} {Number(item.valueFormatted).toLocaleString(undefined, { minimumFractionDigits: 2 })} ({item.sharePct}%)
                      </span>
                    </div>
                    <div className="h-1.5 bg-slate-100 dark:bg-[#080D14] rounded-sm overflow-hidden">
                      <div
                        className="h-full bg-[#101B2A] dark:bg-[#D6AD55]"
                        style={{ width: `${Math.min(100, Math.max(2, Number(item.sharePct)))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Fiat Cash</div>
                <div className="font-mono tabular-nums font-medium mt-0.5">{Number(analytics.currencyExposure.fiat).toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Stablecoins</div>
                <div className="font-mono tabular-nums font-medium mt-0.5">{Number(analytics.currencyExposure.stablecoins).toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Crypto</div>
                <div className="font-mono tabular-nums font-medium mt-0.5">{Number(analytics.currencyExposure.crypto).toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">U7D Reserve</div>
                <div className="font-mono tabular-nums font-medium mt-0.5">{Number(analytics.currencyExposure.internalDigital).toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#080D14] dark:text-[#F2F5F8]">
                Realized / Unrealized P&L & Tax Cost-Basis
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    downloadWithAuth(
                      `/portfolio/tax-export?format=csv&currency=${encodeURIComponent(portfolio.reportingCurrency)}`,
                      'unified7-tax-cost-basis.csv'
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-[#080D14] cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Tax CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadWithAuth(
                      `/portfolio/tax-export?format=json&currency=${encodeURIComponent(portfolio.reportingCurrency)}`,
                      'unified7-tax-cost-basis.json'
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-[#080D14] cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Tax JSON</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4 border-y border-slate-100 dark:border-slate-800 py-3 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Realized P&L</div>
                <div className={`font-mono tabular-nums font-semibold mt-0.5 ${Number(analytics.performance.realizedGainLoss) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                  {analytics.reportingCurrency} {analytics.performance.realizedGainLoss}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Unrealized P&L</div>
                <div className={`font-mono tabular-nums font-semibold mt-0.5 ${Number(analytics.performance.unrealizedGainLoss) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                  {analytics.reportingCurrency} {analytics.performance.unrealizedGainLoss}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Execution Fees</div>
                <div className="font-mono tabular-nums font-semibold mt-0.5 text-[#080D14] dark:text-[#F2F5F8]">
                  {analytics.reportingCurrency} {analytics.performance.totalFeesPaid}
                </div>
              </div>
            </div>

            {analytics.performance.costBasisPositions.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Average cost-basis lots and tax disposition events populate automatically as trades settle.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {analytics.performance.costBasisPositions.map((pos) => (
                  <div key={pos.asset} className="py-2 flex items-center justify-between">
                    <div>
                      <span className="font-mono font-medium text-[#080D14] dark:text-[#F2F5F8]">{pos.asset}</span>
                      <span className="text-slate-500 ml-2 font-mono">
                        Qty {pos.trackedQty} · Avg {pos.avgCostReporting}
                      </span>
                    </div>
                    <span className={`font-mono tabular-nums ${Number(pos.unrealizedGainReporting) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                      {pos.unrealizedGainReporting} {analytics.reportingCurrency}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Live Market Observations & Recent Notifications */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-[#080D14] dark:text-[#F2F5F8]">Live Market & FX Observations</h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">CoinGecko · Frankfurter ECB</span>
          </div>
          {keyPrices.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
              No cached observations yet. Click Refresh Live Prices above to fetch current quotes.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {keyPrices.map((p) => (
                <div key={p.pair} className="py-2.5 flex items-center justify-between text-sm">
                  <div>
                    <div className="font-mono font-medium text-[#080D14] dark:text-[#F2F5F8]">{p.pair}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {p.source} · {p.freshness} · {new Date(p.observedAt).toLocaleTimeString()}
                    </div>
                  </div>
                  <div className="font-mono tabular-nums font-medium text-[#080D14] dark:text-[#F2F5F8]">
                    {Number(p.priceDecimal).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-semibold text-[#080D14] dark:text-[#F2F5F8]">Verified Activity & Folder Vault</h2>
              <div className="flex items-center gap-3">
                {portfolio.notifications.some((n) => n.is_read === 0) && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-[#080D14] dark:hover:text-[#F2F5F8] cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>Mark Read</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('vault')}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9B702A] dark:text-[#D6AD55] hover:underline cursor-pointer"
                >
                  <FolderUp className="w-3.5 h-3.5" />
                  <span>Open Folder Vault</span>
                </button>
              </div>
            </div>

            {portfolio.notifications.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
                No verified financial events recorded yet. Deposit funds, execute a trade, or upload a folder of documents to begin.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {portfolio.notifications.slice(0, 5).map((n) => (
                  <div key={n.id} className={`py-2.5 ${n.is_read === 0 ? 'font-medium' : 'opacity-80'}`}>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#080D14] dark:text-[#F2F5F8]">{n.title}</span>
                      <span className="text-slate-500 dark:text-slate-400 font-mono shrink-0">
                        {new Date(n.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{n.message}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
