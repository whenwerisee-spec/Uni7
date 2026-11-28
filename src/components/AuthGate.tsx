import React, { useState } from 'react';
import { Lock, ShieldCheck, KeyRound, AlertCircle } from 'lucide-react';
import { apiRequest, setSessionToken } from '../lib/api';
import type { AuthStatus } from '../types/unified7';
import { SovereignEmblem } from './SovereignEmblem';

interface AuthGateProps {
  status: AuthStatus;
  onAuthenticated: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ status, onAuthenticated }) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [displayName, setDisplayName] = useState(status.displayName || 'Marcel Laframboise');
  const [email, setEmail] = useState(status.email || 'whenwerisee@gmail.com');
  const [enableMfa, setEnableMfa] = useState(true);
  const [mfaCode, setMfaCode] = useState('');
  const [requiresMfa, setRequiresMfa] = useState(false);
  const [provisionedSecret, setProvisionedSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; mfaProvisioningSecret: string | null }>('/auth/claim', {
        method: 'POST',
        body: JSON.stringify({ password, displayName, email, enableMfa }),
      });
      setSessionToken(res.token);
      if (res.mfaProvisioningSecret) {
        setProvisionedSecret(res.mfaProvisioningSecret);
      } else {
        onAuthenticated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Principal setup failed');
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ requiresMfa: boolean; token?: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password, mfaCode: requiresMfa ? mfaCode : undefined }),
      });
      if (res.requiresMfa) {
        setRequiresMfa(true);
      } else if (res.token) {
        setSessionToken(res.token);
        onAuthenticated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  if (provisionedSecret) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F2F5F8] dark:bg-[#080D14] p-6">
        <div className="w-full max-w-lg bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-[#D6AD55]/30 rounded-xl p-8">
          <div className="flex items-center gap-3 text-[#9B702A] dark:text-[#D6AD55] mb-4">
            <ShieldCheck className="w-6 h-6" />
            <h1 className="text-xl font-semibold text-[#080D14] dark:text-[#F2F5F8]">Principal Control Claimed</h1>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-5">
            Save this TOTP Multi-Factor Authentication secret in your authenticator app before continuing. You will use it to sign in and authorize high-impact trades or bank withdrawals.
          </p>
          <div className="bg-[#F2F5F8] dark:bg-[#080D14] border border-slate-200 dark:border-slate-800 rounded-lg p-4 mb-6">
            <div className="text-xs text-slate-500 dark:text-slate-400 mb-1">TOTP Secret Key (Base32)</div>
            <div className="font-mono text-sm font-medium text-[#080D14] dark:text-[#F2F5F8] break-all select-all">
              {provisionedSecret}
            </div>
          </div>
          <button
            type="button"
            onClick={onAuthenticated}
            className="w-full py-2.5 px-4 bg-[#101B2A] hover:bg-[#080D14] text-[#F2F5F8] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] text-sm font-semibold rounded-lg transition-colors cursor-pointer"
          >
            Enter UNIFIED7 Hub
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F2F5F8] dark:bg-[#080D14] p-6">
      <div className="w-full max-w-md bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-[#D6AD55]/30 rounded-xl p-8">
        <div className="mb-6 flex flex-col items-center text-center border-b border-slate-200 dark:border-slate-800 pb-6">
          <SovereignEmblem size={68} className="mb-3" />
          <h1 className="text-2xl font-bold tracking-[0.14em] text-[#080D14] dark:text-[#F2F5F8]">
            UNIFIED7
          </h1>
          <div className="text-xs font-medium tracking-wide text-[#9B702A] dark:text-[#D6AD55] mt-1">
            Your Wealth. Your Control. Our Technology.
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-3 leading-relaxed">
            {status.claimed
              ? 'Authenticate with your Principal credentials to unlock accounts, trading, banking rails, plugins, and vault storage.'
              : 'First-run setup: claim Principal ownership and configure encrypted server-side authentication.'}
          </p>
        </div>

        {error && (
          <div className="mb-5 p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {!status.claimed ? (
          <form onSubmit={handleClaim} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Principal Display Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg text-[#080D14] dark:text-[#F2F5F8] focus:outline-none focus:ring-2 focus:ring-[#D6AD55]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Principal Email
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg text-[#080D14] dark:text-[#F2F5F8] focus:outline-none focus:ring-2 focus:ring-[#D6AD55]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Master Principal Password (min 8 chars)
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg text-[#080D14] dark:text-[#F2F5F8] focus:outline-none focus:ring-2 focus:ring-[#D6AD55]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Confirm Password
              </label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg text-[#080D14] dark:text-[#F2F5F8] focus:outline-none focus:ring-2 focus:ring-[#D6AD55]"
              />
            </div>
            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={enableMfa}
                onChange={(e) => setEnableMfa(e.target.checked)}
                className="rounded border-slate-300 text-[#D6AD55] focus:ring-[#D6AD55]"
              />
              <span>Enable TOTP Multi-Factor Authentication (Recommended)</span>
            </label>
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 bg-[#101B2A] hover:bg-[#080D14] text-[#F2F5F8] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] disabled:opacity-50 text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <KeyRound className="w-4 h-4" />
              <span>{loading ? 'Securing Vault...' : 'Claim Principal Control'}</span>
            </button>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Principal Password
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoFocus
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg text-[#080D14] dark:text-[#F2F5F8] focus:outline-none focus:ring-2 focus:ring-[#D6AD55]"
              />
            </div>
            {requiresMfa && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  6-Digit Authenticator Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="000000"
                  required
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg text-[#080D14] dark:text-[#F2F5F8] focus:outline-none focus:ring-2 focus:ring-[#D6AD55]"
                />
              </div>
            )}
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 bg-[#101B2A] hover:bg-[#080D14] text-[#F2F5F8] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] disabled:opacity-50 text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Lock className="w-4 h-4" />
              <span>{loading ? 'Verifying...' : requiresMfa ? 'Verify MFA & Unlock' : 'Unlock UNIFIED7'}</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
