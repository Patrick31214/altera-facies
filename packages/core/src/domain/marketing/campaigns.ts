import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  marketingCampaignRecipients,
  marketingCampaigns,
  marketingSegments,
  newId,
  patients,
  type CampaignEstimateSnapshot,
  type CampaignStatus,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError, isAppError } from '../../errors';
import { patientDisplayName } from '../clinical/patients';
import { clinicOf, orgOf } from '../clinical/shared';
import { meterFor } from '../messaging/send';
import { iso, isoOrNull, pageLimit, partialShape, readCursor, requireActor, S, zId, zIso, zPageInput, zReason } from '../shared';
import { requireUnit } from './access';
import { loadDraftRun } from './ai';
import { marketingTemplates, unitSender, type MarketingTemplate } from './channel';
import { contentHash, unknownVariables, VARIABLES } from './content';
import { campaignCost, type CampaignSender, type CostPayer } from './estimate';
import { CHANNELS, countSegment, eligibleSql, EXCLUSION_REASONS, segmentWhere, type SegmentFilters } from './filters';
import { notifyReviewers } from './notify';
import { MARKETING_PERMISSIONS as PERM } from './permissions';
import { meterPrice, orgCurrency } from './pricing';
import { filterContext, readableSegment, type SegmentRow } from './segments';
import { loadMarketingSettings, TAGS } from './settings';

/**
 * Campaigns: a person writes (or asks the AI to draft) a message for an audience, submits it for
 * review, and someone holding `marketing.campaign.send` confirms it after seeing exactly who will
 * receive it and what it costs. Nothing is sent before that confirmation (law 15); the confirmation
 * names the content hash and the amount, so anything changed afterwards needs a new one. Sending
 * runs in the worker (./dispatch.ts): rate-limited, inside the send window, re-checking each
 * patient's consent, and stoppable at any moment.
 */
export type CampaignRow = typeof marketingCampaigns.$inferSelect;

/** The meter of business-initiated marketing messages on the platform's WhatsApp number. */
export const CAMPAIGN_METER = meterFor('marketing');
/** E-mail has no usage price; the meter only lets the Founder's kill switch and limits stop it. */
export const EMAIL_METER = 'marketing.email';
/** A reply within this many days after a message counts as answering the campaign. */
export const REPLY_WINDOW_DAYS = 7;
const ACTIVE: CampaignStatus[] = ['scheduled', 'sending', 'paused'];

const base = { tags: TAGS, auth: 'session' as const, tenant: 'clinic' as const };

const zContent = {
  name: z.string().trim().min(2).max(120),
  segmentId: zId(),
  channel: z.enum(CHANNELS),
  templateKey: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/).nullish(),
  templateParams: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
  emailSubject: z.string().trim().min(1).max(200).nullish(),
  emailBody: z.string().trim().min(1).max(5000).nullish(),
  scheduledAt: zIso().nullish(),
  /** The AI draft this content came from (marks the campaign as AI-assisted). */
  aiRunId: zId().nullish(),
};

const zEstimateSnapshot = z.object({
  recipients: z.number().int(),
  excluded: z.record(z.string(), z.number().int()),
  sender: z.enum(['platform', 'own', 'email', 'none']),
  meter: z.string().nullable(),
  unitPriceCents: z.number().int(),
  perQuantity: z.number().int(),
  amountCents: z.number().int(),
  costCents: z.number().int(),
  currency: z.string(),
  priced: z.boolean(),
});

const zMetrics = z.object({
  total: z.number().int(),
  pending: z.number().int(),
  sent: z.number().int(),
  skipped: z.number().int(),
  failed: z.number().int(),
  cancelled: z.number().int(),
  delivered: z.number().int(),
  /** Null for e-mail (opens are not tracked). */
  read: z.number().int().nullable(),
  replied: z.number().int(),
  booked: z.number().int(),
  billed: z.number().int(),
  skippedReasons: z.record(z.string(), z.number().int()),
  attributionDays: z.number().int(),
  replyWindowDays: z.number().int(),
});

const zCampaign = z.object({
  id: zId(),
  clinicId: zId(),
  segmentId: zId(),
  segmentName: z.string(),
  name: z.string(),
  channel: z.enum(CHANNELS),
  status: z.enum(['draft', 'in_review', 'scheduled', 'sending', 'paused', 'completed', 'stopped']),
  templateKey: z.string().nullable(),
  templateParams: z.array(z.string()),
  emailSubject: z.string().nullable(),
  emailBody: z.string().nullable(),
  contentHash: z.string(),
  aiAssisted: z.boolean(),
  scheduledAt: zIso().nullable(),
  submittedAt: zIso().nullable(),
  submittedBy: zId().nullable(),
  returnedAt: zIso().nullable(),
  returnReason: z.string().nullable(),
  confirmedAt: zIso().nullable(),
  confirmedBy: zId().nullable(),
  estimate: zEstimateSnapshot.nullable(),
  approvedAmountCents: z.number().int().nullable(),
  approvedCurrency: z.string().nullable(),
  recipientsTotal: z.number().int(),
  startedAt: zIso().nullable(),
  completedAt: zIso().nullable(),
  pausedAt: zIso().nullable(),
  pausedReason: z.string().nullable(),
  stoppedAt: zIso().nullable(),
  stopReason: z.string().nullable(),
  archived: z.boolean(),
  createdAt: zIso(),
  createdBy: zId().nullable(),
  updatedAt: zIso(),
});
const zCampaignDetail = zCampaign.extend({ metrics: zMetrics.nullable() });

