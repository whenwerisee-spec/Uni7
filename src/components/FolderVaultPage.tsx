import React, { useEffect, useRef, useState } from 'react';
import { FolderUp, FileText, Search, Download, Wallet, Plus, Folder, Trash2, RefreshCw, Cloud } from 'lucide-react';
import { apiRequest, downloadWithAuth } from '../lib/api';
import {
  downloadDriveFilesForVault,
  getGoogleDriveSessionState,
  listGoogleDriveFiles,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  type GoogleDriveFileItem,
} from '../lib/googleDrive';
import type { VaultFileRecord } from '../types/unified7';

interface FolderVaultPageProps {
  onWalletsImported: () => Promise<void>;
}

interface UploadPayloadItem {
  originalName: string;
  relativePath: string;
  mimeType: string;
  contentBase64: string;
  sizeBytes: number;
  lastModifiedMs?: number;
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

async function readAllDroppedEntries(items: DataTransferItemList): Promise<Array<{ file: File; relativePath: string }>> {
  const collected: Array<{ file: File; relativePath: string }> = [];

  const walkEntry = async (entry: FileSystemEntry, prefix = ''): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
      collected.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : file.name });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const readBatch = (): Promise<FileSystemEntry[]> =>
        new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      let batch = await readBatch();
      while (batch.length > 0) {
        for (const child of batch) {
          await walkEntry(child, prefix ? `${prefix}/${entry.name}` : entry.name);
        }
        batch = await readBatch();
      }
    }
  };

  const entries: FileSystemEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (typeof item.webkitGetAsEntry === 'function') {
      const entry = item.webkitGetAsEntry();
      if (entry) entries.push(entry);
    } else {
      const f = item.getAsFile();
      if (f) collected.push({ file: f, relativePath: f.name });
    }
  }

  for (const e of entries) {
    await walkEntry(e);
  }
  return collected;
}

