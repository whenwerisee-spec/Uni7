import React, { useEffect, useState } from 'react';
import {
  Briefcase,
  FileCheck2,
  Landmark,
  Printer,
  Download,
  Plus,
  CheckCircle2,
  Building2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface DealRoomConfig {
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

interface DealRoomLead {
  id: string;
  firm_name: string;
  category: string;
  status: string;
  contact_name: string | null;
  target_ticket_usd: string | null;
  notes: string | null;
  updated_at: string;
}

interface LegalProfile {
  fullLegalName: string;
  displayOwner: string;
  primaryEmail: string;
  alertEmail: string;
  uid: string;
  jurisdiction: string;
  manulifePrimaryChequing: {
    bankName: string;
    label: string;
    transit: string;
    institutionNumber: string;
    accountMasked: string;
    settlementRail: string;
  };
  manulifeInstitution: {
    bankName: string;
    transit: string;
    institutionNumber: string;
    accountMasked: string;
    interacStatus: string;
    virtualVisaMasked: string;
  };
  rbcIntermediary: {
    bankName: string;
    swiftBic: string;
    bankId: string;
    creditAccountMasked: string;
  };
  wiseInstitution: {
    bankName: string;
    accountId: string;
    routingNumber: string;
    profileId: string;
    multiCurrencySummary: string;
  };
  interacHub: {
    railId: string;
    transit: string;
    account: string;
    lynxRtgsRail: string;
  };
  ipDeclaration: {
    soleOwner: string;
    displayOwner: string;
    projectName: string;
    jurisdiction: string;
    effectiveDate: string;
    coveredAssets: string[];
    declarationText: string;
  };
}

interface DealRoomResponse {
  config: DealRoomConfig;
  leads: DealRoomLead[];
  legalProfile: LegalProfile;
}

const LEAD_STATUSES = [
  'Mandate Active',
  'Outreach Active',
  'Outreach Pending',
  'NDA Sent',
  'NDA Executed',
  'Diligence Ready',
  'Strategic Review',
  'LOI Review',
  'Passed',
];

export const DealRoomPage: React.FC = () => {
  const [data, setData] = useState<DealRoomResponse | null>(null);
  const [tab, setTab] = useState<'loi' | 'ip' | 'wire' | 'syndicate'>('loi');

  // Editable LOI fields
  const [targetValuationUsd, setTargetValuationUsd] = useState('');
  const [valuationRangeUsd, setValuationRangeUsd] = useState('');
  const [cashAtCloseUsd, setCashAtCloseUsd] = useState('');
  const [exclusivityDays, setExclusivityDays] = useState(30);
  const [leadAdvisor, setLeadAdvisor] = useState('');
  const [buyerAcquirer, setBuyerAcquirer] = useState('');
  const [loiNotes, setLoiNotes] = useState('');

  // IP Digital Attestation
  const [signerName, setSignerName] = useState('MARCEL WILLIAM JOEY LAFRAMBOISE');
  const [authSecret, setAuthSecret] = useState('');

  // New Lead Form
  const [newFirm, setNewFirm] = useState('');
  const [newCat, setNewCat] = useState('Strategic Acquirer');
  const [newStatus, setNewStatus] = useState('Outreach Pending');
  const [newContact, setNewContact] = useState('');
  const [newTicket, setNewTicket] = useState('$25,000,000');
  const [newNotes, setNewNotes] = useState('');

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDealRoom = async () => {
    const res = await apiRequest<DealRoomResponse>('/deal-room');
    setData(res);
    setTargetValuationUsd(res.config.target_valuation_usd);
    setValuationRangeUsd(res.config.valuation_range_usd);
    setCashAtCloseUsd(res.config.cash_at_close_usd);
    setExclusivityDays(res.config.exclusivity_days);
    setLeadAdvisor(res.config.lead_advisor);
    setBuyerAcquirer(res.config.buyer_acquirer);
    setLoiNotes(res.config.loi_notes);
  };

  useEffect(() => {
    loadDealRoom().catch((err) => setError(err instanceof Error ? err.message : 'Failed to load Deal Room'));
  }, []);

  const handleSaveLoi = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiRequest('/deal-room/config', {
        method: 'PATCH',
        body: JSON.stringify({
          targetValuationUsd,
          valuationRangeUsd,
          cashAtCloseUsd,
          exclusivityDays,
          leadAdvisor,
          buyerAcquirer,
          loiNotes,
        }),
      });
      await loadDealRoom();
      setMessage('Saved Fast-Track LOI Term Sheet configuration.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save LOI terms');
    } finally {
      setBusy(false);
    }
  };

  const handleSignIp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiRequest('/deal-room/sign-ip', {
        method: 'POST',
        body: JSON.stringify({ signerName, authorizationSecret: authSecret }),
      });
      setAuthSecret('');
      await loadDealRoom();
      setMessage('Digitally signed and SHA-256 attested Sole Creator IP Ownership Declaration.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'IP signing failed');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateLeadStatus = async (lead: DealRoomLead, status: string) => {
    setError(null);
    try {
      await apiRequest(`/deal-room/leads/${lead.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          firmName: lead.firm_name,
          category: lead.category,
          status,
          contactName: lead.contact_name || undefined,
          targetTicketUsd: lead.target_ticket_usd || undefined,
          notes: lead.notes || undefined,
        }),
      });
      await loadDealRoom();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lead status update failed');
    }
  };

  const handleAddLead = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiRequest('/deal-room/leads', {
        method: 'POST',
        body: JSON.stringify({
          firmName: newFirm,
          category: newCat,
          status: newStatus,
          contactName: newContact || undefined,
          targetTicketUsd: newTicket || undefined,
          notes: newNotes || undefined,
        }),
      });
      setNewFirm('');
      setNewContact('');
      setNewNotes('');
      await loadDealRoom();
      setMessage(`Added ${newFirm} to Institutional Buyer Syndicate CRM.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add institutional lead');
    } finally {
      setBusy(false);
    }
  };

  const handleExportLoiMarkdown = () => {
    if (!data) return;
    const { legalProfile, config } = data;
    const md = [
      '# UNIFIED7 — FAST-TRACK ACQUISITION LETTER OF INTENT (TERM SHEET)',
      '',
      `- **Seller / Sole Creator**: ${legalProfile.fullLegalName} (UID ${legalProfile.uid})`,
      `- **Jurisdiction**: ${legalProfile.jurisdiction}`,
      `- **Acquirer / Counterparty**: ${buyerAcquirer}`,
      `- **Lead Financial Advisor**: ${leadAdvisor}`,
      `- **Target Enterprise Valuation**: ${targetValuationUsd} (Range: ${valuationRangeUsd})`,
      `- **Cash Consideration at Close**: ${cashAtCloseUsd}`,
      `- **Exclusivity Window**: ${exclusivityDays} Calendar Days`,
      '',
      '## Scope of Acquisition',
      loiNotes,
      '',
      '## Wire Settlement & Escrow Instructions (Manulife Bank & RBC SWIFT)',
      `- **Primary CAD Settlement**: ${legalProfile.manulifePrimaryChequing.label} — Transit \`${legalProfile.manulifePrimaryChequing.transit}\`, Institution \`${legalProfile.manulifePrimaryChequing.institutionNumber}\`, Account \`${legalProfile.manulifePrimaryChequing.accountMasked}\``,
      `- **Cross-Border Intermediary**: ${legalProfile.rbcIntermediary.bankName} — SWIFT \`${legalProfile.rbcIntermediary.swiftBic}\`, Bank ID \`${legalProfile.rbcIntermediary.bankId}\`, Credit Account \`${legalProfile.rbcIntermediary.creditAccountMasked}\``,
      `- **USD Treasury Clearing**: ${legalProfile.wiseInstitution.bankName} — Routing \`${legalProfile.wiseInstitution.routingNumber}\`, Account ID \`${legalProfile.wiseInstitution.accountId}\``,
      '',
      '## IP Ownership Attestation',
      config.ip_signed_at
        ? `Signed digitally by ${config.ip_signer_name} on ${config.ip_signed_at} (SHA-256: \`${config.ip_signature_hash}\`)`
        : 'Pending Principal digital signature',
    ].join('\n');

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'UNIFIED7-LOI-Term-Sheet.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!data) {
    return <div className="p-8 text-xs text-slate-500">Loading M&A Deal Room & Legal Pack...</div>;
  }

  const { config, leads, legalProfile } = data;

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            M&A Deal Room, LOI Term Sheet & Legal Pack
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Interactive Fast-Track Term Sheet, Sole Creator IP Ownership Declaration, Printable Manulife/RBC Wire Remittance Sheet, and Buyer Syndicate CRM.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 print:hidden">
          <button
            type="button"
            onClick={handleExportLoiMarkdown}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101B2A] rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export LOI Markdown</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F4D98B] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Legal Pack</span>
          </button>
        </div>
      </div>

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

      {/* Key Valuation Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Target Valuation</div>
          <div className="text-lg font-bold font-mono tabular-nums text-[#9B702A] dark:text-[#F4D98B] mt-1">
            {config.target_valuation_usd}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Range {config.valuation_range_usd}</div>
        </div>
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Cash at Close</div>
          <div className="text-lg font-bold font-mono tabular-nums mt-1">{config.cash_at_close_usd}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Exclusivity {config.exclusivity_days} days</div>
        </div>
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">IP Attestation</div>
          <div className="text-sm font-semibold mt-1.5 text-emerald-700 dark:text-emerald-400">
            {config.ip_signed_at ? 'Digitally Attested' : 'Ready for Signature'}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 truncate">
            {config.ip_signature_hash ? `SHA-256 ${config.ip_signature_hash.slice(0, 12)}...` : legalProfile.fullLegalName}
          </div>
        </div>
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Syndicate Pipeline</div>
          <div className="text-lg font-bold font-mono tabular-nums mt-1">{leads.length} Institutional Leads</div>
          <div className="text-[11px] text-slate-500 mt-0.5 truncate">{config.lead_advisor}</div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1 p-1 bg-slate-100 dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-lg w-fit print:hidden">
        {(
          [
            { id: 'loi', label: 'LOI & Term Sheet', icon: Briefcase },
            { id: 'ip', label: 'IP Declaration', icon: FileCheck2 },
            { id: 'wire', label: 'Manulife & RBC Wire Sheet', icon: Landmark },
            { id: 'syndicate', label: 'Buyer Syndicate CRM', icon: Building2 },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                tab === t.id
                  ? 'bg-white dark:bg-[#080D14] text-[#080D14] dark:text-[#F4D98B] shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Editable LOI & Term Sheet */}
      {tab === 'loi' && (
        <form onSubmit={handleSaveLoi} className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Fast-Track Acquisition Term Sheet
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Seller: {legalProfile.fullLegalName} · Jurisdiction: {legalProfile.jurisdiction}
              </p>
            </div>
            <div className="flex gap-2 print:hidden">
              <button
                type="button"
                onClick={() => {
                  setTargetValuationUsd('$25,000,000');
                  setValuationRangeUsd('$15M – $50M');
                  setCashAtCloseUsd('$18,750,000 (75%)');
                  setExclusivityDays(30);
                }}
                className="px-2.5 py-1 text-[11px] font-mono border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Base $25M Preset
              </button>
              <button
                type="button"
                onClick={() => {
                  setTargetValuationUsd('$50,000,000');
                  setValuationRangeUsd('$35M – $50M+');
                  setCashAtCloseUsd('$40,000,000 (80%)');
                  setExclusivityDays(21);
                }}
                className="px-2.5 py-1 text-[11px] font-mono border border-[#D6AD55]/50 text-[#9B702A] dark:text-[#F4D98B] rounded hover:bg-[#D6AD55]/10 cursor-pointer"
              >
                Ceiling $50M Preset
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Target Valuation (USD)</label>
              <input
                type="text"
                value={targetValuationUsd}
                onChange={(e) => setTargetValuationUsd(e.target.value)}
                required
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Valuation Band</label>
              <input
                type="text"
                value={valuationRangeUsd}
                onChange={(e) => setValuationRangeUsd(e.target.value)}
                required
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Cash Consideration at Close</label>
              <input
                type="text"
                value={cashAtCloseUsd}
                onChange={(e) => setCashAtCloseUsd(e.target.value)}
                required
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Exclusivity Window (Days)</label>
              <input
                type="number"
                min={7}
                max={365}
                value={exclusivityDays}
                onChange={(e) => setExclusivityDays(Number(e.target.value))}
                required
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Lead M&A Advisor</label>
              <input
                type="text"
                value={leadAdvisor}
                onChange={(e) => setLeadAdvisor(e.target.value)}
                required
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Buyer / Acquirer Entity</label>
              <input
                type="text"
                value={buyerAcquirer}
                onChange={(e) => setBuyerAcquirer(e.target.value)}
                required
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Asset Scope & Covenants</label>
            <textarea
              rows={4}
              value={loiNotes}
              onChange={(e) => setLoiNotes(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>

          <div className="flex justify-end print:hidden">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F4D98B] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg cursor-pointer"
            >
              {busy ? 'Saving...' : 'Persist LOI Term Sheet'}
            </button>
          </div>
        </form>
      )}

      {/* Tab 2: IP Ownership Declaration & Digital Attestation */}
      {tab === 'ip' && (
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Sole Creator Intellectual Property Ownership Declaration
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {legalProfile.ipDeclaration.projectName} · Effective {legalProfile.ipDeclaration.effectiveDate}
              </p>
            </div>
            {config.ip_signed_at && (
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" />
                <span>Attested {new Date(config.ip_signed_at).toLocaleString()}</span>
              </div>
            )}
          </div>

          <pre className="text-xs font-mono bg-slate-50 dark:bg-[#080D14] border border-slate-200 dark:border-slate-800 rounded-xl p-5 whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200">
            {legalProfile.ipDeclaration.declarationText}
          </pre>

          {config.ip_signature_hash && (
            <div className="p-4 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/20 text-xs font-mono space-y-1">
              <div>Legal Signer: {config.ip_signer_name}</div>
              <div className="break-all">SHA-256 Attestation Seal: {config.ip_signature_hash}</div>
              <div>Timestamp (UTC): {config.ip_signed_at}</div>
            </div>
          )}

          <form onSubmit={handleSignIp} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end pt-2 print:hidden">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Full Legal Name</label>
              <input
                type="text"
                value={signerName}
                onChange={(e) => setSignerName(e.target.value)}
                required
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Principal Authorization (Password or MFA)</label>
              <input
                type="password"
                value={authSecret}
                onChange={(e) => setAuthSecret(e.target.value)}
                required
                placeholder="Authorize cryptographic seal"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="py-2 px-4 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F4D98B] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg cursor-pointer"
            >
              {config.ip_signed_at ? 'Re-Sign & Refresh SHA-256 Seal' : 'Sign & Attest IP Ownership'}
            </button>
          </form>
        </div>
      )}

      {/* Tab 3: Printable Manulife *5740 & RBC ROYCCAT2 Void Cheque / Wire Sheet */}
      {tab === 'wire' && (
        <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Institutional Closing Remittance & Direct Deposit Void-Cheque Sheet
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Beneficiary: {legalProfile.fullLegalName} · UID {legalProfile.uid} · {legalProfile.primaryEmail}
              </p>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer print:hidden"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Sheet</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
            <div className="p-5 rounded-xl border border-[#D6AD55]/40 bg-slate-50/70 dark:bg-[#080D14] space-y-2">
              <div className="text-xs font-semibold text-[#9B702A] dark:text-[#F4D98B]">
                Primary CAD Void Cheque / EFT Remittance (*5740)
              </div>
              <div className="font-mono space-y-1 text-slate-800 dark:text-slate-200">
                <div>Institution: {legalProfile.manulifePrimaryChequing.bankName}</div>
                <div>Transit Number: {legalProfile.manulifePrimaryChequing.transit}</div>
                <div>Institution Number: {legalProfile.manulifePrimaryChequing.institutionNumber}</div>
                <div>Account Number: {legalProfile.manulifePrimaryChequing.accountMasked}</div>
                <div>Settlement Rail: {legalProfile.manulifePrimaryChequing.settlementRail}</div>
              </div>
            </div>

            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#080D14] space-y-2">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                RBC Intermediary & Cross-Border SWIFT Routing
              </div>
              <div className="font-mono space-y-1 text-slate-800 dark:text-slate-200">
                <div>Intermediary Bank: {legalProfile.rbcIntermediary.bankName}</div>
                <div>SWIFT / BIC: {legalProfile.rbcIntermediary.swiftBic}</div>
                <div>Bank ID: {legalProfile.rbcIntermediary.bankId}</div>
                <div>Credit Account: {legalProfile.rbcIntermediary.creditAccountMasked}</div>
                <div>Secondary Manulife Treasury: Transit {legalProfile.manulifeInstitution.transit} · Acct {legalProfile.manulifeInstitution.accountMasked}</div>
              </div>
            </div>

            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#080D14] space-y-2">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                USD Treasury Closing Rail (Wise US Inc)
              </div>
              <div className="font-mono space-y-1 text-slate-800 dark:text-slate-200">
                <div>Institution: {legalProfile.wiseInstitution.bankName}</div>
                <div>ABA Routing: {legalProfile.wiseInstitution.routingNumber}</div>
                <div>Account ID: {legalProfile.wiseInstitution.accountId}</div>
                <div>Profile ID: {legalProfile.wiseInstitution.profileId}</div>
              </div>
            </div>

            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#080D14] space-y-2">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Interac Sovereign Hub & Lynx RTGS
              </div>
              <div className="font-mono space-y-1 text-slate-800 dark:text-slate-200">
                <div>Rail ID: {legalProfile.interacHub.railId}</div>
                <div>Lynx Spec: {legalProfile.interacHub.lynxRtgsRail}</div>
                <div>Interac Email: {legalProfile.primaryEmail} ({legalProfile.manulifeInstitution.interacStatus})</div>
                <div>Hub Transit/Acct: {legalProfile.interacHub.transit} / {legalProfile.interacHub.account}</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: Institutional Buyer Syndicate CRM */}
      {tab === 'syndicate' && (
        <div className="space-y-6">
          <form onSubmit={handleAddLead} className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 print:hidden">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Plus className="w-4 h-4 text-[#D6AD55]" />
              <span>Add Institutional Buyer or M&A Advisor</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <input
                type="text"
                value={newFirm}
                onChange={(e) => setNewFirm(e.target.value)}
                placeholder="Institution / Acquirer"
                required
                className="px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
              <input
                type="text"
                value={newCat}
                onChange={(e) => setNewCat(e.target.value)}
                placeholder="Category"
                required
                className="px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
              <select
                value={newStatus}
                onChange={(e) => setNewStatus(e.target.value)}
                className="px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                {LEAD_STATUSES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <input
                type="text"
                value={newContact}
                onChange={(e) => setNewContact(e.target.value)}
                placeholder="Contact / Desk"
                className="px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
              <input
                type="text"
                value={newTicket}
                onChange={(e) => setNewTicket(e.target.value)}
                placeholder="Target Ticket ($25M)"
                className="px-3 py-2 text-xs font-mono bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
            </div>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="Strategic rationale or diligence notes..."
                className="flex-1 px-3 py-2 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-lg"
              />
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-[#101B2A] hover:bg-[#080D14] text-[#F4D98B] dark:bg-[#D6AD55] dark:hover:bg-[#F4D98B] dark:text-[#080D14] rounded-lg cursor-pointer whitespace-nowrap"
              >
                Add Lead
              </button>
            </div>
          </form>

          <div className="bg-white dark:bg-[#101B2A] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#080D14]/50">
                    <th className="py-3 px-6 font-medium">Institution · Role</th>
                    <th className="py-3 px-4 font-medium">Contact</th>
                    <th className="py-3 px-4 font-medium">Valuation Fit</th>
                    <th className="py-3 px-6 font-medium text-right">Stage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {leads.map((l) => (
                    <tr key={l.id}>
                      <td className="py-3 px-6">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{l.firm_name}</div>
                        <div className="text-slate-500">{l.category}{l.notes ? ` · ${l.notes}` : ''}</div>
                      </td>
                      <td className="py-3 px-4">{l.contact_name || '—'}</td>
                      <td className="py-3 px-4 font-mono tabular-nums">{l.target_ticket_usd || '—'}</td>
                      <td className="py-3 px-6 text-right">
                        <select
                          value={l.status}
                          onChange={(e) => handleUpdateLeadStatus(l, e.target.value)}
                          aria-label={`Stage for ${l.firm_name}`}
                          className="px-2.5 py-1 text-xs bg-white dark:bg-[#080D14] border border-slate-300 dark:border-slate-700 rounded-md"
                        >
                          {LEAD_STATUSES.map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
