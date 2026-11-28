import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertWritesAllowed, getDb, VAULT_DIR } from '../db.ts';
import { recordAudit, createNotification } from './audit.ts';
import { registerWallet } from './blockchain.ts';

export const VAULT_CATEGORIES = [
  'Banking & Statements',
  'Wallets & Keys Registry',
  'Trading & Execution Receipts',
  'Tax & Cost-Basis',
  'Reconciliation & Audit Evidence',
  'Infrastructure & Secrets Config',
  'Backups & Snapshots',
  'General Info & Notes',
] as const;

export type VaultCategory = (typeof VAULT_CATEGORIES)[number];

interface DetectionResult {
  category: VaultCategory;
  confidence: number;
  reasons: string[];
  extractedMetadata: Record<string, unknown>;
  walletAddresses: Array<{ address: string; network: string }>;
  currencies: string[];
  textPreview: string;
}

const KNOWN_CURRENCIES = ['CAD', 'USD', 'EUR', 'GBP', 'CHF', 'AUD', 'JPY', 'BTC', 'ETH', 'SOL', 'USDC', 'USDT', 'U7D'];

function extractWalletAddresses(text: string): Array<{ address: string; network: string }> {
  const found: Array<{ address: string; network: string }> = [];
  const seen = new Set<string>();

  const evmMatches = text.match(/\b0x[a-fA-F0-9]{40}\b/g) || [];
  for (const addr of evmMatches.slice(0, 25)) {
    const key = `ethereum:${addr.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ address: addr, network: 'ethereum' });
    }
  }

  const btcMatches = text.match(/\bbc1[a-zA-HJ-NP-Z0-9]{25,59}\b/g) || [];
  for (const addr of btcMatches.slice(0, 25)) {
    const key = `bitcoin:${addr}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ address: addr, network: 'bitcoin' });
    }
  }

  return found;
}

function extractCurrencies(text: string): string[] {
  const upper = text.toUpperCase();
  return KNOWN_CURRENCIES.filter((c) => new RegExp(`\\b${c}\\b`).test(upper));
}

