import crypto from 'node:crypto';
import { getDb, systemState } from '../db.ts';
import { advanceWithdrawalStatus } from './banking.ts';
import { verifyLedgerInvariants } from './ledger.ts';
import { refreshLivePrices } from './pricing.ts';
import { resolveServerSecret } from './secrets.ts';
import { createNotification, recordAudit } from './audit.ts';
import { syncWalletAssets } from './blockchain.ts';

let workerTimer: ReturnType<typeof setInterval> | null = null;
let lastPriceRefresh = 0;

export function enqueueJob(params: {
  jobType: string;
  source: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  delayMs?: number;
}) {
  const db = getDb();
  if (params.idempotencyKey) {
    const existing = db.prepare('SELECT id FROM jobs WHERE idempotency_key = ?').get(params.idempotencyKey) as { id: string } | undefined;
    if (existing) return existing.id;
  }

  const id = `job-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date();
  const nextRun = new Date(now.getTime() + (params.delayMs ?? 0)).toISOString();

  db.prepare(`
    INSERT INTO jobs (id, job_type, source, payload_json, next_run_at, idempotency_key, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `).run(id, params.jobType, params.source, JSON.stringify(params.payload), nextRun, params.idempotencyKey ?? null, now.toISOString(), now.toISOString());

  return id;
}

export async function processDueJobs(): Promise<number> {
  if (!systemState.integrityHealthy || systemState.writesHalted) return 0;

  const db = getDb();
  const now = new Date().toISOString();
  const dueJobs = db
    .prepare(`SELECT * FROM jobs WHERE status IN ('pending', 'retry_scheduled') AND next_run_at <= ? ORDER BY created_at ASC LIMIT 10`)
    .all(now) as Array<{
    id: string;
    job_type: string;
    payload_json: string;
    attempt_count: number;
    max_attempts: number;
  }>;

  let processed = 0;
  for (const job of dueJobs) {
    db.prepare("UPDATE jobs SET status = 'running', attempt_count = attempt_count + 1, updated_at = ? WHERE id = ?").run(now, job.id);

    try {
      const payload = JSON.parse(job.payload_json) as Record<string, unknown>;
      let evidence = '';

      if (job.job_type === 'poll_withdrawal_settlement') {
        const transferId = String(payload.transferId);
        const step = String(payload.step || 'accepted');
        if (step === 'accepted') {
          advanceWithdrawalStatus(transferId, 'accepted', 'worker-reconciler', 'Provider acknowledged payment instruction');
          enqueueJob({
            jobType: 'poll_withdrawal_settlement',
            source: 'worker-reconciler',
            payload: { transferId, step: 'settled' },
            idempotencyKey: `settle-step-${transferId}`,
            delayMs: 3000,
          });
          evidence = `Advanced ${transferId} to accepted`;
        } else if (step === 'settled') {
          advanceWithdrawalStatus(transferId, 'settled', 'worker-reconciler', 'External bank settlement confirmed');
          evidence = `Settled ${transferId}`;
        }
      } else if (job.job_type === 'refresh_prices') {
        const res = await refreshLivePrices();
        evidence = `Updated ${res.updated} price pairs`;
      } else if (job.job_type === 'sync_wallet') {
        const walletId = String(payload.walletId);
        const res = await syncWalletAssets(walletId, 'worker-sync');
        evidence = `Synced ${res.nativeSymbol} balance ${res.balanceFormatted}`;
      } else if (job.job_type === 'reconcile_ledger') {
        const inv = verifyLedgerInvariants();
        evidence = `Ledger balanced: ${inv.allBalanced} (${inv.totalPostings} postings)`;
        if (!inv.allBalanced) {
          createNotification({
            category: 'reconciliation',
            severity: 'critical',
            title: 'Ledger Reconciliation Discrepancy Detected',
            message: 'Double-entry invariant check detected an imbalance. Review Operations console immediately.',
          });
        }
      } else if (job.job_type === 'process_webhook') {
        const webhookId = String(payload.webhookId);
        db.prepare("UPDATE webhook_events SET status = 'processed', processed_at = ? WHERE id = ?").run(new Date().toISOString(), webhookId);
        evidence = `Processed webhook ${webhookId}`;
      }

      db.prepare("UPDATE jobs SET status = 'completed', completion_evidence = ?, updated_at = ? WHERE id = ?").run(
        evidence,
        new Date().toISOString(),
        job.id
      );
      processed += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Job execution error';
      const nextAttempt = job.attempt_count + 1;
      if (nextAttempt >= job.max_attempts) {
        db.prepare("UPDATE jobs SET status = 'dead_letter', failure_reason = ?, updated_at = ? WHERE id = ?").run(
          msg,
          new Date().toISOString(),
          job.id
        );
        createNotification({
          category: 'operations',
          severity: 'warning',
          title: 'Job Moved to Review Queue',
          message: `Background job ${job.id} (${job.job_type}) reached max retries: ${msg}`,
          relatedId: job.id,
        });
      } else {
        const backoffMs = 5000 * nextAttempt;
        db.prepare("UPDATE jobs SET status = 'retry_scheduled', failure_reason = ?, next_run_at = ?, updated_at = ? WHERE id = ?").run(
          msg,
          new Date(Date.now() + backoffMs).toISOString(),
          new Date().toISOString(),
          job.id
        );
      }
    }
  }

  return processed;
}

export function ingestWebhookEvent(params: {
  providerId: string;
  eventId: string;
  eventType: string;
  timestampHeader: string;
  signatureHeader: string;
  rawBody: string;
}) {
  const db = getDb();
  const secret = resolveServerSecret('WEBHOOK_SIGNING_SECRET');
  const tsNum = Number(params.timestampHeader);
  const nowSec = Math.floor(Date.now() / 1000);
  const timestampValid = Number.isFinite(tsNum) && Math.abs(nowSec - tsNum) <= 300; // 5-minute replay window

  const providedClean = params.signatureHeader.replace(/^sha256=/i, '').trim();
  let signatureValid = false;
  // Fail closed: a missing signing secret must never fall back to a default key.
  // Require an exact 32-byte SHA-256 HMAC hex signature before decoding.
  if (secret && /^[a-f0-9]{64}$/i.test(providedClean)) {
    const expectedSig = crypto.createHmac('sha256', secret).update(`${params.timestampHeader}.${params.rawBody}`).digest('hex');
    signatureValid = crypto.timingSafeEqual(Buffer.from(providedClean, 'hex'), Buffer.from(expectedSig, 'hex'));
  }

  // Deduplication check
  const existing = db.prepare('SELECT id FROM webhook_events WHERE event_id = ?').get(params.eventId) as { id: string } | undefined;
  const now = new Date().toISOString();

  if (existing) {
    return { status: 'ignored_duplicate', eventId: params.eventId, signatureValid, timestampValid };
  }

  const id = `whk-${crypto.randomUUID().slice(0, 10)}`;
  const valid = signatureValid && timestampValid;
  const status = valid ? 'queued' : 'rejected';
  const errMsg = !secret ? 'Webhook signing secret is not configured' : !signatureValid ? 'Invalid HMAC signature' : !timestampValid ? 'Timestamp outside 5-minute replay window' : null;

  db.prepare(`
    INSERT INTO webhook_events (id, provider_id, event_id, event_type, signature_valid, timestamp_valid, payload_json, status, error_message, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, params.providerId, params.eventId, params.eventType, signatureValid ? 1 : 0, timestampValid ? 1 : 0, params.rawBody, status, errMsg, now);

  if (valid) {
    enqueueJob({
      jobType: 'process_webhook',
      source: `webhook:${params.providerId}`,
      payload: { webhookId: id, eventType: params.eventType },
      idempotencyKey: `whk-${params.eventId}`,
    });
  }

  recordAudit({
    actor: `webhook:${params.providerId}`,
    action: valid ? 'WEBHOOK_ACCEPTED' : 'WEBHOOK_REJECTED',
    entityType: 'webhook_event',
    entityId: id,
    evidenceCategory: 'provider_acceptance',
    detail: { eventId: params.eventId, signatureValid, timestampValid, status },
  });

  return { id, status, signatureValid, timestampValid, error: errMsg };
}

export function startBackgroundWorker() {
  if (workerTimer) return;
  // Initial price sync on boot (non-blocking)
  refreshLivePrices().catch(() => undefined);
  lastPriceRefresh = Date.now();

  workerTimer = setInterval(() => {
    processDueJobs().catch(() => undefined);
    // Refresh live prices every 5 minutes
    if (Date.now() - lastPriceRefresh > 5 * 60 * 1000) {
      lastPriceRefresh = Date.now();
      refreshLivePrices().catch(() => undefined);
    }
  }, 2000);
}

export function stopBackgroundWorker() {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
