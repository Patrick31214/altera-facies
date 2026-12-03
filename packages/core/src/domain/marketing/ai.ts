import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { marketingAiRuns, newId } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { aadFor } from '../../crypto/fields';
import { AI_METERS } from '../../ai/engine';
import { AppError, isAppError } from '../../errors';
import { clinicOf, orgOf } from '../clinical/shared';
import { callStructured } from '../messaging/ai-call';
import { iso, requireActor, S, zId, zIso } from '../shared';
import { requireUnit } from './access';
import { clinicName, marketingTemplates, unitSender, type MarketingTemplate } from './channel';
import { unknownVariables, VARIABLES } from './content';
import { aiMaxCost, tokensOf, type AiCost } from './estimate';
import { computeInsights, type Insight } from './insights';
import { MARKETING_PERMISSIONS as PERM } from './permissions';
import { meterPrice, orgCurrency } from './pricing';
import { countFor, readableSegment } from './segments';
import { TAGS } from './settings';

/**
 * The AI of the marketing module (law 8: it explains and proposes; law 15: never by itself, metered,
 * its maximum cost shown first). Two requests, both made by a person:
 * - the narrative: explains this unit's insights in plain language and says where to start;
 * - a campaign draft: proposes a name and the text (an approved template and its parameters for
 *   WhatsApp, a subject and body for e-mail) for an audience and a goal the person wrote.
 * The model receives only aggregated numbers, procedure names and the person's goal: never a patient.
 * Its answer is checked (templates must exist and be approved, variables must be known) and a person
 * still reviews, edits and confirms the campaign before anything is sent.
 */
const NARRATIVE_MAX_TOKENS = 1_200;
const DRAFT_MAX_TOKENS = 1_500;

const zNarrative = z.object({
  headline: z.string().min(3).max(200),
  summary: z.string().min(3).max(1_500),
  priorities: z.array(z.object({ insightKey: z.string().max(90), why: z.string().min(3).max(300) })).max(5),
});
export type Narrative = z.infer<typeof zNarrative>;

const zDraft = z.object({
  name: z.string().trim().min(2).max(120),
  templateKey: z.string().max(61).nullable().optional(),
  templateParams: z.array(z.string().trim().min(1).max(1_000)).max(20).optional(),
  emailSubject: z.string().trim().min(2).max(200).nullable().optional(),
  emailBody: z.string().trim().min(2).max(5_000).nullable().optional(),
  rationale: z.string().trim().min(3).max(600),
});
export type CampaignDraft = z.infer<typeof zDraft>;

const tool = (name: string, description: string, schema: z.ZodType) => ({
  name,
  description,
  input_schema: z.toJSONSchema(schema, { io: 'input' }) as { type: 'object'; [k: string]: unknown },
});
const NARRATIVE_TOOL = tool('present_narrative', 'The explanation of the clinic’s insights: a headline, a short summary and up to 5 priorities (each one an insight key from the data and why).', zNarrative);
const DRAFT_TOOL = tool('present_campaign_draft', 'The proposed campaign: a name, then either an approved WhatsApp template key with its parameters, or an e-mail subject and body; plus a short rationale.', zDraft);

const NARRATIVE_SYSTEM = [
  'You help the team of a facial-aesthetics clinic understand its business numbers. You explain; people decide.',
  'You receive insights computed from the clinic’s real data (each with a key, numbers and a proposed action). Never invent numbers: use only the data given.',
  'Write for the clinic owner: short, concrete, kind. Say what the numbers mean and which two or three things to look at first, referring to insights by their key.',
  'Never give medical advice and never suggest pressuring patients. Revenue figures are estimates from the price list.',
  'Answer only with the present_narrative tool, in the language requested.',
].join('\n');

