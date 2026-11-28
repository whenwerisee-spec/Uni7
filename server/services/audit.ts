import crypto from 'node:crypto';
import { getDb } from '../db.ts';

export function recordAudit(params: {
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  evidenceCategory:
    | 'internal_ledger'
    | 'provider_submission'
    | 'provider_acceptance'
    | 'execution_confirmation'
    | 'blockchain_observation'
    | 'blockchain_confirmation'
    | 'bank_settlement'
    | 'security_control'
    | 'vault_ingestion'
    | 'system_recovery';
  detail: Record<string, unknown>;
}): string {
  const db = getDb();
  const id = `aud-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, evidence_category, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, params.actor, params.action, params.entityType, params.entityId, params.evidenceCategory, JSON.stringify(params.detail), now);
  return id;
}

export function createNotification(params: {
  category: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  relatedId?: string;
}): string {
  const db = getDb();
  const id = `ntf-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO notifications (id, category, severity, title, message, related_id, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, params.category, params.severity, params.title, params.message, params.relatedId ?? null, now);
  return id;
}
