import { useCallback, useEffect, useState } from 'react';
import { apiRequest, getSessionToken, setSessionToken } from './lib/api';
import type { AuthStatus, PortfolioResponse } from './types/unified7';
import { AuthGate } from './components/AuthGate';
import { Layout, type NavSection } from './components/Layout';
import { OverviewPage } from './components/OverviewPage';
import { AccountsPage } from './components/AccountsPage';
import { WalletsAssetsPage } from './components/WalletsAssetsPage';
import { TradeFxPage } from './components/TradeFxPage';
import { BankingPage } from './components/BankingPage';
import { FolderVaultPage } from './components/FolderVaultPage';
import { PluginsPage } from './components/PluginsPage';
import { DealRoomPage } from './components/DealRoomPage';
import { LedgerAuditPage } from './components/LedgerAuditPage';
import { OperationsSecurityPage } from './components/OperationsSecurityPage';
import { OfflineIndicator } from './components/PWAControls';

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authenticated, setAuthenticated] = useState<boolean>(Boolean(getSessionToken()));
  const [portfolio, setPortfolio] = useState<PortfolioResponse | null>(null);
  const [activeTab, setActiveTab] = useState<NavSection>('overview');
  const [reportingCurrency, setReportingCurrency] = useState('CAD');
  const [darkMode, setDarkMode] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [darkMode]);

  const fetchAuthStatus = useCallback(async () => {
    const status = await apiRequest<AuthStatus>('/auth/status');
    setAuthStatus(status);
    setReportingCurrency(status.reportingCurrency || 'CAD');
  }, []);

  const fetchPortfolio = useCallback(
    async (ccyOverride?: string) => {
      const ccy = ccyOverride || reportingCurrency;
      const data = await apiRequest<PortfolioResponse>(`/portfolio?currency=${encodeURIComponent(ccy)}`);
      setPortfolio(data);
    },
    [reportingCurrency]
  );

  useEffect(() => {
    fetchAuthStatus().catch((err) => setLoadError(err instanceof Error ? err.message : 'Unable to reach UNIFIED7 API'));
  }, [fetchAuthStatus]);

  useEffect(() => {
    if (authenticated) {
      fetchPortfolio().catch((err) => setLoadError(err instanceof Error ? err.message : 'Unable to load portfolio'));
    }
  }, [authenticated, fetchPortfolio]);

  const handleChangeReportingCurrency = async (ccy: string) => {
    setReportingCurrency(ccy);
    await apiRequest('/principal/settings', {
      method: 'PATCH',
      body: JSON.stringify({ reportingCurrency: ccy }),
    });
    await fetchPortfolio(ccy);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on lock
    }
    setSessionToken(null);
    setAuthenticated(false);
    setPortfolio(null);
    await fetchAuthStatus();
  };

  if (loadError && !authStatus) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6 text-sm text-rose-700 dark:text-rose-400">
        {loadError}
      </div>
    );
  }

  if (!authStatus) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6 text-sm text-slate-500">
        Initializing UNIFIED7 Sovereign Runtime...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <AuthGate
        status={authStatus}
        onAuthenticated={() => {
          setAuthenticated(true);
        }}
      />
    );
  }

  if (!portfolio) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6 text-sm text-slate-500">
        Loading UNIFIED7 Financial Ledger...
      </div>
    );
  }

  const unreadCount = portfolio.notifications.filter((n) => n.is_read === 0).length;

  return (
    <Layout
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      reportingCurrency={portfolio.reportingCurrency}
      onChangeReportingCurrency={handleChangeReportingCurrency}
      principalName={portfolio.principal.displayName}
      darkMode={darkMode}
      onToggleDark={() => setDarkMode((d) => !d)}
      onLogout={handleLogout}
      unreadNotifications={unreadCount}
    >
      {activeTab === 'overview' && (
        <OverviewPage
          portfolio={portfolio}
          onRefresh={() => fetchPortfolio()}
          onNavigate={setActiveTab}
        />
      )}
      {activeTab === 'accounts' && (
        <AccountsPage portfolio={portfolio} onRefresh={() => fetchPortfolio()} />
      )}
      {activeTab === 'wallets' && (
        <WalletsAssetsPage onPortfolioChanged={() => fetchPortfolio()} />
      )}
      {activeTab === 'trade' && (
        <TradeFxPage portfolio={portfolio} onRefresh={() => fetchPortfolio()} />
      )}
      {activeTab === 'banking' && (
        <BankingPage portfolio={portfolio} onRefresh={() => fetchPortfolio()} />
      )}
      {activeTab === 'vault' && (
        <FolderVaultPage onWalletsImported={() => fetchPortfolio()} />
      )}
      {activeTab === 'plugins' && (
        <PluginsPage
          portfolio={portfolio}
          onRefreshPortfolio={() => fetchPortfolio()}
          onNavigateBanking={() => setActiveTab('banking')}
        />
      )}
      {activeTab === 'dealroom' && <DealRoomPage />}
      {activeTab === 'ledger' && (
        <LedgerAuditPage onRefreshPortfolio={() => fetchPortfolio()} />
      )}
      {activeTab === 'operations' && (
        <OperationsSecurityPage
          mfaEnabled={portfolio.principal.mfaEnabled}
          onRefreshPortfolio={() => fetchPortfolio()}
        />
      )}
      <OfflineIndicator />
    </Layout>
  );
}
