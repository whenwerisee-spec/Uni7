import crypto from 'node:crypto';
import { assertWritesAllowed, getDb } from '../db.ts';
import { recordAudit } from './audit.ts';
import { UNIFIED7_IP_DECLARATION, UNIFIED7_REPO_METADATA } from './repoProfile.ts';

export interface DealRoomConfigRow {
  id: string;
  target_valuation_usd: string;
  valuation_range_usd: string;
  cash_at_close_usd: string;
  exclusivity_days: number;
  lead_advisor: string;
  buyer_acquirer: string;
  loi_notes: string;
  ip_signed_at: string | null;
  ip_signer_name: string | null;
  ip_signature_hash: string | null;
  updated_at: string;
}

export interface DealRoomLeadRow {
  id: string;
  firm_name: string;
  category: string;
  status: string;
  contact_name: string | null;
  target_ticket_usd: string | null;
  notes: string | null;
  updated_at: string;
}

export function getDealRoomState() {
  const db = getDb();
  const config = db.prepare('SELECT * FROM deal_room_config WHERE id = ?').get('deal-1') as unknown as DealRoomConfigRow;
  const leads = db.prepare('SELECT * FROM deal_room_leads ORDER BY updated_at DESC, firm_name ASC').all() as unknown as DealRoomLeadRow[];

  return {
    config,
    leads,
    legalProfile: {
      fullLegalName: UNIFIED7_REPO_METADATA.fullLegalName,
      displayOwner: UNIFIED7_REPO_METADATA.owner,
      primaryEmail: UNIFIED7_REPO_METADATA.primaryEmail,
      alertEmail: UNIFIED7_REPO_METADATA.alertEmail,
      uid: UNIFIED7_REPO_METADATA.uid,
      jurisdiction: UNIFIED7_REPO_METADATA.jurisdiction,
      manulifePrimaryChequing: UNIFIED7_REPO_METADATA.manulifePrimaryChequing,
      manulifeInstitution: UNIFIED7_REPO_METADATA.manulifeInstitution,
      rbcIntermediary: UNIFIED7_REPO_METADATA.rbcIntermediary,
      wiseInstitution: UNIFIED7_REPO_METADATA.wiseInstitution,
      interacHub: UNIFIED7_REPO_METADATA.interacHub,
      ipDeclaration: UNIFIED7_IP_DECLARATION,
    },
  };
}

