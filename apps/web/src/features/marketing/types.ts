import type { PillTone } from '@af/ui';
import type { MessageKey } from '@/i18n';

/** Business AI and Marketing AI: shapes the pages share (mirrors the API's outputs). */
export const PROCEDURE_CATEGORIES = [
  'toxin',
  'filler',
  'biostimulator',
  'skin',
  'thread',
  'peel',
  'laser',
  'consultation',
  'follow_up',
  'other',
] as const;
export type ProcedureCategory = (typeof PROCEDURE_CATEGORIES)[number];
export const CHANNELS = ['whatsapp', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];
export const EXCLUSION_REASONS = [
  'consent_missing',
  'opted_out',
  'opt_in_missing',
  'contact_missing',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

export interface Evidence {
  key: string;
  value: number;
  format: 'count' | 'percent' | 'days' | 'hours' | 'money';
  currency?: string;
}
export interface Insight {
  key: string;
  kind:
    | 'maintenance_due'
    | 'churn_risk'
    | 'returning_rate'
    | 'no_show_trend'
    | 'idle_capacity'
    | 'top_procedures';
  severity: 'info' | 'attention';
  params: Record<string, string | number>;
  evidence: Evidence[];
  items: { label: string; value: number; amountCents?: number; currency?: string; href: string }[];
  action: {
    kind: 'create_campaign' | 'create_segment' | 'open_agenda' | 'open_agenda_settings';
    href: string;
  } | null;
  snoozedUntil: string | null;
}

export interface SegmentFilters {
  lastVisit?: { minDaysAgo?: number; maxDaysAgo?: number };
  procedureCategories?: ProcedureCategory[];
  procedureIds?: string[];
  dueForMaintenance?: boolean;
  churnRisk?: boolean;
  noUpcomingAppointment?: boolean;
  visits?: { min?: number; max?: number };
  age?: { min?: number; max?: number };
  newWithinDays?: number;
  noShowWithinDays?: number;
}
export interface SegmentCount {
  matched: number;
  eligible: Record<Channel, number>;
  excluded: Record<Channel, Partial<Record<ExclusionReason, number>>>;
  countedAt: string;
}
export interface Segment {
  id: string;
  name: string;
  description: string | null;
  clinicId: string | null;
  filters: SegmentFilters;
  lastCount: number | null;
  lastEligible: Record<Channel, number> | null;
  lastCountedAt: string | null;
  archived: boolean;
  campaigns: number;
  updatedAt: string;
}

export const CAMPAIGN_STATUSES = [
  'draft',
  'in_review',
  'scheduled',
  'sending',
  'paused',
  'completed',
  'stopped',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export interface CampaignMetrics {
  total: number;
  pending: number;
  sent: number;
  skipped: number;
  failed: number;
  cancelled: number;
  delivered: number;
  read: number | null;
  replied: number;
  booked: number;
  billed: number;
  skippedReasons: Record<string, number>;
  attributionDays: number;
  replyWindowDays: number;
}
export interface EstimateSnapshot {
  recipients: number;
  excluded: Record<string, number>;
  sender: 'platform' | 'own' | 'email' | 'none';
  meter: string | null;
  unitPriceCents: number;
  perQuantity: number;
  amountCents: number;
  costCents: number;
  currency: string;
  priced: boolean;
}
export interface Campaign {
  id: string;
  clinicId: string;
  segmentId: string;
  segmentName: string;
  name: string;
  channel: Channel;
  status: CampaignStatus;
  templateKey: string | null;
  templateParams: string[];
  emailSubject: string | null;
  emailBody: string | null;
  contentHash: string;
  aiAssisted: boolean;
  scheduledAt: string | null;
  submittedAt: string | null;
  returnedAt: string | null;
  returnReason: string | null;
  confirmedAt: string | null;
  estimate: EstimateSnapshot | null;
  approvedAmountCents: number | null;
  approvedCurrency: string | null;
  recipientsTotal: number;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
  pausedReason: string | null;
  stoppedAt: string | null;
  stopReason: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  metrics?: CampaignMetrics | null;
}
export const BLOCKERS = [
  'segment_archived',
  'channel_not_connected',
  'template_unavailable',
  'price_missing',
  'no_recipients',
  'spend_paused',
  'spend_limit_reached',
  'schedule_past',
] as const;
export type Blocker = (typeof BLOCKERS)[number];
export interface Estimate extends EstimateSnapshot {
  matched: number;
  payer: 'clinic_platform' | 'meta_direct' | 'free' | 'unavailable';
  blockers: Blocker[];
  contentHash: string;
  computedAt: string;
}
export interface Template {
  key: string;
  name: string;
  language: string;
  bodyText: string;
  paramCount: number;
}
export interface CampaignOptions {
  whatsapp: { sender: 'platform' | 'own' | 'none'; templates: Template[] };
  email: { available: boolean };
  variables: string[];
}
export interface AiCost {
  maxAmountCents: number;
  currency: string;
  priced: boolean;
  available: boolean;
}

export const STATUS_TONE: Record<CampaignStatus, PillTone> = {
  draft: 'line',
  in_review: 'warn',
  scheduled: 'ink',
  sending: 'ok',
  paused: 'warn',
  completed: 'neutral',
  stopped: 'err',
};

export const statusLabel = (s: CampaignStatus): MessageKey => `marketing.status.${s}`;
export const campaignHref = (id: string) => `/marketing/campanhas/${id}`;
export const reviewHref = (id: string) => `/marketing/campanhas/${id}/revisar`;
export const segmentHref = (id: string) => `/marketing/publicos/${id}`;
export const preferencesHref = (patientId: string) => `/marketing/preferencias/${patientId}`;

/** Ready-made audiences the insights propose (`?modelo=` of a new campaign). */
export function modelFilters(model: string | null, category: string | null): SegmentFilters | null {
  if (model === 'manutencao' && category && (PROCEDURE_CATEGORIES as readonly string[]).includes(category))
    return {
      procedureCategories: [category as ProcedureCategory],
      dueForMaintenance: true,
      noUpcomingAppointment: true,
    };
  if (model === 'reativacao') return { churnRisk: true };
  return null;
}

/** Fills {{1}}, {{2}}… of a WhatsApp template body with its parameters (for the preview). */
export function renderTemplate(body: string, params: readonly string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (all, n: string) => params[Number(n) - 1] ?? all);
}

/** Fills the campaign variables with sample values (the preview shows what a patient would read). */
export function previewVariables(text: string, sample: { primeiro_nome: string; clinica: string }): string {
  return text.replace(/\{(primeiro_nome|clinica)\}/g, (_, k: 'primeiro_nome' | 'clinica') => sample[k]);
}

/** Keeps only the filters that are set (the API refuses empty objects and nulls in some places). */
export function cleanFilters(f: SegmentFilters): SegmentFilters {
  const out: SegmentFilters = {};
  const range = <T extends Record<string, number | undefined>>(r: T | undefined): T | undefined => {
    if (!r) return undefined;
    const kept = Object.fromEntries(
      Object.entries(r).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)),
    ) as T;
    return Object.keys(kept).length ? kept : undefined;
  };
  const lastVisit = range(f.lastVisit);
  if (lastVisit) out.lastVisit = lastVisit;
  if (f.procedureCategories?.length) out.procedureCategories = f.procedureCategories;
  if (f.procedureIds?.length) out.procedureIds = f.procedureIds;
  if (f.dueForMaintenance) out.dueForMaintenance = true;
  if (f.churnRisk) out.churnRisk = true;
  if (f.noUpcomingAppointment) out.noUpcomingAppointment = true;
  const visits = range(f.visits);
  if (visits) out.visits = visits;
  const age = range(f.age);
  if (age) out.age = age;
  if (f.newWithinDays) out.newWithinDays = f.newWithinDays;
  if (f.noShowWithinDays) out.noShowWithinDays = f.noShowWithinDays;
  return out;
}