const DRAFT_SYSTEM = [
  'You draft marketing messages for a facial-aesthetics clinic. A person reviews, edits and confirms every campaign; you only propose.',
  'Respect the patient: friendly, brief, honest, no pressure, no promises of results, no medical claims, no discounts unless the goal mentions them. Patients can always opt out.',
  `You may use only these variables, written in braces: ${VARIABLES.map((v) => `{${v}}`).join(', ')}. {primeiro_nome} is the patient's first name, {clinica} the clinic's name.`,
  'For WhatsApp, choose one of the approved templates given (by key) and provide exactly its number of parameters, in order; the parameters fill {{1}}, {{2}}… of the template body. For e-mail, write a subject (under 80 characters) and a plain-text body (under 900 characters) ending with the clinic name.',
  'Answer only with the present_campaign_draft tool, in the language requested.',
].join('\n');

const LANG: Record<string, string> = { 'pt-BR': 'Brazilian Portuguese', en: 'English', es: 'Spanish' };

async function estimate(ctx: ActionContext, prompt: string, maxTokens: number): Promise<AiCost & { available: boolean }> {
  const orgId = orgOf(ctx);
  const [input, output] = await Promise.all([meterPrice(ctx.tx, AI_METERS.input, orgId), meterPrice(ctx.tx, AI_METERS.output, orgId)]);
  const cost = aiMaxCost({ inputTokens: tokensOf(prompt), maxOutputTokens: maxTokens, input, output, currency: await orgCurrency(ctx.tx, orgId) });
  return { ...cost, available: ctx.services.ai.configured };
}

const zEstimate = z.object({ maxAmountCents: z.number().int(), currency: z.string(), priced: z.boolean(), available: z.boolean() });

// ── Narrative ───────────────────────────────────────────────────────────────────
/** What the model reads: the insights' numbers only (no patient appears in them). */
function narrativeRequest(insights: Insight[], locale: string): { user: string; prompt: string } {
  const data = insights.map((i) => ({ key: i.key, kind: i.kind, severity: i.severity, params: i.params, evidence: i.evidence, top: i.items.map((x) => ({ label: x.label, sessions: x.value, estimatedRevenueCents: x.amountCents ?? null })) }));
  const user = `Language: ${LANG[locale] ?? LANG['pt-BR']}\n<insights>${JSON.stringify(data)}</insights>`;
  return { user, prompt: `${NARRATIVE_SYSTEM}\n${JSON.stringify(NARRATIVE_TOOL.input_schema)}\n${user}` };
}

const zRunOut = z.object({ id: zId(), status: z.enum(['completed', 'failed']), errorCode: z.string().nullable(), costCents: z.number().int(), currency: z.string(), createdAt: zIso() });
const zNarrativeRun = zRunOut.extend({ narrative: zNarrative.nullable() });

function sealOutput(ctx: ActionContext, id: string, value: unknown): string {
  return ctx.services.crypto.encrypt(JSON.stringify(value), aadFor('marketing_ai_runs', 'output', id));
}
async function openOutput<T>(ctx: ActionContext, id: string, ciphertext: string | null): Promise<T | null> {
  if (!ciphertext) return null;
  return JSON.parse(await ctx.services.crypto.decrypt(ciphertext, aadFor('marketing_ai_runs', 'output', id))) as T;
}

const base = { tags: TAGS, auth: 'session' as const, tenant: 'clinic' as const };

export const narrativeEstimate = defineAction({
  ...base,
  id: 'marketing.narrative.estimate',
  method: 'GET',
  path: '/marketing/insights/narrative/estimate',
  summary: S('Custo máximo da análise da IA', 'Maximum cost of the AI analysis', 'Costo máximo del análisis de la IA'),
  permission: PERM.AI_USE,
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: zEstimate,
  handler: async (ctx) => estimate(ctx, narrativeRequest(await computeInsights(ctx, clinicOf(ctx)), ctx.locale).prompt, NARRATIVE_MAX_TOKENS),
});

