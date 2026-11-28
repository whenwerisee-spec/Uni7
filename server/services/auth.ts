import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db.ts';
import { decryptSecretString, encryptSecretString } from './secrets.ts';
import { recordAudit } from './audit.ts';

// Rate limiter for login attempts
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function checkLoginRateLimit(ip: string): void {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return;
  }
  rec.count += 1;
  if (rec.count > 12) {
    throw new Error('Too many authentication attempts. Try again in 15 minutes.');
  }
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// RFC 6238 TOTP (6 digits, 30s window, ±1 step drift)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(secretBase32: string, stepOffset = 0): string {
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const key = base32Decode(secretBase32);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secretBase32: string, code: string): boolean {
  const clean = code.trim();
  if (!/^\d{6}$/.test(clean)) return false;
  for (const offset of [-1, 0, 1]) {
    if (generateTotpCode(secretBase32, offset) === clean) return true;
  }
  return false;
}

export function getAuthStatus() {
  const db = getDb();
  const principal = db.prepare('SELECT id, display_name, email, password_hash, mfa_enabled, reporting_currency, daily_withdrawal_limit_minor, max_order_usd_minor, privacy_retention_days FROM principal_config WHERE id = ?').get('principal-1') as {
    id: string;
    display_name: string;
    email: string;
    password_hash: string | null;
    mfa_enabled: number;
    reporting_currency: string;
    daily_withdrawal_limit_minor: string;
    max_order_usd_minor: string;
    privacy_retention_days: number;
  } | undefined;

  const envPasscodeSet = Boolean(process.env.UNIFIED7_PRINCIPAL_PASSCODE && process.env.UNIFIED7_PRINCIPAL_PASSCODE.trim().length > 0);
  const claimed = Boolean(principal?.password_hash) || envPasscodeSet;

  return {
    claimed,
    envPasscodeActive: envPasscodeSet,
    mfaEnabled: Boolean(principal?.mfa_enabled),
    displayName: principal?.display_name || 'Sovereign Principal',
    email: principal?.email || 'whenwerisee@gmail.com',
    reportingCurrency: principal?.reporting_currency || 'CAD',
    dailyWithdrawalLimitFormatted: (Number(principal?.daily_withdrawal_limit_minor || '5000000') / 100).toFixed(2),
    maxOrderUsdFormatted: (Number(principal?.max_order_usd_minor || '25000000') / 100).toFixed(2),
    privacyRetentionDays: principal?.privacy_retention_days ?? 2555,
  };
}