function campaignOut(c: CampaignRow, segmentName: string) {
  return {
    id: c.id,
    clinicId: c.clinicId,
    segmentId: c.segmentId,
    segmentName,
    name: c.name,
    channel: c.channel,
    status: c.status,
    templateKey: c.templateKey,
    templateParams: c.templateParams,
    emailSubject: c.emailSubject,
    emailBody: c.emailBody,
    contentHash: c.contentHash,
    aiAssisted: c.aiAssisted,
    scheduledAt: isoOrNull(c.scheduledAt),
    submittedAt: isoOrNull(c.submittedAt),
    submittedBy: c.submittedBy,
    returnedAt: isoOrNull(c.returnedAt),
    returnReason: c.returnReason,
    confirmedAt: isoOrNull(c.confirmedAt),
    confirmedBy: c.confirmedBy,
    estimate: c.estimate ?? null,
    approvedAmountCents: c.approvedAmountCents,
    approvedCurrency: c.approvedCurrency,
    recipientsTotal: c.recipientsTotal,
    startedAt: isoOrNull(c.startedAt),
    completedAt: isoOrNull(c.completedAt),
    pausedAt: isoOrNull(c.pausedAt),
    pausedReason: c.pausedReason,
    stoppedAt: isoOrNull(c.stoppedAt),
    stopReason: c.stopReason,
    archived: c.deletedAt !== null,
    createdAt: iso(c.createdAt),
    createdBy: c.createdBy,
    updatedAt: iso(c.updatedAt),
  };
}

export async function loadCampaign(ctx: ActionContext, id: string, opts: { includeArchived?: boolean; lock?: boolean } = {}): Promise<CampaignRow> {
  const q = ctx.tx
    .select()
    .from(marketingCampaigns)
    .where(and(eq(marketingCampaigns.id, id), eq(marketingCampaigns.clinicId, clinicOf(ctx)), opts.includeArchived ? undefined : isNull(marketingCampaigns.deletedAt)));
  const [c] = opts.lock ? await q.for('update') : await q;
  if (!c) throw new AppError('not_found', { details: { resource: 'campaign' } });
  return c;
}

async function segmentOf(ctx: ActionContext, c: Pick<CampaignRow, 'segmentId'>): Promise<SegmentRow> {
  const [s] = await ctx.tx.select().from(marketingSegments).where(eq(marketingSegments.id, c.segmentId));
  if (!s) throw new AppError('not_found', { details: { resource: 'segment' } });
  return s;
}

/** A campaign's audience: the segment's filters over the campaign unit's patients. */
async function audience(ctx: ActionContext, c: Pick<CampaignRow, 'clinicId'>, s: SegmentRow) {
  return { filters: s.filters as SegmentFilters, fc: await filterContext(ctx, c.clinicId) };
}

function hashOf(c: Pick<CampaignRow, 'clinicId' | 'channel' | 'templateKey' | 'templateParams' | 'emailSubject' | 'emailBody' | 'scheduledAt'>, s: SegmentRow): string {
  return contentHash({
    clinicId: c.clinicId,
    channel: c.channel,
    segmentId: s.id,
    segmentFilters: s.filters,
    segmentClinicId: s.clinicId,
    templateKey: c.templateKey,
    templateParams: c.templateParams,
    emailSubject: c.emailSubject,
    emailBody: c.emailBody,
    scheduledAt: isoOrNull(c.scheduledAt),
  });
}

// ── Estimate (who receives it and what it costs) ─────────────────────────────────
export const BLOCKERS = ['segment_archived', 'channel_not_connected', 'template_unavailable', 'price_missing', 'no_recipients', 'spend_paused', 'spend_limit_reached', 'schedule_past'] as const;
type Blocker = (typeof BLOCKERS)[number];

const zEstimate = zEstimateSnapshot.extend({
  matched: z.number().int(),
  payer: z.enum(['clinic_platform', 'meta_direct', 'free', 'unavailable']),
  blockers: z.array(z.enum(BLOCKERS)),
  contentHash: z.string(),
  computedAt: zIso(),
});
export type CampaignEstimate = z.infer<typeof zEstimate>;

async function sendable(ctx: ActionContext, c: CampaignRow): Promise<{ sender: CampaignSender; template: MarketingTemplate | null }> {
  if (c.channel === 'email') return { sender: 'email', template: null };
  const s = await unitSender(ctx.tx, c.clinicId);
  const templates = await marketingTemplates(ctx.tx, s);
  return { sender: s.whatsapp, template: templates.find((t) => t.key === c.templateKey && t.paramCount === c.templateParams.length) ?? null };
}

