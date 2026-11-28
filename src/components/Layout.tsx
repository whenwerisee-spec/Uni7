import React, { useState } from 'react';
import {
  LayoutDashboard,
  Wallet,
  ArrowLeftRight,
  Landmark,
  FolderKanban,
  BookOpenCheck,
  ShieldAlert,
  Coins,
  Sun,
  Moon,
  LogOut,
  Menu,
  X,
  Upload,
  Blocks,
  Scale,
} from 'lucide-react';
import { SovereignEmblem } from './SovereignEmblem';
import { PWAInstallButton } from './PWAControls';

export type NavSection =
  | 'overview'
  | 'accounts'
  | 'wallets'
  | 'trade'
  | 'banking'
  | 'vault'
  | 'plugins'
  | 'dealroom'
  | 'ledger'
  | 'operations';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'accounts', label: 'Accounts & FX', icon: Coins },
  { id: 'wallets', label: 'Wallets & Assets', icon: Wallet },
  { id: 'trade', label: 'Trade & Swap', icon: ArrowLeftRight },
  { id: 'banking', label: 'Banking & Cash-Out', icon: Landmark },
  { id: 'vault', label: 'Folder Vault', icon: FolderKanban },
  { id: 'plugins', label: 'Plugins & Connectors', icon: Blocks },
  { id: 'dealroom', label: 'Deal Room & Legal', icon: Scale },
  { id: 'ledger', label: 'Ledger & Audit', icon: BookOpenCheck },
  { id: 'operations', label: 'Operations & Security', icon: ShieldAlert },
];

interface LayoutProps {
  activeTab: NavSection;
  onSelectTab: (tab: NavSection) => void;
  reportingCurrency: string;
  onChangeReportingCurrency: (ccy: string) => void;
  principalName: string;
  darkMode: boolean;
  onToggleDark: () => void;
  onLogout: () => void;
  unreadNotifications: number;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({
  activeTab,
  onSelectTab,
  reportingCurrency,
  onChangeReportingCurrency,
  principalName,
  darkMode,
  onToggleDark,
  onLogout,
  unreadNotifications,
  children,
}) => {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const activeLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Overview';

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-[#101B2A] border-r border-slate-200 dark:border-slate-800">
      <div className="px-5 py-5 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <SovereignEmblem size={40} className="shrink-0" />
          <div className="min-w-0">
            <div className="text-base font-bold tracking-[0.12em] text-[#080D14] dark:text-[#F2F5F8] whitespace-nowrap">
              UNIFIED7
            </div>
            <div className="text-[11px] text-[#9B702A] dark:text-[#D6AD55] font-medium truncate">
              {principalName}
            </div>
          </div>
        </div>
        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-2.5 leading-snug">
          Your Wealth. Your Control. Our Technology.
        </div>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary Navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectTab(item.id);
                setMobileNavOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-[#101B2A] text-[#F4D98B] dark:bg-[#D6AD55] dark:text-[#080D14]'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#080D14]/60 hover:text-[#080D14] dark:hover:text-[#F2F5F8]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
              {item.id === 'operations' && unreadNotifications > 0 && (
                <span className="ml-auto font-mono text-xs tabular-nums opacity-85">
                  {unreadNotifications}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div>
          <label htmlFor="reporting-ccy" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
            Reporting Currency
          </label>
          <select
            id="reporting-ccy"
            value={reportingCurrency}
            onChange={(e) => onChangeReportingCurrency(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#F2F5F8] dark:bg-[#080D14] border border-slate-200 dark:border-slate-700 rounded-md text-[#080D14] dark:text-[#F2F5F8]"
          >
            {['CAD', 'USD', 'EUR', 'GBP'].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={onToggleDark}
            aria-label="Toggle theme"
            className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-[#080D14] transition-colors cursor-pointer whitespace-nowrap"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{darkMode ? 'Platinum' : 'Obsidian'}</span>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-[#080D14] transition-colors cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Lock</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F2F5F8] dark:bg-[#080D14] text-[#080D14] dark:text-[#F2F5F8]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 h-full relative z-10">{sidebarContent}</div>
          <div
            className="flex-1 bg-[#080D14]/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
            className="absolute top-4 right-4 z-20 p-2 rounded-lg bg-white dark:bg-[#101B2A] text-[#080D14] dark:text-[#F2F5F8]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#101B2A]/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-6 py-3.5 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm whitespace-nowrap truncate">
              <SovereignEmblem size={22} className="shrink-0" />
              <span className="font-semibold tracking-[0.08em] text-[#080D14] dark:text-[#F2F5F8]">UNIFIED7</span>
              <span className="text-slate-400" aria-hidden="true">/</span>
              <span className="text-slate-600 dark:text-slate-300">{activeLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => onSelectTab('vault')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F2F5F8] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload Folder & Info</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-[1360px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
};
