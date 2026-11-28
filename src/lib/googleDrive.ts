import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

// Strictly in-memory OAuth access token cache (never stored in localStorage or sessionStorage)
let cachedDriveAccessToken: string | null = null;
let cachedDriveUser: User | null = null;

onAuthStateChanged(auth, (user) => {
  cachedDriveUser = user;
  if (!user) {
    cachedDriveAccessToken = null;
  }
});

export interface GoogleDriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface VaultDrivePayloadItem {
  originalName: string;
  relativePath: string;
  mimeType: string;
  contentBase64: string;
  sizeBytes: number;
  lastModifiedMs?: number;
}

export function getGoogleDriveSessionState(): {
  signedIn: boolean;
  email: string | null;
  displayName: string | null;
  hasToken: boolean;
} {
  const user = auth.currentUser || cachedDriveUser;
  return {
    signedIn: Boolean(user && cachedDriveAccessToken),
    email: user?.email || null,
    displayName: user?.displayName || null,
    hasToken: Boolean(cachedDriveAccessToken),
  };
}

export async function signInWithGoogleDrive(): Promise<{
  email: string | null;
  displayName: string | null;
}> {
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/drive.readonly');
  provider.setCustomParameters({ prompt: 'consent select_account' });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Google Drive read permission token was not returned by Google OAuth.');
  }
  cachedDriveAccessToken = credential.accessToken;
  cachedDriveUser = result.user;

  return {
    email: result.user.email,
    displayName: result.user.displayName,
  };
}

export async function signOutGoogleDrive(): Promise<void> {
  cachedDriveAccessToken = null;
  cachedDriveUser = null;
  await signOut(auth);
}

function getDriveTokenOrThrow(): string {
  if (!cachedDriveAccessToken) {
    throw new Error('Sign in with Google Drive first to obtain a temporary read-only session token.');
  }
  return cachedDriveAccessToken;
}

export async function listGoogleDriveFiles(folderId?: string): Promise<GoogleDriveFileItem[]> {
  const token = getDriveTokenOrThrow();
  const cleanFolder = folderId?.trim();
  const query = cleanFolder
    ? `'${cleanFolder.replace(/'/g, '')}' in parents and trashed = false`
    : 'trashed = false';

  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q', query);
  url.searchParams.set('pageSize', '60');
  url.searchParams.set('orderBy', 'modifiedTime desc');
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('includeItemsFromAllDrives', 'true');
  url.searchParams.set('fields', 'files(id,name,mimeType,size,modifiedTime,webViewLink)');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (res.status === 401 || res.status === 403) {
    cachedDriveAccessToken = null;
    throw new Error('Google Drive authorization expired or insufficient permissions. Please sign in with Google again.');
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google Drive API error (${res.status}): ${errText.slice(0, 180)}`);
  }

  const data = (await res.json()) as { files?: GoogleDriveFileItem[] };
  return (data.files || []).filter((f) => f.mimeType !== 'application/vnd.google-apps.folder');
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const GOOGLE_WORKSPACE_EXPORT_MAP: Record<string, { exportMime: string; ext: string }> = {
  'application/vnd.google-apps.document': { exportMime: 'text/plain', ext: '.txt' },
  'application/vnd.google-apps.spreadsheet': { exportMime: 'text/csv', ext: '.csv' },
  'application/vnd.google-apps.presentation': { exportMime: 'application/pdf', ext: '.pdf' },
  'application/vnd.google-apps.script': { exportMime: 'application/vnd.google-apps.script+json', ext: '.json' },
};

export async function downloadDriveFilesForVault(
  files: GoogleDriveFileItem[],
  folderLabel = 'google_drive'
): Promise<VaultDrivePayloadItem[]> {
  const token = getDriveTokenOrThrow();
  const payloads: VaultDrivePayloadItem[] = [];

  for (const f of files.slice(0, 40)) {
    const exportSpec = GOOGLE_WORKSPACE_EXPORT_MAP[f.mimeType];
    const targetUrl = exportSpec
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}/export?mimeType=${encodeURIComponent(exportSpec.exportMime)}`
      : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?alt=media`;

    const res = await fetch(targetUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) continue;

    const buf = await res.arrayBuffer();
    if (buf.byteLength > 15 * 1024 * 1024) continue;

    const hasExt = /\.[a-zA-Z0-9]{2,6}$/.test(f.name);
    const finalName = exportSpec && !hasExt ? `${f.name}${exportSpec.ext}` : f.name;
    const finalMime = exportSpec ? exportSpec.exportMime : f.mimeType || 'application/octet-stream';

    payloads.push({
      originalName: finalName,
      relativePath: `${folderLabel}/${finalName}`,
      mimeType: finalMime,
      contentBase64: arrayBufferToBase64(buf),
      sizeBytes: buf.byteLength,
      lastModifiedMs: f.modifiedTime ? Date.parse(f.modifiedTime) : Date.now(),
    });
  }

  return payloads;
}