export function updateDealRoomConfig(params: {
  targetValuationUsd?: string;
  valuationRangeUsd?: string;
  cashAtCloseUsd?: string;
  exclusivityDays?: number;
  leadAdvisor?: string;
  buyerAcquirer?: string;
  loiNotes?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const current = db.prepare('SELECT * FROM deal_room_config WHERE id = ?').get('deal-1') as unknown as DealRoomConfigRow | undefined;
  if (!current) throw new Error('Deal Room configuration missing');

  const next = {
    targetValuationUsd: params.targetValuationUsd?.trim() || current.target_valuation_usd,
    valuationRangeUsd: params.valuationRangeUsd?.trim() || current.valuation_range_usd,
    cashAtCloseUsd: params.cashAtCloseUsd?.trim() || current.cash_at_close_usd,
    exclusivityDays: Math.min(365, Math.max(7, Number(params.exclusivityDays ?? current.exclusivity_days) || 30)),
    leadAdvisor: params.leadAdvisor?.trim() || current.lead_advisor,
    buyerAcquirer: params.buyerAcquirer?.trim() || current.buyer_acquirer,
    loiNotes: params.loiNotes?.trim() || current.loi_notes,
  };

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE deal_room_config
    SET target_valuation_usd = ?, valuation_range_usd = ?, cash_at_close_usd = ?,
        exclusivity_days = ?, lead_advisor = ?, buyer_acquirer = ?, loi_notes = ?, updated_at = ?
    WHERE id = 'deal-1'
  `).run(
    next.targetValuationUsd,
    next.valuationRangeUsd,
    next.cashAtCloseUsd,
    next.exclusivityDays,
    next.leadAdvisor,
    next.buyerAcquirer,
    next.loiNotes,
    now
  );

  recordAudit({
    actor: params.actor,
    action: 'DEAL_ROOM_LOI_UPDATED',
    entityType: 'deal_room',
    entityId: 'deal-1',
    evidenceCategory: 'security_control',
    detail: next,
  });

  return db.prepare('SELECT * FROM deal_room_config WHERE id = ?').get('deal-1') as unknown as DealRoomConfigRow;
}

export function signIpDeclaration(signerName: string, actor: string) {
  assertWritesAllowed();
  const db = getDb();
  const cleanName = signerName.trim();
  if (cleanName.length < 3) {
    throw new Error('Full legal signer name is required to digitally attest the IP Ownership Declaration.');
  }

  const signedAt = new Date().toISOString();
  const signatureHash = crypto
    .createHash('sha256')
    .update(`${cleanName}|${UNIFIED7_IP_DECLARATION.projectName}|${signedAt}|${UNIFIED7_IP_DECLARATION.declarationText}`)
    .digest('hex');

  db.prepare(`
    UPDATE deal_room_config
    SET ip_signed_at = ?, ip_signer_name = ?, ip_signature_hash = ?, updated_at = ?
    WHERE id = 'deal-1'
  `).run(signedAt, cleanName, signatureHash, signedAt);

  recordAudit({
    actor,
    action: 'IP_OWNERSHIP_ATTESTED',
    entityType: 'deal_room',
    entityId: 'deal-1',
    evidenceCategory: 'security_control',
    detail: { signerName: cleanName, signedAt, signatureHash },
  });

  return db.prepare('SELECT * FROM deal_room_config WHERE id = ?').get('deal-1') as unknown as DealRoomConfigRow;
}

export function upsertDealLead(params: {
  id?: string;
  firmName: string;
  category: string;
  status: string;
  contactName?: string;
  targetTicketUsd?: string;
  notes?: string;
  actor: string;
}) {
  assertWritesAllowed();
  const db = getDb();
  const firm = params.firmName.trim();
  if (!firm) throw new Error('Firm name is required');
  const now = new Date().toISOString();

  if (params.id) {
    const existing = db.prepare('SELECT id FROM deal_room_leads WHERE id = ?').get(params.id) as { id: string } | undefined;
    if (!existing) throw new Error('Institutional lead not found');
    db.prepare(`
      UPDATE deal_room_leads
      SET firm_name = ?, category = ?, status = ?, contact_name = ?, target_ticket_usd = ?, notes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      firm,
      params.category.trim() || 'Strategic Acquirer',
      params.status.trim() || 'Outreach Pending',
      params.contactName?.trim() || null,
      params.targetTicketUsd?.trim() || null,
      params.notes?.trim() || null,
      now,
      params.id
    );
    recordAudit({
      actor: params.actor,
      action: 'DEAL_LEAD_UPDATED',
      entityType: 'deal_room_lead',
      entityId: params.id,
      evidenceCategory: 'security_control',
      detail: { firmName: firm, status: params.status },
    });
    return db.prepare('SELECT * FROM deal_room_leads WHERE id = ?').get(params.id) as unknown as DealRoomLeadRow;
  }

  const id = `lead-${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(`
    INSERT INTO deal_room_leads (id, firm_name, category, status, contact_name, target_ticket_usd, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    firm,
    params.category.trim() || 'Strategic Acquirer',
    params.status.trim() || 'Outreach Pending',
    params.contactName?.trim() || null,
    params.targetTicketUsd?.trim() || null,
    params.notes?.trim() || null,
    now
  );

  recordAudit({
    actor: params.actor,
    action: 'DEAL_LEAD_ADDED',
    entityType: 'deal_room_lead',
    entityId: id,
    evidenceCategory: 'security_control',
    detail: { firmName: firm, status: params.status },
  });

  return db.prepare('SELECT * FROM deal_room_leads WHERE id = ?').get(id) as unknown as DealRoomLeadRow;
}