async function recordRun(ctx: ActionContext, values: Omit<typeof marketingAiRuns.$inferInsert, 'organizationId' | 'clinicId'> & { id: string }) {
  const [row] = await ctx.tx.insert(marketingAiRuns).values({ ...values, organizationId: orgOf(ctx), clinicId: clinicOf(ctx) }).returning();
  return row!;
}

/** Calls the model (spend guard before, ledger after); a model failure is recorded, not hidden. */
async function runModel(ctx: ActionContext, runId: string, system: string, user: string, t: typeof NARRATIVE_TOOL, maxTokens: number) {
  try {
    const out = await callStructured(ctx.services, { orgId: orgOf(ctx), clinicId: clinicOf(ctx), actorUserId: ctx.actor!.userId, key: `marketing:${runId}`, system, user, tool: t, maxTokens });
    return { ok: true as const, out };
  } catch (error) {
    if (isAppError(error) && (error.code === 'ai_unavailable' || error.code === 'ai_refused')) return { ok: false as const, code: error.code };
    throw error;
  }
}

export const createNarrative = defineAction({
  ...base,
  id: 'marketing.narrative.create',
  method: 'POST',
  path: '/marketing/insights/narrative',
  summary: S('Pedir à IA que explique os insights (tem custo)', 'Ask the AI to explain the insights (has a cost)', 'Pedir a la IA que explique los insights (tiene costo)'),
  permission: PERM.AI_USE,
  audit: 'mutation',
  ai: 'never',
  spend: { meter: AI_METERS.output },
  successStatus: 201,
  rateLimit: { max: 10, windowSeconds: 60, by: 'user' },
  input: z.object({ acceptedMaxCents: z.number().int().min(0).max(100_000_000) }),
  output: zNarrativeRun,
  handler: async (ctx, input) => {
    requireActor(ctx);
    const insights = await computeInsights(ctx, clinicOf(ctx));
    const { user, prompt } = narrativeRequest(insights, ctx.locale);
    const cost = await estimate(ctx, prompt, NARRATIVE_MAX_TOKENS);
    // The person accepted a maximum; a higher one needs a new look (law 15).
    if (cost.maxAmountCents > input.acceptedMaxCents) throw new AppError('conflict', { details: { reason: 'estimate_changed', maxAmountCents: cost.maxAmountCents, currency: cost.currency } });
    const id = newId();
    const res = await runModel(ctx, id, NARRATIVE_SYSTEM, user, NARRATIVE_TOOL, NARRATIVE_MAX_TOKENS);
    const keys = new Set(insights.map((i) => i.key));
    const parsed = res.ok ? zNarrative.safeParse(res.out.input) : null;
    const narrative = parsed?.success ? { ...parsed.data, priorities: parsed.data.priorities.filter((p) => keys.has(p.insightKey)) } : null;
    const failed = !narrative;
    const row = await recordRun(ctx, {
      id,
      kind: 'narrative',
      status: failed ? 'failed' : 'completed',
      requestedBy: ctx.actor!.userId,
      acceptedMaxCents: input.acceptedMaxCents,
      outputCiphertext: narrative ? sealOutput(ctx, id, narrative) : null,
      model: res.ok ? res.out.model : null,
      inputTokens: res.ok ? res.out.inputTokens : 0,
      outputTokens: res.ok ? res.out.outputTokens : 0,
      costCents: res.ok ? res.out.costCents : 0,
      currency: cost.currency,
      errorCode: res.ok ? (failed ? 'invalid_answer' : null) : res.code,
    });
    await ctx.audit({ action: 'marketing.narrative.create', targetType: 'marketing_ai_run', targetId: id, after: { status: row.status, costCents: row.costCents, acceptedMaxCents: input.acceptedMaxCents, model: row.model } });
    return { id, status: row.status, errorCode: row.errorCode, costCents: row.costCents, currency: row.currency, createdAt: iso(row.createdAt), narrative };
  },
});

