import React, { useEffect, useState } from 'react';
import { Download, WifiOff } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, install } = usePWAInstall();
  if (!isInstallable) return null;

  return (
    <button
      type="button"
      onClick={() => {
        install().catch(() => undefined);
      }}
      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#D6AD55]/60 text-[#9B702A] dark:text-[#F4D98B] hover:bg-[#D6AD55]/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
    >
      <Download className="w-3.5 h-3.5" />
      <span>Install App</span>
    </button>
  );
};

export const OfflineIndicator: React.FC = () => {
  const [isOffline, setIsOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#101B2A] text-[#F4D98B] border border-[#D6AD55]/50 rounded-lg shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline mode — cached view active. Sync resumes automatically when connected.</span>
    </div>
  );
};