export async function estimateCampaign(ctx: ActionContext, c: CampaignRow): Promise<CampaignEstimate & { payer: CostPayer }> {
  const s = await segmentOf(ctx, c);
  const { filters, fc } = await audience(ctx, c, s);
  const orgId = orgOf(ctx);
  const [count, { sender, template }, currency] = await Promise.all([countSegment(ctx.tx, filters, fc), sendable(ctx, c), orgCurrency(ctx.tx, orgId)]);
  const recipients = count.eligible[c.channel];
  const meter = c.channel === 'whatsapp' ? CAMPAIGN_METER : null;
  const price = sender === 'platform' && meter ? await meterPrice(ctx.tx, meter, orgId) : null;
  const cost = campaignCost({ sender, recipients, price, meter, currency });
  const blockers: Blocker[] = [];
  if (s.deletedAt) blockers.push('segment_archived');
  if (sender === 'none') blockers.push('channel_not_connected');
  else if (c.channel === 'whatsapp' && !template) blockers.push('template_unavailable');
  if (sender === 'platform' && !cost.priced) blockers.push('price_missing');
  if (recipients === 0) blockers.push('no_recipients');
  if (c.scheduledAt && c.scheduledAt.getTime() < ctx.services.now().getTime() && (c.status === 'draft' || c.status === 'in_review')) blockers.push('schedule_past');
  try {
    await ctx.services.spend.assertAllowed({ orgId, meter: meter ?? EMAIL_METER, estimatedAmountCents: cost.amountCents, estimatedCostCents: cost.costCents });
  } catch (error) {
    if (!isAppError(error) || (error.code !== 'spend_paused' && error.code !== 'spend_limit_reached')) throw error;
    blockers.push(error.code);
  }
  return {
    matched: count.matched,
    recipients,
    excluded: count.excluded[c.channel],
    sender: cost.sender,
    payer: cost.payer,
    meter: cost.meter,
    unitPriceCents: cost.unitPriceCents,
    perQuantity: cost.perQuantity,
    amountCents: cost.amountCents,
    costCents: cost.costCents,
    currency: cost.currency,
    priced: cost.priced,
    blockers,
    contentHash: hashOf(c, s),
    computedAt: iso(ctx.services.now()),
  };
}

// ── Metrics ──────────────────────────────────────────────────────────────────────
export async function campaignMetrics(ctx: Pick<ActionContext, 'tx'>, c: CampaignRow, attributionDays: number): Promise<z.infer<typeof zMetrics>> {
  const r = await ctx.tx.execute<Record<string, string | null>>(sql`
    select count(*) as total,
      count(*) filter (where r.status = 'pending') as pending,
      count(*) filter (where r.status = 'queued' and coalesce(m.status, '') <> 'failed') as sent,
      count(*) filter (where r.status = 'skipped') as skipped,
      count(*) filter (where r.status = 'failed' or m.status = 'failed') as failed,
      count(*) filter (where r.status = 'cancelled') as cancelled,
      count(*) filter (where m.delivered_at is not null or m.read_at is not null or (m.channel = 'email' and m.status = 'sent')) as delivered,
      count(*) filter (where m.read_at is not null) as read,
      count(*) filter (where m.metered_at is not null) as billed,
      count(*) filter (where r.status = 'queued' and exists (
        select 1 from messages i where i.conversation_id = r.conversation_id and i.direction = 'inbound'
          and i.created_at > r.queued_at and i.created_at <= r.queued_at + make_interval(days => ${REPLY_WINDOW_DAYS}::int))) as replied,
      count(*) filter (where r.status = 'queued' and exists (
        select 1 from treatment_sessions s where s.patient_id = r.patient_id and s.clinic_id = r.clinic_id and s.deleted_at is null
          and s.status <> 'cancelled' and s.created_at > r.queued_at and s.created_at <= r.queued_at + make_interval(days => ${attributionDays}::int))) as booked
    from marketing_campaign_recipients r left join messages m on m.id = r.message_id
    where r.campaign_id = ${c.id}`);
  const reasons = await ctx.tx
    .select({ reason: marketingCampaignRecipients.reason, n: sql<number>`count(*)::int` })
    .from(marketingCampaignRecipients)
    .where(and(eq(marketingCampaignRecipients.campaignId, c.id), eq(marketingCampaignRecipients.status, 'skipped')))
    .groupBy(marketingCampaignRecipients.reason);
  const row = r.rows[0] ?? {};
  const n = (k: string) => Number(row[k] ?? 0);
  return {
    total: n('total'),
    pending: n('pending'),
    sent: n('sent'),
    skipped: n('skipped'),
    failed: n('failed'),
    cancelled: n('cancelled'),
    delivered: n('delivered'),
    read: c.channel === 'email' ? null : n('read'),
    replied: n('replied'),
    booked: n('booked'),
    billed: n('billed'),
    skippedReasons: Object.fromEntries(reasons.map((x) => [x.reason ?? 'other', x.n])),
    attributionDays,
    replyWindowDays: REPLY_WINDOW_DAYS,
  };
}

// ── Reading ──────────────────────────────────────────────────────────────────────
const zStatus = z.enum(['draft', 'in_review', 'scheduled', 'sending', 'paused', 'completed', 'stopped']);