export const FolderVaultPage: React.FC<FolderVaultPageProps> = ({ onWalletsImported }) => {
  const [categories, setCategories] = useState<string[]>([]);
  const [files, setFiles] = useState<VaultFileRecord[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFile, setSelectedFile] = useState<VaultFileRecord | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Direct Info / Note capture
  const [infoTitle, setInfoTitle] = useState('');
  const [infoBody, setInfoBody] = useState('');
  const [showInfoComposer, setShowInfoComposer] = useState(false);

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Google Drive Direct Sync (in-memory OAuth token only)
  const [driveSession, setDriveSession] = useState(() => getGoogleDriveSessionState());
  const [driveFolderId, setDriveFolderId] = useState('1wkiESreCB8JjCsWht-abfHei79nLWBjp');
  const [driveFiles, setDriveFiles] = useState<GoogleDriveFileItem[]>([]);
  const [selectedDriveIds, setSelectedDriveIds] = useState<Set<string>>(new Set());
  const [driveBusy, setDriveBusy] = useState(false);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  const loadVault = async () => {
    const res = await apiRequest<{ categories: string[]; files: VaultFileRecord[] }>('/vault');
    setCategories(res.categories);
    setFiles(res.files);
    if (selectedFile) {
      const updated = res.files.find((f) => f.id === selectedFile.id) || null;
      setSelectedFile(updated);
    }
  };

  useEffect(() => {
    loadVault().catch((err) => setError(err instanceof Error ? err.message : 'Failed to load Folder Vault'));
  }, []);

  const uploadItems = async (items: Array<{ file: File; relativePath: string }>) => {
    if (items.length === 0) return;
    setUploading(true);
    setError(null);
    setMessage(null);
    try {
      const payload: UploadPayloadItem[] = [];
      for (const { file, relativePath } of items.slice(0, 120)) {
        if (file.size > 15 * 1024 * 1024) continue; // skip >15MB individual blobs safely
        const buf = await file.arrayBuffer();
        payload.push({
          originalName: file.name,
          relativePath: relativePath || file.name,
          mimeType: file.type || 'application/octet-stream',
          contentBase64: arrayBufferToBase64(buf),
          sizeBytes: file.size,
          lastModifiedMs: file.lastModified,
        });
      }
      if (payload.length === 0) throw new Error('No eligible files found in selection (max 15 MB per file).');

      const res = await apiRequest<{ batchId: string; count: number }>('/vault/upload', {
        method: 'POST',
        body: JSON.stringify({ files: payload }),
      });
      await loadVault();
      setMessage(`Uploaded and automatically organized ${res.count} file(s) by detected metadata (batch ${res.batchId}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleFolderOrFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    const arr: Array<{ file: File; relativePath: string }> = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      arr.push({ file: f, relativePath: rel });
    }
    uploadItems(arr);
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const items = await readAllDroppedEntries(e.dataTransfer.items);
    await uploadItems(items);
  };

  const handleSaveInfoNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!infoTitle.trim() || !infoBody.trim()) return;
    const safeName = infoTitle.trim().endsWith('.txt') || infoTitle.trim().endsWith('.md') || infoTitle.trim().endsWith('.json')
      ? infoTitle.trim()
      : `${infoTitle.trim().replace(/\s+/g, '_')}.txt`;
    const blob = new Blob([infoBody], { type: 'text/plain;charset=utf-8' });
    const file = new File([blob], safeName, { type: 'text/plain' });
    await uploadItems([{ file, relativePath: `info_notes/${safeName}` }]);
    setInfoTitle('');
    setInfoBody('');
    setShowInfoComposer(false);
  };

  const handleRecategorize = async (fileId: string, newCat: string) => {
    try {
      await apiRequest(`/vault/${fileId}/category`, {
        method: 'PATCH',
        body: JSON.stringify({ category: newCat }),
      });
      await loadVault();
      setMessage(`Re-assigned file to ${newCat}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update category');
    }
  };

  const handleImportWallets = async (fileId: string) => {
    try {
      const res = await apiRequest<{ imported: number; skipped: number }>(`/vault/${fileId}/import-wallets`, {
        method: 'POST',
      });
      await loadVault();
      await onWalletsImported();
      setMessage(`Imported ${res.imported} wallet address(es) to Watch-Only Registry (${res.skipped} already registered/skipped).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Wallet import failed');
    }
  };

  const handleDeleteFile = async (fileId: string, filename: string) => {
    setError(null);
    try {
      await apiRequest(`/vault/${fileId}`, { method: 'DELETE' });
      if (selectedFile?.id === fileId) setSelectedFile(null);
      await loadVault();
      setMessage(`Deleted ${filename} from vault storage.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleLoadDriveFiles = async (folderOverride?: string) => {
    setDriveBusy(true);
    setError(null);
    try {
      const targetFolder = folderOverride !== undefined ? folderOverride : driveFolderId;
      const items = await listGoogleDriveFiles(targetFolder);
      setDriveFiles(items);
      setSelectedDriveIds(new Set(items.map((f) => f.id)));
      setMessage(`Loaded ${items.length} file(s) from Google Drive${targetFolder ? ` (${targetFolder})` : ''}.`);
    } catch (err) {
      setDriveSession(getGoogleDriveSessionState());
      setError(err instanceof Error ? err.message : 'Unable to list Google Drive files');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleConnectDrive = async () => {
    setDriveBusy(true);
    setError(null);
    setMessage(null);
    try {
      await signInWithGoogleDrive();
      setDriveSession(getGoogleDriveSessionState());
      await handleLoadDriveFiles(driveFolderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive sign-in cancelled or failed');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleDisconnectDrive = async () => {
    await signOutGoogleDrive();
    setDriveSession(getGoogleDriveSessionState());
    setDriveFiles([]);
    setSelectedDriveIds(new Set());
  };

  const handleSyncDriveToVault = async () => {
    const chosen = driveFiles.filter((f) => selectedDriveIds.has(f.id));
    if (chosen.length === 0) return;
    setDriveBusy(true);
    setError(null);
    setMessage(null);
    try {
      const payloads = await downloadDriveFilesForVault(chosen, driveFolderId || 'google_drive');
      if (payloads.length === 0) throw new Error('No downloadable files selected.');
      const res = await apiRequest<{ batchId: string; count: number }>('/vault/upload', {
        method: 'POST',
        body: JSON.stringify({ files: payloads }),
      });
      await loadVault();
      setMessage(`Synced and auto-categorized ${res.count} Google Drive file(s) into Vault (batch ${res.batchId}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive sync failed');
    } finally {
      setDriveBusy(false);
    }
  };

  const filteredFiles = files.filter((f) => {
    const matchesCat = selectedCategory === 'ALL' || f.detected_category === selectedCategory;
    const q = searchQuery.trim().toLowerCase();
    const matchesQuery =
      !q ||
      f.original_name.toLowerCase().includes(q) ||
      f.relative_path.toLowerCase().includes(q) ||
      f.detected_category.toLowerCase().includes(q) ||
      f.currencies_json.toLowerCase().includes(q) ||
      (f.text_preview || '').toLowerCase().includes(q);
    return matchesCat && matchesQuery;
  });

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Folder & Info Ingestion Vault
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Upload entire folders, financial exports, or info notes. UNIFIED7 automatically inspects file headers, schemas, currencies, and wallet addresses to organize everything into structured categories.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {files.length > 0 && (
            <button
              type="button"
              onClick={() => downloadWithAuth('/vault/manifest', 'unified7-vault-manifest.json')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Manifest</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowInfoComposer((s) => !s)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Info / Note</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Select Files</span>
          </button>
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg cursor-pointer whitespace-nowrap"
          >
            <FolderUp className="w-3.5 h-3.5" />
            <span>Upload Folder</span>
          </button>
        </div>
      </div>

      {/* Hidden inputs */}
      <input ref={folderInputRef} type="file" multiple className="hidden" onChange={handleFolderOrFilesSelected} />
      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFolderOrFilesSelected} />

      {message && (
        <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Drag & Drop Folder Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors ${
          isDragging
            ? 'border-teal-600 bg-teal-50/60 dark:bg-teal-950/20'
            : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
        }`}
      >
        <FolderUp className="w-8 h-8 text-slate-400 mx-auto mb-3" />
        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
          {uploading ? 'Scanning Metadata & Organizing Folder...' : 'Drop a Folder or Multiple Files Here'}
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-lg mx-auto">
          Supports nested directories, bank CSV/OFX statements, wallet JSONs, trade receipts, tax forms (T5008/1099), `.env`/configs, database backups, and info notes.
        </p>
      </div>

      {/* Direct Google Drive Folder Sync (Read-Only OAuth Session) */}
      <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Cloud className="w-5 h-5 text-[#D6AD55] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Direct Google Drive Sync (Read-Only)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {driveSession.signedIn
                  ? `Connected as ${driveSession.email || driveSession.displayName} (in-memory OAuth session). Select Drive files to ingest and auto-categorize.`
                  : 'Connect your Google Drive to pull files directly from Principal Sovereign Folder (1wkiESreCB8JjCsWht-abfHei79nLWBjp) or My Drive.'}
              </p>
            </div>
          </div>

          {!driveSession.signedIn ? (
            <button
              type="button"
              onClick={handleConnectDrive}
              disabled={driveBusy}
              className="inline-flex items-center gap-2.5 px-4 py-2 bg-white hover:bg-slate-50 text-[#1f1f1f] border border-[#747775] rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            >
              <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
              </svg>
              <span>{driveBusy ? 'Connecting...' : 'Sign in with Google'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDisconnectDrive}
              className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0 whitespace-nowrap"
            >
              Disconnect Drive
            </button>
          )}
        </div>

        {driveSession.signedIn && (
          <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={driveFolderId}
                onChange={(e) => setDriveFolderId(e.target.value)}
                placeholder="Drive Folder ID (blank for Recent / All My Drive)"
                className="flex-1 px-3 py-2 text-xs font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
              <button
                type="button"
                onClick={() => {
                  setDriveFolderId('1wkiESreCB8JjCsWht-abfHei79nLWBjp');
                  handleLoadDriveFiles('1wkiESreCB8JjCsWht-abfHei79nLWBjp');
                }}
                disabled={driveBusy}
                className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                Principal Folder
              </button>
              <button
                type="button"
                onClick={() => {
                  setDriveFolderId('');
                  handleLoadDriveFiles('');
                }}
                disabled={driveBusy}
                className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                All Drive
              </button>
              <button
                type="button"
                onClick={() => handleLoadDriveFiles()}
                disabled={driveBusy}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-900 dark:bg-slate-800 text-white rounded-lg cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>List Files</span>
              </button>
            </div>

            {driveFiles.length > 0 && (
              <div className="space-y-3">
                <div className="max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800">
                  {driveFiles.map((df) => {
                    const checked = selectedDriveIds.has(df.id);
                    return (
                      <label key={df.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900/50">
                        <span className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setSelectedDriveIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(df.id)) next.delete(df.id);
                                else next.add(df.id);
                                return next;
                              });
                            }}
                          />
                          <span className="font-medium truncate">{df.name}</span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 shrink-0">
                          {df.size ? `${(Number(df.size) / 1024).toFixed(1)} KB` : 'Google Doc/Sheet'}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={driveBusy || selectedDriveIds.size === 0}
                    onClick={handleSyncDriveToVault}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F4D98B] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] disabled:opacity-50 rounded-lg cursor-pointer"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>{driveBusy ? 'Syncing...' : `Sync ${selectedDriveIds.size} Selected Drive File(s) to Vault`}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Direct Info / Metadata Note Composer */}
      {showInfoComposer && (
        <form onSubmit={handleSaveInfoNote} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Capture Info / Raw Metadata Entry</h2>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Title / Filename</label>
            <input
              type="text"
              value={infoTitle}
              onChange={(e) => setInfoTitle(e.target.value)}
              placeholder="e.g., 2026_RBC_Account_Info.txt or Treasury_Wallets.json"
              required
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
              Info Content (addresses, banking notes, CSV rows, or config metadata)
            </label>
            <textarea
              value={infoBody}
              onChange={(e) => setInfoBody(e.target.value)}
              rows={5}
              required
              placeholder="Paste account info, wallet addresses (0x... / bc1...), trade logs, or tax notes..."
              className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowInfoComposer(false)}
              className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-xs font-medium bg-teal-700 text-white rounded-lg cursor-pointer"
            >
              Scan & Store Info
            </button>
          </div>
        </form>
      )}

      {/* Structured Categories + File Grid + Metadata Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Category Tree */}
        <div className="lg:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-1 h-fit">
          <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 px-2 pb-2">
            Structured Categories
          </div>
          <button
            type="button"
            onClick={() => setSelectedCategory('ALL')}
            className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded-lg cursor-pointer ${
              selectedCategory === 'ALL'
                ? 'bg-teal-700 text-white'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <span className="truncate">All Organized Files</span>
            <span className="font-mono tabular-nums">{files.length}</span>
          </button>
          {categories.map((cat) => {
            const count = files.filter((f) => f.detected_category === cat).length;
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium rounded-lg text-left cursor-pointer ${
                  active
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Folder className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  <span className="truncate">{cat}</span>
                </span>
                <span className="font-mono tabular-nums shrink-0">{count}</span>
              </button>
            );
          })}
        </div>

        {/* Organized File List */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search filenames, paths, currencies, or content..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
            </div>
          </div>

          {filteredFiles.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No organized files match this category or search filter yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[560px] overflow-y-auto">
              {filteredFiles.map((f) => {
                const currencies = JSON.parse(f.currencies_json || '[]') as string[];
                const wallets = JSON.parse(f.wallet_addresses_json || '[]') as Array<{ address: string }>;
                const isSelected = selectedFile?.id === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSelectedFile(f)}
                    className={`w-full text-left p-4 transition-colors cursor-pointer ${
                      isSelected ? 'bg-teal-50/70 dark:bg-teal-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-xs text-slate-900 dark:text-slate-100 truncate">
                        {f.original_name}
                      </span>
                      <span className="font-mono text-xs text-slate-500 shrink-0 tabular-nums">
                        {(f.size_bytes / 1024).toFixed(1)} KB
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5 font-mono">
                      {f.relative_path}
                    </div>
                    <div className="text-xs text-teal-700 dark:text-teal-400 mt-1">
                      {f.detected_category} · {f.confidence_score}% match
                      {currencies.length > 0 ? ` · ${currencies.join(', ')}` : ''}
                      {wallets.length > 0 ? ` · ${wallets.length} address(es)` : ''}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Metadata & Content Inspector */}
        <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          {!selectedFile ? (
            <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
              Select any file on the left to inspect its extracted metadata, classification rationale, and content preview.
            </div>
          ) : (
            (() => {
              const reasons = JSON.parse(selectedFile.detection_reasons_json || '[]') as string[];
              const meta = JSON.parse(selectedFile.extracted_metadata_json || '{}') as Record<string, unknown>;
              const wallets = JSON.parse(selectedFile.wallet_addresses_json || '[]') as Array<{ address: string; network: string }>;
              return (
                <div className="space-y-4">
                  <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
                    <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 break-all">
                      {selectedFile.original_name}
                    </div>
                    <div className="text-xs font-mono text-slate-500 mt-0.5 break-all">
                      SHA-256: {selectedFile.sha256.slice(0, 20)}...
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                      Assigned Category ({selectedFile.confidence_score}% confidence)
                    </label>
                    <select
                      value={selectedFile.detected_category}
                      onChange={(e) => handleRecategorize(selectedFile.id, e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                    >
                      {categories.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Detection Rationale</div>
                    <ul className="text-xs text-slate-600 dark:text-slate-400 space-y-1 list-disc pl-4">
                      {reasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>

                  {Boolean(meta.imageDimensions) && (
                    <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
                      Image Dimensions: {(meta.imageDimensions as { width: number; height: number }).width} ×{' '}
                      {(meta.imageDimensions as { width: number; height: number }).height} px
                    </div>
                  )}

                  {Boolean(meta.pdfMeta) && (
                    <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
                      PDF v{(meta.pdfMeta as { version: string; estimatedPages: number; title: string | null }).version} ·{' '}
                      {(meta.pdfMeta as { estimatedPages: number }).estimatedPages} page(s)
                      {(meta.pdfMeta as { title: string | null }).title
                        ? ` · ${(meta.pdfMeta as { title: string }).title}`
                        : ''}
                    </div>
                  )}

                  {Array.isArray(meta.csvHeaders) && Array.isArray(meta.csvSampleRows) && (
                    <div>
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Structured CSV Table ({String(meta.csvRows ?? '')} rows)
                      </div>
                      <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg max-h-40">
                        <table className="w-full text-left text-[11px] font-mono">
                          <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                              {(meta.csvHeaders as string[]).map((h, idx) => (
                                <th key={idx} className="px-2 py-1 font-medium whitespace-nowrap">{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {(meta.csvSampleRows as string[][]).slice(0, 6).map((row, rIdx) => (
                              <tr key={rIdx}>
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx} className="px-2 py-1 whitespace-nowrap text-slate-600 dark:text-slate-300">{cell}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Extracted Metadata</div>
                    <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 overflow-x-auto max-h-36">
                      {JSON.stringify({ ...meta, csvSampleRows: undefined }, null, 2)}
                    </pre>
                  </div>

                  {wallets.length > 0 && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => handleImportWallets(selectedFile.id)}
                        className="w-full py-2 px-3 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        <span>Import {wallets.length} Detected Wallet(s) to Registry</span>
                      </button>
                    </div>
                  )}

                  <div>
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Content Preview</div>
                    <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 overflow-auto max-h-44 whitespace-pre-wrap break-words">
                      {selectedFile.text_preview}
                    </pre>
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => downloadWithAuth(`/vault/${selectedFile.id}/download`, selectedFile.original_name)}
                      className="flex-1 py-2 px-3 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteFile(selectedFile.id, selectedFile.original_name)}
                      className="py-2 px-3 text-xs font-medium border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              );
            })()
          )}
        </div>
      </div>
    </div>
  );
};