function parseCsvSummary(text: string): { headers: string[]; rowCount: number } | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return null;
  const first = lines[0];
  if (!first.includes(',')) return null;
  const headers = first.split(',').map((h) => h.replace(/^["']|["']$/g, '').trim()).filter(Boolean);
  if (headers.length < 2) return null;
  return { headers: headers.slice(0, 20), rowCount: lines.length - 1 };
}

export function detectMetadataAndCategorize(params: {
  originalName: string;
  relativePath: string;
  mimeType: string;
  buffer: Buffer;
  sizeBytes: number;
  fileModifiedAt: string;
}): DetectionResult {
  const ext = path.extname(params.originalName).toLowerCase();
  const pathLower = `${params.relativePath} ${params.originalName}`.toLowerCase();
  const isTextLike =
    params.mimeType.startsWith('text/') ||
    ['.json', '.csv', '.tsv', '.md', '.txt', '.log', '.env', '.yml', '.yaml', '.xml', '.ofx', '.qfx', '.sql', '.ts', '.js', '.conf', '.ini', '.toml', '.html'].includes(ext);

  // Decode safe UTF-8 preview (first 16KB for metadata inspection, 1200 chars for preview)
  const rawSlice = params.buffer.subarray(0, 16384);
  let textContent = '';
  if (isTextLike || ext === '.pdf') {
    textContent = rawSlice.toString('utf8').replace(/\0/g, '');
  } else {
    // Check if content is mostly printable ASCII even with unknown extension
    const sample = rawSlice.toString('utf8');
    const printableRatio = sample.replace(/[^\x20-\x7E\r\n\t]/g, '').length / Math.max(1, sample.length);
    if (printableRatio > 0.85) textContent = sample;
  }

  const textLower = textContent.toLowerCase();
  const combined = `${pathLower}\n${textLower}`;
  const walletAddresses = extractWalletAddresses(textContent);
  const currencies = extractCurrencies(`${params.relativePath} ${textContent}`);
  const csvInfo = ext === '.csv' || ext === '.tsv' ? parseCsvSummary(textContent) : null;

  let jsonKeys: string[] = [];
  if (ext === '.json' && textContent.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(params.buffer.toString('utf8')) as Record<string, unknown>;
      jsonKeys = Object.keys(parsed).slice(0, 20);
    } catch {
      // Ignore partial/malformed JSON
    }
  }

  // Score each UNIFIED7 category based on path, extension, MIME, and detected content metadata
  const scores: Record<VaultCategory, { score: number; reasons: string[] }> = {
    'Banking & Statements': { score: 0, reasons: [] },
    'Wallets & Keys Registry': { score: 0, reasons: [] },
    'Trading & Execution Receipts': { score: 0, reasons: [] },
    'Tax & Cost-Basis': { score: 0, reasons: [] },
    'Reconciliation & Audit Evidence': { score: 0, reasons: [] },
    'Infrastructure & Secrets Config': { score: 0, reasons: [] },
    'Backups & Snapshots': { score: 0, reasons: [] },
    'General Info & Notes': { score: 15, reasons: ['Default general info baseline'] },
  };

  if (['.ofx', '.qfx'].includes(ext)) {
    scores['Banking & Statements'].score += 75;
    scores['Banking & Statements'].reasons.push(`Financial statement extension (${ext})`);
  }
  if (/bank|statement|interac|e-?transfer|eft|ach|wire|iban|transit|routing|wise|chequing|checking|rbc|td|bmo|scotiabank|cibc/.test(combined)) {
    scores['Banking & Statements'].score += 48;
    scores['Banking & Statements'].reasons.push('Detected banking/statement keywords or institution metadata');
  }
  if (csvInfo && csvInfo.headers.some((h) => /debit|credit|balance|payee|routing|account/i.test(h))) {
    scores['Banking & Statements'].score += 30;
    scores['Banking & Statements'].reasons.push(`CSV ledger columns detected (${csvInfo.headers.slice(0, 4).join(', ')})`);
  }

  if (walletAddresses.length > 0) {
    scores['Wallets & Keys Registry'].score += 55;
    scores['Wallets & Keys Registry'].reasons.push(`Detected ${walletAddresses.length} blockchain address(es)`);
  }
  if (/wallet|keystore|xpub|bip39|metamask|ledger|trezor|phantom|multisig|rpc|ethereum|solana|bitcoin|address_book/.test(combined)) {
    scores['Wallets & Keys Registry'].score += 40;
    scores['Wallets & Keys Registry'].reasons.push('Detected wallet/blockchain registry metadata');
  }

  if (/trade|order|fill|swap|quote|slippage|execution|fx_conversion|coinbase|kraken|binance|uniswap|exchange|buy|sell/.test(combined)) {
    scores['Trading & Execution Receipts'].score += 45;
    scores['Trading & Execution Receipts'].reasons.push('Detected trading/exchange execution terms');
  }
  if (csvInfo && csvInfo.headers.some((h) => /pair|price|fee|side|executed|filled|order_id/i.test(h))) {
    scores['Trading & Execution Receipts'].score += 35;
    scores['Trading & Execution Receipts'].reasons.push('Detected trade execution CSV schema');
  }

  if (/t5008|1099|schedule\s*3|capital\s*gain|cost\s*basis|tax|cra|irs|fiscal|w-?8ben|w-?9|acb/.test(combined)) {
    scores['Tax & Cost-Basis'].score += 60;
    scores['Tax & Cost-Basis'].reasons.push('Detected tax form or cost-basis keywords');
  }

  if (/audit|reconcil|evidence|ledger|posting|webhook|hmac|settlement_proof|compliance|journal/.test(combined)) {
    scores['Reconciliation & Audit Evidence'].score += 48;
    scores['Reconciliation & Audit Evidence'].reasons.push('Detected audit, ledger, or reconciliation evidence terms');
  }

  if (['.env', '.yml', '.yaml', '.toml', '.ini', '.conf', '.ts', '.js', '.json'].includes(ext) && /env|secret|config|docker|nginx|deploy|runbook|gateway|api_key|endpoint/.test(combined)) {
    scores['Infrastructure & Secrets Config'].score += 55;
    scores['Infrastructure & Secrets Config'].reasons.push('Detected infrastructure/config file structure');
  }

  if (['.db', '.sqlite', '.sqlite3', '.sql', '.bak', '.dump', '.tar', '.zip', '.gz'].includes(ext) || /backup|snapshot|restore|recovery_manifest/.test(combined)) {
    scores['Backups & Snapshots'].score += 65;
    scores['Backups & Snapshots'].reasons.push('Detected database backup or recovery archive format');
  }

  if (['.md', '.txt'].includes(ext) && /readme|info|notes|blueprint|spec|manual|summary/.test(combined)) {
    scores['General Info & Notes'].score += 35;
    scores['General Info & Notes'].reasons.push('Detected documentation or info note structure');
  }

  let bestCategory: VaultCategory = 'General Info & Notes';
  let bestScore = -1;
  for (const cat of VAULT_CATEGORIES) {
    if (scores[cat].score > bestScore) {
      bestScore = scores[cat].score;
      bestCategory = cat;
    }
  }

  const confidence = Math.min(99, Math.max(40, bestScore));
  const reasons = scores[bestCategory].reasons.length > 0 ? scores[bestCategory].reasons : ['Categorized by file signature'];

  // Binary & document signature metadata (PNG, JPEG, PDF)
  let imageDimensions: { width: number; height: number } | null = null;
  if (params.buffer.length >= 24 && params.buffer.toString('ascii', 1, 4) === 'PNG') {
    imageDimensions = {
      width: params.buffer.readUInt32BE(16),
      height: params.buffer.readUInt32BE(20),
    };
  } else if (params.buffer.length >= 4 && params.buffer[0] === 0xff && params.buffer[1] === 0xd8) {
    // Scan JPEG SOF0/SOF2 markers for dimensions
    let offset = 2;
    while (offset + 9 < params.buffer.length) {
      if (params.buffer[offset] !== 0xff) break;
      const marker = params.buffer[offset + 1];
      const len = params.buffer.readUInt16BE(offset + 2);
      if (marker === 0xc0 || marker === 0xc2) {
        imageDimensions = {
          height: params.buffer.readUInt16BE(offset + 5),
          width: params.buffer.readUInt16BE(offset + 7),
        };
        break;
      }
      offset += 2 + len;
    }
  }

  let pdfMeta: { version: string; estimatedPages: number; title: string | null } | null = null;
  if (ext === '.pdf' || params.buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    const fullAscii = params.buffer.toString('latin1');
    const verMatch = fullAscii.match(/%PDF-(\d+\.\d+)/);
    const pageMatches = fullAscii.match(/\/Type\s*\/Page\b/g);
    const titleMatch = fullAscii.match(/\/Title\s*\(([^)]{1,120})\)/);
    pdfMeta = {
      version: verMatch ? verMatch[1] : 'unknown',
      estimatedPages: pageMatches ? pageMatches.length : 1,
      title: titleMatch ? titleMatch[1] : null,
    };
  }

  const csvSampleRows = csvInfo
    ? textContent
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .slice(1, 11)
        .map((line) => line.split(',').map((c) => c.replace(/^["']|["']$/g, '').trim()))
    : null;

  const extractedMetadata: Record<string, unknown> = {
    extension: ext || '(none)',
    mimeType: params.mimeType || 'application/octet-stream',
    folderDepth: params.relativePath.split('/').length - 1,
    topFolder: params.relativePath.includes('/') ? params.relativePath.split('/')[0] : 'root',
    csvHeaders: csvInfo?.headers ?? null,
    csvRows: csvInfo?.rowCount ?? null,
    csvSampleRows,
    jsonKeys: jsonKeys.length > 0 ? jsonKeys : null,
    imageDimensions,
    pdfMeta,
    detectedCurrencies: currencies,
    detectedWalletCount: walletAddresses.length,
    lineCount: textContent ? textContent.split(/\r?\n/).length : null,
  };

  return {
    category: bestCategory,
    confidence,
    reasons,
    extractedMetadata,
    walletAddresses,
    currencies,
    textPreview: textContent ? textContent.slice(0, 1200) : `[Binary file: ${params.mimeType || ext}, ${params.sizeBytes} bytes]`,
  };
}

export function ingestVaultUpload(params: {
  files: Array<{
    originalName: string;
    relativePath: string;
    mimeType: string;
    contentBase64: string;
    sizeBytes: number;
    lastModifiedMs?: number;
  }>;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const batchId = `batch-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const results: Array<Record<string, unknown>> = [];

  const insertStmt = db.prepare(`
    INSERT INTO vault_files (id, batch_id, original_name, relative_path, stored_filename, mime_type, size_bytes, sha256, file_modified_at, detected_category, confidence_score, detection_reasons_json, extracted_metadata_json, text_preview, wallet_addresses_json, currencies_json, imported_to_system, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);

  for (const f of params.files) {
    const safeBase = path.basename(f.originalName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const cleanRelPath = f.relativePath.replace(/\.\./g, '').replace(/^\/+/, '') || safeBase;
    const buffer = Buffer.from(f.contentBase64, 'base64');
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const id = `vf-${crypto.randomUUID().slice(0, 10)}`;
    const storedFilename = `${id}-${safeBase}`;
    const destPath = path.resolve(VAULT_DIR, storedFilename);

    // Strict path traversal confinement check
    if (!destPath.startsWith(VAULT_DIR + path.sep)) {
      throw new Error('Invalid vault storage path');
    }
    fs.writeFileSync(destPath, buffer);

    const modifiedAt = f.lastModifiedMs ? new Date(f.lastModifiedMs).toISOString() : now;
    const detection = detectMetadataAndCategorize({
      originalName: safeBase,
      relativePath: cleanRelPath,
      mimeType: f.mimeType || 'application/octet-stream',
      buffer,
      sizeBytes: buffer.length,
      fileModifiedAt: modifiedAt,
    });

    insertStmt.run(
      id,
      batchId,
      safeBase,
      cleanRelPath,
      storedFilename,
      f.mimeType || 'application/octet-stream',
      buffer.length,
      sha256,
      modifiedAt,
      detection.category,
      detection.confidence,
      JSON.stringify(detection.reasons),
      JSON.stringify(detection.extractedMetadata),
      detection.textPreview,
      JSON.stringify(detection.walletAddresses),
      JSON.stringify(detection.currencies),
      now
    );

    results.push({
      id,
      batchId,
      originalName: safeBase,
      relativePath: cleanRelPath,
      detectedCategory: detection.category,
      confidenceScore: detection.confidence,
      reasons: detection.reasons,
      currencies: detection.currencies,
      walletAddresses: detection.walletAddresses,
      sizeBytes: buffer.length,
      sha256,
    });
  }

  recordAudit({
    actor: params.actor,
    action: 'VAULT_FOLDER_INGESTED',
    entityType: 'vault_batch',
    entityId: batchId,
    evidenceCategory: 'vault_ingestion',
    detail: { fileCount: results.length, categories: Array.from(new Set(results.map((r) => r.detectedCategory))) },
  });

  createNotification({
    category: 'vault',
    severity: 'success',
    title: `Organized ${results.length} File${results.length === 1 ? '' : 's'} by Metadata`,
    message: `Folder upload batch ${batchId} automatically scanned and categorized into structured UNIFIED7 folders.`,
    relatedId: batchId,
  });

  return { batchId, count: results.length, files: results };
}

export function recategorizeVaultFile(fileId: string, newCategory: VaultCategory, actor: string) {
  if (!VAULT_CATEGORIES.includes(newCategory)) {
    throw new Error('Invalid vault category');
  }
  const db = getDb();
  const existing = db.prepare('SELECT id, original_name FROM vault_files WHERE id = ?').get(fileId) as {
    id: string;
    original_name: string;
  } | undefined;
  if (!existing) throw new Error('Vault file not found');

  db.prepare('UPDATE vault_files SET detected_category = ?, confidence_score = 100 WHERE id = ?').run(newCategory, fileId);
  recordAudit({
    actor,
    action: 'VAULT_FILE_RECATEGORIZED',
    entityType: 'vault_file',
    entityId: fileId,
    evidenceCategory: 'vault_ingestion',
    detail: { filename: existing.original_name, newCategory },
  });
}

export function importWalletsFromVaultFile(fileId: string, actor: string): { imported: number; skipped: number } {
  const db = getDb();
  const row = db.prepare('SELECT id, original_name, wallet_addresses_json FROM vault_files WHERE id = ?').get(fileId) as {
    id: string;
    original_name: string;
    wallet_addresses_json: string;
  } | undefined;
  if (!row) throw new Error('Vault file not found');

  const addresses = JSON.parse(row.wallet_addresses_json) as Array<{ address: string; network: string }>;
  let imported = 0;
  let skipped = 0;

  for (const item of addresses) {
    try {
      registerWallet({
        label: `Vault (${row.original_name})`,
        address: item.address,
        network: item.network,
        walletType: 'watch_only',
        registrationSource: `vault:${row.id}`,
        actor,
      });
      imported += 1;
    } catch {
      skipped += 1;
    }
  }

  db.prepare('UPDATE vault_files SET imported_to_system = 1 WHERE id = ?').run(fileId);
  return { imported, skipped };
}

export function deleteVaultFile(fileId: string, actor: string) {
  assertWritesAllowed();
  const db = getDb();
  const row = db.prepare('SELECT id, original_name, stored_filename, detected_category FROM vault_files WHERE id = ?').get(fileId) as {
    id: string;
    original_name: string;
    stored_filename: string;
    detected_category: string;
  } | undefined;
  if (!row) throw new Error('Vault file not found');

  const resolved = path.resolve(VAULT_DIR, row.stored_filename);
  if (resolved.startsWith(VAULT_DIR + path.sep) && fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
  db.prepare('DELETE FROM vault_files WHERE id = ?').run(fileId);

  recordAudit({
    actor,
    action: 'VAULT_FILE_DELETED',
    entityType: 'vault_file',
    entityId: fileId,
    evidenceCategory: 'vault_ingestion',
    detail: { filename: row.original_name, category: row.detected_category },
  });
}

export function buildOrganizedVaultManifest() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM vault_files ORDER BY detected_category ASC, created_at DESC').all() as Array<{
    id: string;
    batch_id: string;
    original_name: string;
    relative_path: string;
    mime_type: string;
    size_bytes: number;
    sha256: string;
    detected_category: string;
    confidence_score: number;
    extracted_metadata_json: string;
    currencies_json: string;
    wallet_addresses_json: string;
    created_at: string;
  }>;

  const grouped: Record<string, Array<Record<string, unknown>>> = {};
  for (const cat of VAULT_CATEGORIES) grouped[cat] = [];
  for (const r of rows) {
    if (!grouped[r.detected_category]) grouped[r.detected_category] = [];
    grouped[r.detected_category].push({
      id: r.id,
      batchId: r.batch_id,
      filename: r.original_name,
      originalRelativePath: r.relative_path,
      mimeType: r.mime_type,
      sizeBytes: r.size_bytes,
      sha256: r.sha256,
      confidenceScore: r.confidence_score,
      currencies: JSON.parse(r.currencies_json || '[]'),
      walletAddresses: JSON.parse(r.wallet_addresses_json || '[]'),
      metadata: JSON.parse(r.extracted_metadata_json || '{}'),
      ingestedAt: r.created_at,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    system: 'UNIFIED7 Folder Vault',
    totalFiles: rows.length,
    categories: grouped,
  };
}