export const latestNarrative = defineAction({
  ...base,
  id: 'marketing.narrative.latest',
  method: 'GET',
  path: '/marketing/insights/narrative',
  summary: S('Última análise da IA', 'Latest AI analysis', 'Último análisis de la IA'),
  permission: PERM.INSIGHT_READ,
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: z.object({ run: zNarrativeRun.nullable() }),
  handler: async (ctx) => {
    const [row] = await ctx.tx
      .select()
      .from(marketingAiRuns)
      .where(and(eq(marketingAiRuns.clinicId, clinicOf(ctx)), eq(marketingAiRuns.kind, 'narrative'), eq(marketingAiRuns.status, 'completed'), isNull(marketingAiRuns.deletedAt)))
      .orderBy(desc(marketingAiRuns.createdAt), desc(marketingAiRuns.id))
      .limit(1);
    if (!row) return { run: null };
    return { run: { id: row.id, status: row.status, errorCode: row.errorCode, costCents: row.costCents, currency: row.currency, createdAt: iso(row.createdAt), narrative: await openOutput<Narrative>(ctx, row.id, row.outputCiphertext) } };
  },
});

// ── Campaign drafts ─────────────────────────────────────────────────────────────
const zDraftRequest = z.object({
  segmentId: zId(),
  channel: z.enum(['whatsapp', 'email']),
  goal: z.string().trim().min(5).max(500),
});

async function draftPrompt(ctx: ActionContext, req: z.infer<typeof zDraftRequest>) {
  const clinicId = clinicOf(ctx);
  const segment = await readableSegment(ctx, req.segmentId, PERM.SEGMENT_READ);
  const count = await countFor(ctx, segment.filters, segment.clinicId);
  const templates = req.channel === 'whatsapp' ? await marketingTemplates(ctx.tx, await unitSender(ctx.tx, clinicId)) : [];
  if (req.channel === 'whatsapp' && templates.length === 0) throw new AppError('conflict', { details: { reason: 'no_marketing_template' } });
  const data = {
    clinic: await clinicName(ctx.tx, clinicId),
    channel: req.channel,
    goal: req.goal,
    audience: { name: segment.name, description: segment.description, filters: segment.filters, reachable: count.eligible[req.channel] },
    templates: templates.map((t) => ({ key: t.key, language: t.language, body: t.bodyText, parameters: t.paramCount })),
  };
  const user = `Language: ${LANG[ctx.locale] ?? LANG['pt-BR']}\n<request>${JSON.stringify(data)}</request>`;
  return { user, prompt: `${DRAFT_SYSTEM}\n${JSON.stringify(DRAFT_TOOL.input_schema)}\n${user}`, templates };
}

/** The model's draft, kept only if it is valid for the channel (a person still edits and confirms it). */
export function checkDraft(d: CampaignDraft, channel: 'whatsapp' | 'email', templates: readonly MarketingTemplate[]): CampaignDraft | null {
  const texts = [d.name, ...(d.templateParams ?? []), d.emailSubject ?? '', d.emailBody ?? ''];
  if (texts.some((t) => unknownVariables(t).length > 0)) return null;
  if (channel === 'whatsapp') {
    const t = templates.find((x) => x.key === d.templateKey);
    if (!t || (d.templateParams ?? []).length !== t.paramCount) return null;
    return { name: d.name, templateKey: t.key, templateParams: d.templateParams ?? [], emailSubject: null, emailBody: null, rationale: d.rationale };
  }
  if (!d.emailSubject || !d.emailBody) return null;
  return { name: d.name, templateKey: null, templateParams: [], emailSubject: d.emailSubject, emailBody: d.emailBody, rationale: d.rationale };
}