function logAccess(eventType: string, outcome: string, ip: string, detail: string) {
  const db = getDb();
  db.prepare(`
    INSERT INTO access_logs (id, event_type, outcome, ip_address, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(`log-${crypto.randomUUID().slice(0, 10)}`, eventType, outcome, ip, detail, new Date().toISOString());
}

export function claimPrincipalAccount(params: {
  password: string;
  displayName?: string;
  email?: string;
  enableMfa?: boolean;
  ip: string;
  userAgent: string;
}) {
  const db = getDb();
  const status = getAuthStatus();
  if (status.claimed) {
    throw new Error('Principal credentials are already claimed. Please sign in.');
  }
  if (!params.password || params.password.length < 8) {
    throw new Error('Principal password must be at least 8 characters.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(params.password, salt);
  let mfaSecretEnc: string | null = null;
  let mfaSecretPlain: string | null = null;

  if (params.enableMfa) {
    mfaSecretPlain = base32Encode(crypto.randomBytes(20));
    mfaSecretEnc = JSON.stringify(encryptSecretString(mfaSecretPlain));
  }

  const now = new Date().toISOString();
  // Claim the uninitialized principal row atomically. The earlier status
  // check is useful for UX, but is not sufficient against concurrent requests.
  const claimResult = db.prepare(`
    UPDATE principal_config
    SET display_name = ?, email = ?, password_hash = ?, password_salt = ?,
        mfa_secret_enc = ?, mfa_enabled = ?, updated_at = ?
    WHERE id = 'principal-1' AND password_hash IS NULL
  `).run(
    params.displayName?.trim() || 'Sovereign Principal',
    params.email?.trim() || 'whenwerisee@gmail.com',
    hash,
    salt,
    mfaSecretEnc,
    params.enableMfa ? 1 : 0,
    now
  );
  if (Number(claimResult.changes) !== 1) {
    throw new Error('Principal credentials were claimed by another request. Please sign in.');
  }

  const session = issueSession('principal-1', true, params.ip, params.userAgent);
  logAccess('PRINCIPAL_CLAIM', 'success', params.ip, 'Initial principal account claimed');
  recordAudit({
    actor: 'principal-1',
    action: 'PRINCIPAL_CLAIMED',
    entityType: 'principal',
    entityId: 'principal-1',
    evidenceCategory: 'security_control',
    detail: { mfaEnabled: Boolean(params.enableMfa) },
  });

  return { token: session.token, expiresAt: session.expiresAt, mfaProvisioningSecret: mfaSecretPlain };
}

export function loginPrincipal(params: {
  password: string;
  mfaCode?: string;
  ip: string;
  userAgent: string;
}) {
  checkLoginRateLimit(params.ip);
  const db = getDb();
  const principal = db.prepare('SELECT * FROM principal_config WHERE id = ?').get('principal-1') as {
    id: string;
    password_hash: string | null;
    password_salt: string | null;
    mfa_secret_enc: string | null;
    mfa_enabled: number;
  } | undefined;

  const envPasscode = process.env.UNIFIED7_PRINCIPAL_PASSCODE?.trim();
  let passwordValid = false;

  if (envPasscode && envPasscode.length > 0) {
    const a = crypto.createHash('sha256').update(params.password).digest();
    const b = crypto.createHash('sha256').update(envPasscode).digest();
    passwordValid = crypto.timingSafeEqual(a, b);
  } else if (principal?.password_hash && principal.password_salt) {
    const attemptHash = hashPassword(params.password, principal.password_salt);
    passwordValid = timingSafeHexEqual(attemptHash, principal.password_hash);
  }

  if (!passwordValid) {
    logAccess('LOGIN', 'denied', params.ip, 'Invalid principal password');
    throw new Error('Invalid principal credentials.');
  }

  let mfaVerified = true;
  if (principal?.mfa_enabled && principal.mfa_secret_enc) {
    if (!params.mfaCode) {
      return { requiresMfa: true as const };
    }
    const parsed = JSON.parse(principal.mfa_secret_enc) as { ciphertext: string; iv: string; authTag: string };
    const secret = decryptSecretString(parsed.ciphertext, parsed.iv, parsed.authTag);
    if (!verifyTotpCode(secret, params.mfaCode)) {
      logAccess('LOGIN_MFA', 'denied', params.ip, 'Invalid MFA code');
      throw new Error('Invalid MFA verification code.');
    }
    mfaVerified = true;
  }

  const session = issueSession('principal-1', mfaVerified, params.ip, params.userAgent);
  logAccess('LOGIN', 'success', params.ip, 'Principal session authenticated');
  return { requiresMfa: false as const, token: session.token, expiresAt: session.expiresAt };
}

function issueSession(principalId: string, mfaVerified: boolean, ip: string, userAgent: string) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 12 * 60 * 60 * 1000).toISOString();

  db.prepare(`
    INSERT INTO sessions (token_hash, principal_id, mfa_verified, expires_at, ip_address, user_agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(tokenHash, principalId, mfaVerified ? 1 : 0, expiresAt, ip, userAgent, now.toISOString());

  return { token, expiresAt };
}

export function enableOrRotateMfa(principalId: string, actor: string) {
  const db = getDb();
  const secret = base32Encode(crypto.randomBytes(20));
  const enc = JSON.stringify(encryptSecretString(secret));
  db.prepare('UPDATE principal_config SET mfa_secret_enc = ?, mfa_enabled = 1, updated_at = ? WHERE id = ?').run(
    enc,
    new Date().toISOString(),
    principalId
  );
  recordAudit({
    actor,
    action: 'MFA_ENABLED_OR_ROTATED',
    entityType: 'principal',
    entityId: principalId,
    evidenceCategory: 'security_control',
    detail: { mfaEnabled: true },
  });
  return { secret, currentPreviewCode: generateTotpCode(secret) };
}

export function verifyHighImpactAuthorization(principalId: string, passwordOrMfa?: string): boolean {
  const db = getDb();
  const principal = db.prepare('SELECT password_hash, password_salt, mfa_secret_enc, mfa_enabled FROM principal_config WHERE id = ?').get(principalId) as {
    password_hash: string | null;
    password_salt: string | null;
    mfa_secret_enc: string | null;
    mfa_enabled: number;
  } | undefined;
  if (!principal) return false;
  if (!passwordOrMfa || !passwordOrMfa.trim()) return false;

  const input = passwordOrMfa.trim();
  if (principal.mfa_enabled && principal.mfa_secret_enc && /^\d{6}$/.test(input)) {
    const parsed = JSON.parse(principal.mfa_secret_enc) as { ciphertext: string; iv: string; authTag: string };
    const secret = decryptSecretString(parsed.ciphertext, parsed.iv, parsed.authTag);
    if (verifyTotpCode(secret, input)) return true;
  }

  const envPasscode = process.env.UNIFIED7_PRINCIPAL_PASSCODE?.trim();
  if (envPasscode) {
    const a = crypto.createHash('sha256').update(input).digest();
    const b = crypto.createHash('sha256').update(envPasscode).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (principal.password_hash && principal.password_salt) {
    return timingSafeHexEqual(hashPassword(input, principal.password_salt), principal.password_hash);
  }
  return false;
}

export interface AuthenticatedRequest extends Request {
  principalId?: string;
  sessionTokenHash?: string;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Invalid bearer token' });
    return;
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const db = getDb();
  const session = db.prepare('SELECT principal_id, expires_at FROM sessions WHERE token_hash = ?').get(tokenHash) as {
    principal_id: string;
    expires_at: string;
  } | undefined;

  if (!session || new Date(session.expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'Session expired or invalid' });
    return;
  }

  req.principalId = session.principal_id;
  req.sessionTokenHash = tokenHash;
  next();
}