export const listCampaigns = defineAction({
  ...base,
  id: 'marketing.campaigns.list',
  method: 'GET',
  path: '/marketing/campaigns',
  summary: S('Campanhas de marketing', 'Marketing campaigns', 'Campañas de marketing'),
  permission: PERM.CAMPAIGN_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ status: zStatus.optional(), archived: z.enum(['true', 'false']).optional(), ...zPageInput }),
  output: z.object({ items: z.array(zCampaign), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(marketingCampaigns)
      .where(
        and(
          eq(marketingCampaigns.clinicId, clinicOf(ctx)),
          input.archived === 'true' ? sql`${marketingCampaigns.deletedAt} is not null` : isNull(marketingCampaigns.deletedAt),
          input.status ? eq(marketingCampaigns.status, input.status) : undefined,
          cursor ? sql`(${marketingCampaigns.createdAt}, ${marketingCampaigns.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(marketingCampaigns.createdAt), desc(marketingCampaigns.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const segIds = [...new Set(page.map((r) => r.segmentId))];
    const segs = segIds.length ? await ctx.tx.select({ id: marketingSegments.id, name: marketingSegments.name }).from(marketingSegments).where(inArray(marketingSegments.id, segIds)) : [];
    const names = new Map(segs.map((s) => [s.id, s.name]));
    const last = page[page.length - 1];
    return { items: page.map((c) => campaignOut(c, names.get(c.segmentId) ?? '')), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

async function detail(ctx: ActionContext, c: CampaignRow) {
  const s = await segmentOf(ctx, c);
  const settings = await loadMarketingSettings(ctx.tx, orgOf(ctx));
  const metrics = c.status === 'draft' || c.status === 'in_review' ? null : await campaignMetrics(ctx, c, settings.attributionDays);
  return { ...campaignOut(c, s.name), metrics };
}

export const getCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.get',
  method: 'GET',
  path: '/marketing/campaigns/{campaignId}',
  summary: S('Campanha de marketing e seus resultados', 'A marketing campaign and its results', 'Campaña de marketing y sus resultados'),
  permission: PERM.CAMPAIGN_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ campaignId: zId() }),
  output: zCampaignDetail,
  handler: async (ctx, input) => detail(ctx, await loadCampaign(ctx, input.campaignId, { includeArchived: true })),
});

export const campaignOptions = defineAction({
  ...base,
  id: 'marketing.campaigns.options',
  method: 'GET',
  path: '/marketing/campaign-options',
  summary: S('Canais e modelos disponíveis para campanhas', 'Channels and templates available for campaigns', 'Canales y plantillas disponibles para campañas'),
  permission: PERM.CAMPAIGN_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    whatsapp: z.object({ sender: z.enum(['platform', 'own', 'none']), templates: z.array(z.object({ key: z.string(), name: z.string(), language: z.string(), bodyText: z.string(), paramCount: z.number().int() })) }),
    email: z.object({ available: z.boolean() }),
    variables: z.array(z.string()),
  }),
  handler: async (ctx) => {
    const s = await unitSender(ctx.tx, clinicOf(ctx));
    return { whatsapp: { sender: s.whatsapp, templates: await marketingTemplates(ctx.tx, s) }, email: { available: true }, variables: [...VARIABLES] };
  },
});

export const campaignEstimate = defineAction({
  ...base,
  id: 'marketing.campaigns.estimate',
  method: 'GET',
  path: '/marketing/campaigns/{campaignId}/estimate',
  summary: S('Quem vai receber e quanto custa', 'Who will receive it and what it costs', 'Quién lo recibirá y cuánto cuesta'),
  permission: PERM.CAMPAIGN_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ campaignId: zId() }),
  output: zEstimate,
  handler: async (ctx, input) => estimateCampaign(ctx, await loadCampaign(ctx, input.campaignId)),
});

const zRecipientStatus = z.enum(['pending', 'queued', 'skipped', 'failed', 'cancelled']);

export const campaignRecipients = defineAction({
  ...base,
  id: 'marketing.campaigns.recipients',
  method: 'GET',
  path: '/marketing/campaigns/{campaignId}/recipients',
  summary: S('Destinatários de uma campanha', 'Recipients of a campaign', 'Destinatarios de una campaña'),
  permission: PERM.AUDIENCE_READ,
  audit: 'read',
  ai: 'never',
  input: z.object({ campaignId: zId(), status: zRecipientStatus.optional(), ...zPageInput }),
  output: z.object({
    items: z.array(z.object({ id: zId(), patientId: zId(), name: z.string(), status: zRecipientStatus, reason: z.string().nullable(), queuedAt: zIso().nullable(), messageStatus: z.string().nullable(), conversationId: zId().nullable() })),
    nextCursor: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const c = await loadCampaign(ctx, input.campaignId, { includeArchived: true });
    const limit = Math.min(pageLimit(input.limit), 100);
    const cursor = readCursor(input.cursor, 1);
    const rows = await ctx.tx.execute<{ id: string; patient_id: string; status: string; reason: string | null; queued_at: string | null; message_status: string | null; conversation_id: string | null }>(sql`
      select r.id, r.patient_id, r.status, r.reason, r.queued_at, m.status as message_status, r.conversation_id
      from marketing_campaign_recipients r left join messages m on m.id = r.message_id
      where r.campaign_id = ${c.id} ${input.status ? sql`and r.status = ${input.status}` : sql``}
        ${cursor ? sql`and r.id > ${cursor[0]}::uuid` : sql``}
      order by r.id limit ${limit + 1}`);
    const page = rows.rows.slice(0, limit);
    const ps = page.length ? await ctx.tx.select().from(patients).where(inArray(patients.id, page.map((x) => x.patient_id))) : [];
    const byId = new Map(ps.map((p) => [p.id, p]));
    const items = [];
    for (const x of page) {
      const p = byId.get(x.patient_id);
      items.push({
        id: x.id,
        patientId: x.patient_id,
        name: p ? await patientDisplayName(ctx, p) : '',
        status: x.status as z.infer<typeof zRecipientStatus>,
        reason: x.reason,
        queuedAt: x.queued_at ? new Date(x.queued_at).toISOString() : null,
        messageStatus: x.message_status,
        conversationId: x.conversation_id,
      });
    }
    const last = page[page.length - 1];
    await ctx.audit({ action: 'marketing.campaigns.recipients', targetType: 'marketing_campaign', targetId: c.id, metadata: { patients: items.length } });
    return { items, nextCursor: rows.rows.length > limit && last ? encodeCursor([last.id]) : null };
  },
});

// ── Writing (drafts only) ────────────────────────────────────────────────────────
function checkVariables(fields: Record<string, string | null | undefined | readonly string[]>): void {
  const bad: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    const texts: readonly string[] = typeof v === 'string' ? [v] : (v ?? []);
    if (texts.some((t) => unknownVariables(t).length > 0)) bad[k] = 'marketing.unknown_variable';
  }
  if (Object.keys(bad).length) throw new AppError('validation_failed', { details: { fields: bad, variables: [...VARIABLES] } });
}

async function usableSegment(ctx: ActionContext, segmentId: string): Promise<SegmentRow> {
  const s = await readableSegment(ctx, segmentId, PERM.SEGMENT_READ);
  if (s.clinicId && s.clinicId !== clinicOf(ctx)) throw new AppError('validation_failed', { details: { fields: { segmentId: 'marketing.segment_other_unit' } } });
  return s;
}

async function applyDraft(ctx: ActionContext, runId: string | null | undefined): Promise<{ aiAssisted: boolean; aiRunId: string | null }> {
  if (!runId) return { aiAssisted: false, aiRunId: null };
  await loadDraftRun(ctx, runId);
  return { aiAssisted: true, aiRunId: runId };
}

export const createCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.create',
  method: 'POST',
  path: '/marketing/campaigns',
  summary: S('Criar rascunho de campanha', 'Create a campaign draft', 'Crear borrador de campaña'),
  permission: PERM.CAMPAIGN_WRITE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object(zContent),
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    requireActor(ctx);
    checkVariables({ name: input.name, templateParams: input.templateParams, emailSubject: input.emailSubject, emailBody: input.emailBody });
    const s = await usableSegment(ctx, input.segmentId);
    const id = newId();
    const draft = await applyDraft(ctx, input.aiRunId);
    const values = {
      clinicId: clinicOf(ctx),
      channel: input.channel,
      templateKey: input.channel === 'whatsapp' ? (input.templateKey ?? null) : null,
      templateParams: input.channel === 'whatsapp' ? (input.templateParams ?? []) : [],
      emailSubject: input.channel === 'email' ? (input.emailSubject ?? null) : null,
      emailBody: input.channel === 'email' ? (input.emailBody ?? null) : null,
      scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
    };
    await ctx.tx.insert(marketingCampaigns).values({ id, organizationId: orgOf(ctx), segmentId: s.id, name: input.name, status: 'draft', contentHash: hashOf(values, s), ...values, ...draft, createdBy: ctx.actor!.userId, updatedBy: ctx.actor!.userId });
    await ctx.audit({ action: 'marketing.campaigns.create', targetType: 'marketing_campaign', targetId: id, after: { name: input.name, segmentId: s.id, ...values, ...draft } });
    return detail(ctx, await loadCampaign(ctx, id));
  },
});

export const updateCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.update',
  method: 'PATCH',
  path: '/marketing/campaigns/{campaignId}',
  summary: S('Editar rascunho de campanha', 'Edit a campaign draft', 'Editar borrador de campaña'),
  permission: PERM.CAMPAIGN_WRITE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ campaignId: zId(), ...partialShape(zContent) }),
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const c = await loadCampaign(ctx, input.campaignId, { lock: true });
    if (c.status !== 'draft') throw new AppError('invalid_state', { details: { status: c.status, expected: 'draft' } });
    checkVariables({ name: input.name, templateParams: input.templateParams, emailSubject: input.emailSubject, emailBody: input.emailBody });
    const s = input.segmentId && input.segmentId !== c.segmentId ? await usableSegment(ctx, input.segmentId) : await segmentOf(ctx, c);
    const channel = input.channel ?? c.channel;
    const pick = <T>(next: T | undefined, cur: T): T => (next === undefined ? cur : next);
    const next = {
      name: input.name ?? c.name,
      segmentId: s.id,
      clinicId: c.clinicId,
      channel,
      templateKey: channel === 'whatsapp' ? (pick(input.templateKey, c.templateKey) ?? null) : null,
      templateParams: channel === 'whatsapp' ? pick(input.templateParams, c.templateParams) : [],
      emailSubject: channel === 'email' ? (pick(input.emailSubject, c.emailSubject) ?? null) : null,
      emailBody: channel === 'email' ? (pick(input.emailBody, c.emailBody) ?? null) : null,
      scheduledAt: input.scheduledAt === undefined ? c.scheduledAt : input.scheduledAt ? new Date(input.scheduledAt) : null,
    };
    const draft = input.aiRunId !== undefined ? await applyDraft(ctx, input.aiRunId) : { aiAssisted: c.aiAssisted, aiRunId: c.aiRunId };
    await ctx.tx.update(marketingCampaigns).set({ ...next, ...draft, contentHash: hashOf(next, s), updatedBy: actor.userId }).where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({
      action: 'marketing.campaigns.update',
      targetType: 'marketing_campaign',
      targetId: c.id,
      before: { name: c.name, segmentId: c.segmentId, channel: c.channel, templateKey: c.templateKey, templateParams: c.templateParams, emailSubject: c.emailSubject, emailBody: c.emailBody, scheduledAt: isoOrNull(c.scheduledAt) },
      after: { ...next, scheduledAt: isoOrNull(next.scheduledAt), ...draft },
    });
    return detail(ctx, await loadCampaign(ctx, c.id));
  },
});

// ── Review ───────────────────────────────────────────────────────────────────────
function contentProblems(c: CampaignRow): Record<string, string> {
  const p: Record<string, string> = {};
  if (c.channel === 'whatsapp' && !c.templateKey) p.templateKey = 'validation.required';
  if (c.channel === 'email' && !c.emailSubject) p.emailSubject = 'validation.required';
  if (c.channel === 'email' && !c.emailBody) p.emailBody = 'validation.required';
  return p;
}

export const submitCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.submit',
  method: 'POST',
  path: '/marketing/campaigns/{campaignId}/submit',
  summary: S('Enviar campanha para revisão', 'Submit a campaign for review', 'Enviar campaña a revisión'),
  permission: PERM.CAMPAIGN_WRITE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ campaignId: zId() }),
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const c = await loadCampaign(ctx, input.campaignId, { lock: true });
    if (c.status !== 'draft') throw new AppError('invalid_state', { details: { status: c.status, expected: 'draft' } });
    const problems = contentProblems(c);
    if (c.channel === 'whatsapp' && c.templateKey && !(await sendable(ctx, c)).template) problems.templateKey = 'marketing.template_unavailable';
    if (Object.keys(problems).length) throw new AppError('validation_failed', { details: { fields: problems } });
    const s = await segmentOf(ctx, c);
    if (s.deletedAt) throw new AppError('conflict', { details: { reason: 'segment_archived' } });
    const now = ctx.services.now();
    await ctx.tx.update(marketingCampaigns).set({ status: 'in_review', contentHash: hashOf(c, s), submittedAt: now, submittedBy: actor.userId, returnedAt: null, returnedBy: null, returnReason: null, updatedBy: actor.userId }).where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({ action: 'marketing.campaigns.submit', targetType: 'marketing_campaign', targetId: c.id, before: { status: c.status }, after: { status: 'in_review' } });
    await notifyReviewers(ctx, c, actor.userId, now);
    return detail(ctx, await loadCampaign(ctx, c.id));
  },
});

export const returnCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.return_to_draft',
  method: 'POST',
  path: '/marketing/campaigns/{campaignId}/return',
  summary: S('Devolver campanha para edição', 'Return a campaign for editing', 'Devolver campaña para edición'),
  permission: PERM.CAMPAIGN_WRITE,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ campaignId: zId(), reason: zReason().optional() }),
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const c = await loadCampaign(ctx, input.campaignId, { lock: true });
    if (c.status !== 'in_review') throw new AppError('invalid_state', { details: { status: c.status, expected: 'in_review' } });
    await ctx.tx.update(marketingCampaigns).set({ status: 'draft', returnedAt: ctx.services.now(), returnedBy: actor.userId, returnReason: input.reason ?? null, updatedBy: actor.userId }).where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({ action: 'marketing.campaigns.return_to_draft', targetType: 'marketing_campaign', targetId: c.id, before: { status: c.status }, after: { status: 'draft', reason: input.reason ?? null } });
    return detail(ctx, await loadCampaign(ctx, c.id));
  },
});

// ── Confirmation (the only way anything is sent) ─────────────────────────────────
export const DISPATCH_JOB = 'marketing.campaign_dispatch';

export function snapshotOf(e: CampaignEstimate): CampaignEstimateSnapshot {
  return { recipients: e.recipients, excluded: e.excluded, sender: e.sender, meter: e.meter, unitPriceCents: e.unitPriceCents, perQuantity: e.perQuantity, amountCents: e.amountCents, costCents: e.costCents, currency: e.currency, priced: e.priced };
}

const zConfirm = z.object({
  campaignId: zId(),
  /** The content the person reviewed (from the estimate). */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** At most this many recipients and this amount (what the person saw). */
  expectedRecipients: z.number().int().min(1).max(10_000_000),
  expectedAmountCents: z.number().int().min(0).max(100_000_000_000),
});

/** Re-checks everything the person saw; anything that grew or changed needs a new look. */
async function confirmable(ctx: ActionContext, c: CampaignRow, input: z.infer<typeof zConfirm>): Promise<CampaignEstimate> {
  const e = await estimateCampaign(ctx, c);
  if (e.contentHash !== input.contentHash) throw new AppError('conflict', { details: { reason: 'content_changed', contentHash: e.contentHash } });
  const blockers = e.blockers;
  if (blockers.includes('spend_paused')) throw new AppError('spend_paused', { details: { meter: e.meter ?? EMAIL_METER } });
  if (blockers.includes('spend_limit_reached')) throw new AppError('spend_limit_reached', { details: { meter: e.meter ?? EMAIL_METER } });
  if (blockers.length) throw new AppError('conflict', { details: { reason: blockers[0], blockers } });
  if (e.recipients > input.expectedRecipients || e.amountCents > input.expectedAmountCents) {
    throw new AppError('conflict', { details: { reason: 'estimate_changed', recipients: e.recipients, amountCents: e.amountCents, currency: e.currency } });
  }
  return e;
}

/** Freezes the audience: each eligible patient becomes one pending recipient (once per campaign). */
async function freezeRecipients(ctx: ActionContext, c: CampaignRow): Promise<number> {
  const s = await segmentOf(ctx, c);
  const { filters, fc } = await audience(ctx, c, s);
  await ctx.tx.execute(sql`
    insert into marketing_campaign_recipients (organization_id, clinic_id, campaign_id, patient_id, channel, status)
    select ${c.organizationId}, ${c.clinicId}, ${c.id}, p.id, ${c.channel}, 'pending'
    from patients p where ${segmentWhere(filters, fc)} and ${eligibleSql(c.channel, fc.now)}
    on conflict (campaign_id, patient_id) do nothing`);
  const [{ n } = { n: 0 }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(marketingCampaignRecipients).where(eq(marketingCampaignRecipients.campaignId, c.id));
  return n;
}

export function enqueueDispatch(ctx: Pick<ActionContext, 'afterCommit' | 'services'>, campaignId: string, at: Date): void {
  ctx.afterCommit(async () => {
    await ctx.services.jobs.enqueue(DISPATCH_JOB, { campaignId, at: at.toISOString() });
  });
}

export const confirmCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.confirm',
  method: 'POST',
  path: '/marketing/campaigns/{campaignId}/confirm',
  summary: S('Confirmar e enviar campanha (tem custo)', 'Confirm and send a campaign (has a cost)', 'Confirmar y enviar campaña (tiene costo)'),
  permission: PERM.CAMPAIGN_SEND,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'user' },
  input: zConfirm,
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    requireUnit(ctx, PERM.CAMPAIGN_SEND, clinicOf(ctx));
    const c = await loadCampaign(ctx, input.campaignId, { lock: true });
    if (c.status !== 'in_review') throw new AppError('invalid_state', { details: { status: c.status, expected: 'in_review' } });
    const e = await confirmable(ctx, c, input);
    const now = ctx.services.now();
    const later = c.scheduledAt && c.scheduledAt.getTime() > now.getTime();
    await ctx.tx
      .update(marketingCampaigns)
      .set({
        status: later ? 'scheduled' : 'sending',
        confirmedAt: now,
        confirmedBy: actor.userId,
        estimate: snapshotOf(e),
        approvedAmountCents: e.amountCents,
        approvedCurrency: e.currency,
        startedAt: later ? null : now,
        updatedBy: actor.userId,
      })
      .where(eq(marketingCampaigns.id, c.id));
    const total = await freezeRecipients(ctx, c);
    await ctx.tx.update(marketingCampaigns).set({ recipientsTotal: total }).where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({
      action: 'marketing.campaigns.confirm',
      targetType: 'marketing_campaign',
      targetId: c.id,
      before: { status: c.status },
      after: { status: later ? 'scheduled' : 'sending', contentHash: e.contentHash, recipients: total, amountCents: e.amountCents, costCents: e.costCents, currency: e.currency, sender: e.sender, scheduledAt: isoOrNull(c.scheduledAt) },
    });
    enqueueDispatch(ctx, c.id, later ? c.scheduledAt! : now);
    return detail(ctx, await loadCampaign(ctx, c.id));
  },
});

// ── Pause / resume / stop ────────────────────────────────────────────────────────
const zResume = z.object({ campaignId: zId(), expectedAmountCents: z.number().int().min(0).max(100_000_000_000) });

const zResumeEstimate = z.object({
  remaining: z.number().int(),
  alreadySent: z.number().int(),
  amountCents: z.number().int(),
  currency: z.string(),
  priced: z.boolean(),
  blockers: z.array(z.enum(BLOCKERS)),
});

/** What resuming a paused campaign costs in total (sent so far plus the rest, at today's price). */
async function resumeEstimate(ctx: ActionContext, c: CampaignRow): Promise<z.infer<typeof zResumeEstimate>> {
  const [counts] = await ctx.tx
    .select({ pending: sql<number>`count(*) filter (where ${marketingCampaignRecipients.status} = 'pending')::int`, sent: sql<number>`count(*) filter (where ${marketingCampaignRecipients.status} = 'queued')::int` })
    .from(marketingCampaignRecipients)
    .where(eq(marketingCampaignRecipients.campaignId, c.id));
  const remaining = counts?.pending ?? 0;
  const alreadySent = counts?.sent ?? 0;
  const orgId = orgOf(ctx);
  const { sender, template } = await sendable(ctx, c);
  const meter = c.channel === 'whatsapp' ? CAMPAIGN_METER : null;
  const price = sender === 'platform' && meter ? await meterPrice(ctx.tx, meter, orgId) : null;
  const cost = campaignCost({ sender, recipients: remaining + alreadySent, price, meter, currency: await orgCurrency(ctx.tx, orgId) });
  const blockers: Blocker[] = [];
  if (sender === 'none') blockers.push('channel_not_connected');
  else if (c.channel === 'whatsapp' && !template) blockers.push('template_unavailable');
  if (sender === 'platform' && !cost.priced) blockers.push('price_missing');
  if (remaining === 0) blockers.push('no_recipients');
  try {
    const rest = campaignCost({ sender, recipients: remaining, price, meter, currency: cost.currency });
    await ctx.services.spend.assertAllowed({ orgId, meter: meter ?? EMAIL_METER, estimatedAmountCents: rest.amountCents, estimatedCostCents: rest.costCents });
  } catch (error) {
    if (!isAppError(error) || (error.code !== 'spend_paused' && error.code !== 'spend_limit_reached')) throw error;
    blockers.push(error.code);
  }
  return { remaining, alreadySent, amountCents: cost.amountCents, currency: cost.currency, priced: cost.priced, blockers };
}

export const campaignResumeEstimate = defineAction({
  ...base,
  id: 'marketing.campaigns.resume_estimate',
  method: 'GET',
  path: '/marketing/campaigns/{campaignId}/resume-estimate',
  summary: S('Custo para retomar uma campanha pausada', 'Cost of resuming a paused campaign', 'Costo de reanudar una campaña pausada'),
  permission: PERM.CAMPAIGN_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ campaignId: zId() }),
  output: zResumeEstimate,
  handler: async (ctx, input) => resumeEstimate(ctx, await loadCampaign(ctx, input.campaignId)),
});

export const resumeCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.resume',
  method: 'POST',
  path: '/marketing/campaigns/{campaignId}/resume',
  summary: S('Retomar campanha pausada (tem custo)', 'Resume a paused campaign (has a cost)', 'Reanudar campaña pausada (tiene costo)'),
  permission: PERM.CAMPAIGN_SEND,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: zResume,
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const c = await loadCampaign(ctx, input.campaignId, { lock: true });
    if (c.status !== 'paused') throw new AppError('invalid_state', { details: { status: c.status, expected: 'paused' } });
    const e = await resumeEstimate(ctx, c);
    if (e.blockers.includes('spend_paused')) throw new AppError('spend_paused', { details: {} });
    if (e.blockers.includes('spend_limit_reached')) throw new AppError('spend_limit_reached', { details: {} });
    if (e.blockers.length) throw new AppError('conflict', { details: { reason: e.blockers[0], blockers: e.blockers } });
    if (e.amountCents > input.expectedAmountCents) throw new AppError('conflict', { details: { reason: 'estimate_changed', amountCents: e.amountCents, currency: e.currency } });
    const now = ctx.services.now();
    await ctx.tx
      .update(marketingCampaigns)
      .set({ status: 'sending', pausedAt: null, pausedReason: null, approvedAmountCents: e.amountCents, approvedCurrency: e.currency, startedAt: c.startedAt ?? now, updatedBy: actor.userId })
      .where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({ action: 'marketing.campaigns.resume', targetType: 'marketing_campaign', targetId: c.id, before: { status: c.status, pausedReason: c.pausedReason, approvedAmountCents: c.approvedAmountCents }, after: { status: 'sending', approvedAmountCents: e.amountCents, remaining: e.remaining } });
    enqueueDispatch(ctx, c.id, now);
    return detail(ctx, await loadCampaign(ctx, c.id));
  },
});

export const stopCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.stop',
  method: 'POST',
  path: '/marketing/campaigns/{campaignId}/stop',
  summary: S('Parar campanha', 'Stop a campaign', 'Detener campaña'),
  permission: PERM.CAMPAIGN_STOP,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ campaignId: zId(), reason: zReason() }),
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const c = await loadCampaign(ctx, input.campaignId, { lock: true });
    if (!ACTIVE.includes(c.status)) throw new AppError('invalid_state', { details: { status: c.status, expected: ACTIVE } });
    const now = ctx.services.now();
    const cancelled = await ctx.tx
      .update(marketingCampaignRecipients)
      .set({ status: 'cancelled', reason: 'campaign_stopped' })
      .where(and(eq(marketingCampaignRecipients.campaignId, c.id), eq(marketingCampaignRecipients.status, 'pending')))
      .returning({ id: marketingCampaignRecipients.id });
    await ctx.tx.update(marketingCampaigns).set({ status: 'stopped', stoppedAt: now, stoppedBy: actor.userId, stopReason: input.reason, updatedBy: actor.userId }).where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({ action: 'marketing.campaigns.stop', targetType: 'marketing_campaign', targetId: c.id, before: { status: c.status }, after: { status: 'stopped', reason: input.reason, cancelled: cancelled.length } });
    return detail(ctx, await loadCampaign(ctx, c.id));
  },
});

// ── Archive / restore (soft delete) ──────────────────────────────────────────────
export const archiveCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.archive',
  method: 'POST',
  path: '/marketing/campaigns/{campaignId}/archive',
  summary: S('Arquivar campanha', 'Archive a campaign', 'Archivar campaña'),
  permission: PERM.CAMPAIGN_WRITE,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ campaignId: zId(), reason: zReason() }),
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const c = await loadCampaign(ctx, input.campaignId, { lock: true });
    if (ACTIVE.includes(c.status)) throw new AppError('invalid_state', { details: { status: c.status, reason: 'stop_first' } });
    await ctx.tx.update(marketingCampaigns).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({ action: 'marketing.campaigns.archive', targetType: 'marketing_campaign', targetId: c.id, before: { archived: false }, after: { archived: true, reason: input.reason } });
    return detail(ctx, await loadCampaign(ctx, c.id, { includeArchived: true }));
  },
});

export const restoreCampaign = defineAction({
  ...base,
  id: 'marketing.campaigns.restore',
  method: 'POST',
  path: '/marketing/campaigns/{campaignId}/restore',
  summary: S('Restaurar campanha arquivada', 'Restore an archived campaign', 'Restaurar campaña archivada'),
  permission: PERM.CAMPAIGN_WRITE,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ campaignId: zId() }),
  output: zCampaignDetail,
  handler: async (ctx, input) => {
    requireActor(ctx);
    const c = await loadCampaign(ctx, input.campaignId, { includeArchived: true, lock: true });
    if (!c.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_archived' } });
    await ctx.tx.update(marketingCampaigns).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(marketingCampaigns.id, c.id));
    await ctx.audit({ action: 'marketing.campaigns.restore', targetType: 'marketing_campaign', targetId: c.id, before: { archived: true, reason: c.deletionReason }, after: { archived: false } });
    return detail(ctx, await loadCampaign(ctx, c.id));
  },
});

export const campaignActions = [
  listCampaigns,
  getCampaign,
  campaignOptions,
  campaignEstimate,
  campaignRecipients,
  createCampaign,
  updateCampaign,
  submitCampaign,
  returnCampaign,
  confirmCampaign,
  campaignResumeEstimate,
  resumeCampaign,
  stopCampaign,
  archiveCampaign,
  restoreCampaign,
];
export { EXCLUSION_REASONS };