export const draftEstimate = defineAction({
  ...base,
  id: 'marketing.ai_draft.estimate',
  method: 'POST',
  path: '/marketing/ai-drafts/estimate',
  summary: S('Custo máximo do rascunho da IA', 'Maximum cost of the AI draft', 'Costo máximo del borrador de la IA'),
  permission: PERM.AI_USE,
  audit: 'read',
  ai: 'never',
  successStatus: 200,
  input: zDraftRequest,
  output: zEstimate,
  handler: async (ctx, input) => {
    requireUnit(ctx, PERM.CAMPAIGN_WRITE, clinicOf(ctx));
    return estimate(ctx, (await draftPrompt(ctx, input)).prompt, DRAFT_MAX_TOKENS);
  },
});

export const createDraft = defineAction({
  ...base,
  id: 'marketing.ai_draft.create',
  method: 'POST',
  path: '/marketing/ai-drafts',
  summary: S('Pedir à IA um rascunho de campanha (tem custo)', 'Ask the AI for a campaign draft (has a cost)', 'Pedir a la IA un borrador de campaña (tiene costo)'),
  permission: PERM.AI_USE,
  audit: 'mutation',
  ai: 'never',
  spend: { meter: AI_METERS.output },
  successStatus: 201,
  rateLimit: { max: 10, windowSeconds: 60, by: 'user' },
  input: zDraftRequest.extend({ acceptedMaxCents: z.number().int().min(0).max(100_000_000) }),
  output: zRunOut.extend({ draft: zDraft.nullable() }),
  handler: async (ctx, input) => {
    requireActor(ctx);
    requireUnit(ctx, PERM.CAMPAIGN_WRITE, clinicOf(ctx));
    const { user, prompt, templates } = await draftPrompt(ctx, input);
    const cost = await estimate(ctx, prompt, DRAFT_MAX_TOKENS);
    if (cost.maxAmountCents > input.acceptedMaxCents) throw new AppError('conflict', { details: { reason: 'estimate_changed', maxAmountCents: cost.maxAmountCents, currency: cost.currency } });
    const id = newId();
    const res = await runModel(ctx, id, DRAFT_SYSTEM, user, DRAFT_TOOL, DRAFT_MAX_TOKENS);
    const parsed = res.ok ? zDraft.safeParse(res.out.input) : null;
    const draft = parsed?.success ? checkDraft(parsed.data, input.channel, templates) : null;
    const row = await recordRun(ctx, {
      id,
      kind: 'campaign_draft',
      status: draft ? 'completed' : 'failed',
      requestedBy: ctx.actor!.userId,
      acceptedMaxCents: input.acceptedMaxCents,
      outputCiphertext: draft ? sealOutput(ctx, id, draft) : null,
      model: res.ok ? res.out.model : null,
      inputTokens: res.ok ? res.out.inputTokens : 0,
      outputTokens: res.ok ? res.out.outputTokens : 0,
      costCents: res.ok ? res.out.costCents : 0,
      currency: cost.currency,
      errorCode: res.ok ? (draft ? null : 'invalid_answer') : res.code,
    });
    await ctx.audit({ action: 'marketing.ai_draft.create', targetType: 'marketing_ai_run', targetId: id, after: { status: row.status, segmentId: input.segmentId, channel: input.channel, costCents: row.costCents } });
    return { id, status: row.status, errorCode: row.errorCode, costCents: row.costCents, currency: row.currency, createdAt: iso(row.createdAt), draft };
  },
});

/** A completed draft of this unit (applied to a campaign by the person who saves it). */
export async function loadDraftRun(ctx: ActionContext, runId: string) {
  const [row] = await ctx.tx
    .select()
    .from(marketingAiRuns)
    .where(and(eq(marketingAiRuns.id, runId), eq(marketingAiRuns.clinicId, clinicOf(ctx)), eq(marketingAiRuns.kind, 'campaign_draft'), eq(marketingAiRuns.status, 'completed'), isNull(marketingAiRuns.deletedAt)));
  if (!row) throw new AppError('not_found', { details: { resource: 'ai_draft' } });
  return row;
}

export const aiActions = [narrativeEstimate, createNarrative, latestNarrative, draftEstimate, createDraft];
