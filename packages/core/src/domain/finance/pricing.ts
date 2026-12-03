import type Anthropic from '@anthropic-ai/sdk';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  financePriceSuggestions,
  financeProcedurePricing,
  newId,
  procedures,
  withContext,
  type PriceSuggestionInputs,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AI_METERS } from '../../ai/engine';
import { AppError } from '../../errors';
import { iso, isoOrNull, requireActor, S, zId, zIso, zReason } from '../shared';
import { acceptRefinement, suggestPrice, timeCostCents, type PriceReason } from './calc';
import { loadSettings, orgScope, TAGS, trailing, viewOf } from './context';
import { procedureEconomics } from './economics';
import { loadBookings, loadRevenue, loadSessionCosts } from './ledger';
import { FINANCE_PERMISSIONS as PERM } from './permissions';
import { bandOut, zBand } from './settings';

/**
 * Smart Pricing. The deterministic engine (calc.ts `suggestPrice`) proposes a price per procedure
 * from the real cost of its sessions over the last N days (products by lot, professional and room
 * time, payment fees), the target margin, the clinic's market band and demand (bookings now versus
 * the window before). The AI may explain and refine it — only when a person asks, metered, within
 * the Founder's limits — and never decides: a person with permission confirms, which changes the
 * procedure's price (audited before/after), or dismisses it.
 */

type SuggestionRow = typeof financePriceSuggestions.$inferSelect;

const REASONS = [
  'price_missing',
  'below_cost',
  'increase',
  'decrease',
  'unchanged',
  'demand_up',
  'demand_down',
  'cost_floor',
  'raised_to_market',
  'capped_by_market',
  'market_below_cost',
  'margin_below_target',
  'cost_estimated',
  'no_cost_data',
] as const satisfies readonly PriceReason[];

export const zSuggestion = z.object({
  id: zId(),
  procedureId: zId(),
  currency: z.string(),
  currentPriceCents: z.number().int().nullable(),
  suggestedPriceCents: z.number().int(),
  costPerSessionCents: z.number().int(),
  targetMarginBp: z.number().int(),
  marginAtSuggestedBp: z.number().int().nullable(),
  inputs: z.object({
    sessions: z.number().int(),
    productCents: z.number().int(),
    timeCents: z.number().int(),
    feeCents: z.number().int(),
    estimated: z.boolean(),
    costPlusCents: z.number().int(),
    demand: z.object({ recent: z.number().int(), previous: z.number().int(), adjustBp: z.number().int() }),
    band: z.object({ minCents: z.number().int(), maxCents: z.number().int() }).nullable(),
    roundingMinor: z.number().int(),
    lookbackDays: z.number().int(),
  }),
  reasons: z.array(z.enum(REASONS)),
  status: z.enum(['open', 'confirmed', 'dismissed', 'superseded']),
  ai: z
    .object({
      explanation: z.string(),
      refinedPriceCents: z.number().int().nullable(),
      model: z.string().nullable(),
      cost: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
      explainedAt: zIso(),
    })
    .nullable(),
  confirmedPriceCents: z.number().int().nullable(),
  decidedAt: zIso().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: zIso(),
});

const marginAt = (price: number, cost: number) =>
  price > 0 ? Math.round(((price - cost) * 10_000) / price) : null;

export const suggestionOut = (s: SuggestionRow): z.input<typeof zSuggestion> => ({
  id: s.id,
  procedureId: s.procedureId,
  currency: s.currency,
  currentPriceCents: s.currentPriceCents,
  suggestedPriceCents: s.suggestedPriceCents,
  costPerSessionCents: s.costPerSessionCents,
  targetMarginBp: s.targetMarginBp,
  marginAtSuggestedBp: marginAt(s.suggestedPriceCents, s.costPerSessionCents),
  inputs: s.inputs,
  reasons: s.reasons.filter((r): r is PriceReason => (REASONS as readonly string[]).includes(r)),
  status: s.status,
  ai:
    s.aiExplanation && s.aiExplainedAt
      ? {
          explanation: s.aiExplanation,
          refinedPriceCents: s.aiRefinedPriceCents,
          model: s.aiModel,
          cost:
            s.aiCostCents !== null && s.aiCostCurrency
              ? { amountCents: s.aiCostCents, currency: s.aiCostCurrency }
              : null,
          explainedAt: iso(s.aiExplainedAt),
        }
      : null,
  confirmedPriceCents: s.confirmedPriceCents,
  decidedAt: isoOrNull(s.decidedAt),
  decisionNote: s.decisionNote,
  createdAt: iso(s.createdAt),
});

const base = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: orgScope };

const zProcedureRef = z.object({
  id: zId(),
  name: z.string(),
  category: z.string(),
  active: z.boolean(),
  durationMinutes: z.number().int(),
  price: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
});

export const listPricing = defineAction({
  ...base,
  id: 'finance.pricing.list',
  method: 'GET',
  path: '/finance/pricing',
  summary: S(
    'Preços dos procedimentos e sugestões',
    'Procedure prices and suggestions',
    'Precios de los procedimientos y sugerencias',
  ),
  permission: PERM.PRICING_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ includeInactive: z.enum(['true', 'false']).optional() }),
  output: z.object({
    items: z.array(
      z.object({
        procedure: zProcedureRef,
        band: zBand.nullable(),
        suggestion: zSuggestion.nullable(),
        lastDecision: zSuggestion.nullable(),
      }),
    ),
    settings: z.object({
      targetMarginBp: z.number().int(),
      pricingLookbackDays: z.number().int(),
      currency: z.string(),
    }),
  }),
  handler: async (ctx, input) => {
    const orgId = ctx.tenant.orgId as string;
    const procs = await ctx.tx
      .select()
      .from(procedures)
      .where(
        and(
          eq(procedures.organizationId, orgId),
          isNull(procedures.deletedAt),
          input.includeInactive === 'true' ? undefined : eq(procedures.active, true),
        ),
      )
      .orderBy(procedures.name)
      .limit(1000);
    const ids = procs.map((p) => p.id);
    const bands = ids.length
      ? await ctx.tx
          .select()
          .from(financeProcedurePricing)
          .where(
            and(inArray(financeProcedurePricing.procedureId, ids), isNull(financeProcedurePricing.deletedAt)),
          )
      : [];
    const open = ids.length
      ? await ctx.tx
          .select()
          .from(financePriceSuggestions)
          .where(
            and(
              inArray(financePriceSuggestions.procedureId, ids),
              eq(financePriceSuggestions.status, 'open'),
              isNull(financePriceSuggestions.deletedAt),
            ),
          )
      : [];
    const decided = ids.length
      ? await ctx.tx
          .selectDistinctOn([financePriceSuggestions.procedureId])
          .from(financePriceSuggestions)
          .where(
            and(
              inArray(financePriceSuggestions.procedureId, ids),
              inArray(financePriceSuggestions.status, ['confirmed', 'dismissed']),
              isNull(financePriceSuggestions.deletedAt),
            ),
          )
          .orderBy(financePriceSuggestions.procedureId, desc(financePriceSuggestions.decidedAt))
      : [];
    const settings = await loadSettings(ctx.tx, orgId);
    return {
      items: procs.map((p) => {
        const b = bands.find((x) => x.procedureId === p.id);
        const s = open.find((x) => x.procedureId === p.id);
        const d = decided.find((x) => x.procedureId === p.id);
        return {
          procedure: {
            id: p.id,
            name: p.name,
            category: p.category,
            active: p.active,
            durationMinutes: p.durationMinutes,
            price:
              p.priceCents !== null && p.currency
                ? { amountCents: p.priceCents, currency: p.currency }
                : null,
          },
          band: b ? bandOut(b) : null,
          suggestion: s ? suggestionOut(s) : null,
          lastDecision: d ? suggestionOut(d) : null,
        };
      }),
      settings: {
        targetMarginBp: settings.targetMarginBp,
        pricingLookbackDays: settings.pricingLookbackDays,
        currency: settings.currency,
      },
    };
  },
});

/** Default hourly rates (unit defaults, highest across units — conservative) effective today, in `currency`. */
async function defaultRates(ctx: ActionContext, orgId: string, currency: string, today: string) {
  const r = await ctx.tx.execute<{ kind: 'professional' | 'room'; cents: number }>(sql`
    select kind, max(hourly_cost_cents)::bigint as cents from (
      select distinct on (clinic_id, kind) clinic_id, kind, hourly_cost_cents from finance_cost_rates
      where organization_id = ${orgId} and subject_id is null and deleted_at is null and currency = ${currency} and effective_from <= ${today}::date
      order by clinic_id, kind, effective_from desc) x
    group by kind`);
  return {
    professional: Number(r.rows.find((x) => x.kind === 'professional')?.cents ?? 0),
    room: Number(r.rows.find((x) => x.kind === 'room')?.cents ?? 0),
  };
}

export const generateSuggestions = defineAction({
  ...base,
  id: 'finance.pricing.suggest',
  method: 'POST',
  path: '/finance/pricing/suggestions',
  summary: S(
    'Calcular sugestões de preço (motor determinístico)',
    'Calculate price suggestions (deterministic engine)',
    'Calcular sugerencias de precio (motor determinista)',
  ),
  permission: PERM.PRICING_GENERATE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ procedureId: zId().optional() }),
  output: z.object({ items: z.array(zSuggestion) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const view = await viewOf(ctx, 'true');
    const settings = await loadSettings(ctx.tx, view.orgId);
    const procs = await ctx.tx
      .select()
      .from(procedures)
      .where(
        and(
          eq(procedures.organizationId, view.orgId),
          isNull(procedures.deletedAt),
          input.procedureId ? eq(procedures.id, input.procedureId) : eq(procedures.active, true),
        ),
      )
      .limit(1000);
    if (input.procedureId && !procs.length)
      throw new AppError('not_found', { details: { resource: 'procedure' } });
    const lookback = settings.pricingLookbackDays;
    const window = trailing(view, lookback);
    const scope = { orgId: view.orgId, clinicId: null, timeZone: view.timeZone };
    const economics = procedureEconomics(
      await loadSessionCosts(ctx.tx, scope, window),
      await loadRevenue(ctx.tx, scope, window),
    );
    const now = ctx.services.now();
    const day = 86_400_000;
    const recent = await loadBookings(ctx.tx, view.orgId, new Date(now.getTime() - lookback * day), now);
    const previous = await loadBookings(
      ctx.tx,
      view.orgId,
      new Date(now.getTime() - 2 * lookback * day),
      new Date(now.getTime() - lookback * day),
    );
    const bands = await ctx.tx
      .select()
      .from(financeProcedurePricing)
      .where(
        and(
          eq(financeProcedurePricing.organizationId, view.orgId),
          isNull(financeProcedurePricing.deletedAt),
        ),
      );
    const rates = new Map<string, Awaited<ReturnType<typeof defaultRates>>>();
    const out: SuggestionRow[] = [];
    for (const p of procs) {
      const currency = p.currency ?? settings.currency;
      const e = economics.find((x) => x.procedureId === p.id);
      const a = e?.amounts.find((x) => x.currency === currency);
      const sessions = e?.sessions ?? 0;
      let product = 0;
      let time = 0;
      let fees = 0;
      let cost: number;
      const estimated = sessions === 0;
      if (!estimated) {
        product = a ? Math.round(a.productCost / sessions) : 0;
        time = a ? Math.round((a.professionalTime + a.roomTime) / sessions) : 0;
        fees = a ? Math.round(a.fees / sessions) : 0;
        cost = a?.costPerSession ?? 0;
      } else {
        if (!rates.has(currency))
          rates.set(currency, await defaultRates(ctx, view.orgId, currency, view.today));
        const r = rates.get(currency)!;
        time = timeCostCents(p.durationMinutes, r.professional) + timeCostCents(p.durationMinutes, r.room);
        cost = time;
      }
      const b = bands.find((x) => x.procedureId === p.id);
      const band =
        b && b.currency === currency && b.marketMinCents !== null && b.marketMaxCents !== null
          ? { minCents: b.marketMinCents, maxCents: b.marketMaxCents }
          : null;
      const target = b?.targetMarginBp ?? settings.targetMarginBp;
      const demand = { recent: recent.get(p.id) ?? 0, previous: previous.get(p.id) ?? 0 };
      const currentPrice = p.priceCents !== null && p.currency === currency ? p.priceCents : null;
      const s = suggestPrice({
        currency,
        costPerSessionCents: cost,
        targetMarginBp: target,
        band,
        demand,
        roundingMinor: settings.priceRoundingMinor,
        currentPriceCents: currentPrice,
        estimated,
      });
      const inputs: PriceSuggestionInputs = {
        sessions,
        productCents: product,
        timeCents: time,
        feeCents: fees,
        estimated,
        costPlusCents: s.costPlusCents,
        demand: { ...demand, adjustBp: s.demandAdjustBp },
        band,
        roundingMinor: s.roundingMinor,
        lookbackDays: lookback,
      };
      await ctx.tx
        .update(financePriceSuggestions)
        .set({ status: 'superseded' })
        .where(
          and(
            eq(financePriceSuggestions.procedureId, p.id),
            eq(financePriceSuggestions.status, 'open'),
            isNull(financePriceSuggestions.deletedAt),
          ),
        );
      const [row] = await ctx.tx
        .insert(financePriceSuggestions)
        .values({
          id: newId(),
          organizationId: view.orgId,
          procedureId: p.id,
          currency,
          currentPriceCents: currentPrice,
          suggestedPriceCents: s.suggestedCents,
          costPerSessionCents: cost,
          targetMarginBp: target,
          inputs,
          reasons: s.reasons,
          createdBy: actor.userId,
        })
        .returning();
      out.push(row!);
    }
    await ctx.audit({
      action: 'finance.pricing.suggest',
      targetType: 'organization',
      targetId: view.orgId,
      after: {
        suggestions: out.map((s) => ({
          id: s.id,
          procedureId: s.procedureId,
          suggestedPriceCents: s.suggestedPriceCents,
          currency: s.currency,
        })),
      },
    });
    return { items: out.map(suggestionOut) };
  },
});

async function loadSuggestion(ctx: ActionContext, id: string, lock = false) {
  const q = ctx.tx
    .select()
    .from(financePriceSuggestions)
    .where(
      and(
        eq(financePriceSuggestions.id, id),
        eq(financePriceSuggestions.organizationId, ctx.tenant.orgId as string),
        isNull(financePriceSuggestions.deletedAt),
      ),
    );
  const [s] = lock ? await q.for('update') : await q;
  if (!s) throw new AppError('not_found', { details: { resource: 'price_suggestion' } });
  return s;
}

export const getSuggestion = defineAction({
  ...base,
  id: 'finance.pricing.get',
  method: 'GET',
  path: '/finance/pricing/suggestions/{suggestionId}',
  summary: S('Sugestão de preço', 'Price suggestion', 'Sugerencia de precio'),
  permission: PERM.PRICING_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ suggestionId: zId() }),
  output: z.object({ suggestion: zSuggestion, procedure: zProcedureRef, band: zBand.nullable() }),
  handler: async (ctx, input) => {
    const s = await loadSuggestion(ctx, input.suggestionId);
    const [p] = await ctx.tx.select().from(procedures).where(eq(procedures.id, s.procedureId));
    const [b] = await ctx.tx
      .select()
      .from(financeProcedurePricing)
      .where(
        and(
          eq(financeProcedurePricing.procedureId, s.procedureId),
          isNull(financeProcedurePricing.deletedAt),
        ),
      );
    return {
      suggestion: suggestionOut(s),
      procedure: {
        id: p!.id,
        name: p!.name,
        category: p!.category,
        active: p!.active,
        durationMinutes: p!.durationMinutes,
        price:
          p!.priceCents !== null && p!.currency
            ? { amountCents: p!.priceCents, currency: p!.currency }
            : null,
      },
      band: b ? bandOut(b) : null,
    };
  },
});

// ── AI explanation (on request, metered) ──────────────────────────────────────────────

const TOOL = 'price_explanation';
const zModelAnswer = z.object({
  explanation: z.string().trim().min(10).max(3000),
  refinedPriceCents: z.number().int().min(0).nullable().optional(),
  factors: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
});

const SYSTEM = [
  'You explain a price suggestion for a procedure of a facial-aesthetics clinic to the clinic owner.',
  'The suggestion was computed by a deterministic engine: cost per session (products by lot, professional and room time, payment fees), target margin, the local market band the clinic configured, and demand (bookings in the recent window versus the one before).',
  'Explain plainly why the price is what it is, which inputs matter most and what the clinic should check (for example missing costs or a market band below cost). Use only the numbers given; never invent data.',
  'You may propose a refined price (integer minor units of the same currency) only when the inputs clearly justify it; it must stay within the market band, never below cost and within 15% of the suggested price. Otherwise leave it null.',
  'You do not decide: a person confirms or dismisses. Answer through the price_explanation tool, in the language requested.',
].join('\n');

function toolSchema(): Anthropic.Tool {
  return {
    name: TOOL,
    description: 'The explanation of the price suggestion, an optional refined price and the main factors.',
    input_schema: z.toJSONSchema(zModelAnswer, { io: 'input' }) as Anthropic.Tool.InputSchema,
  };
}

export const explainSuggestion = defineAction({
  ...base,
  id: 'finance.pricing.explain',
  method: 'POST',
  path: '/finance/pricing/suggestions/{suggestionId}/explain',
  summary: S(
    'Pedir à IA a explicação da sugestão de preço (tem custo)',
    'Ask the AI to explain the price suggestion (has a cost)',
    'Pedir a la IA la explicación de la sugerencia de precio (tiene costo)',
  ),
  permission: PERM.PRICING_EXPLAIN,
  // The model call itself: never exposed to the AI as a tool.
  audit: 'mutation',
  ai: 'never',
  spend: { meter: AI_METERS.input },
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'user' },
  input: z.object({ suggestionId: zId() }),
  output: zSuggestion,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = ctx.tenant.orgId as string;
    if (!ctx.services.ai.configured)
      throw new AppError('ai_unavailable', { details: { reason: 'not_configured' } });
    const s = await loadSuggestion(ctx, input.suggestionId, true);
    if (s.status !== 'open') throw new AppError('invalid_state', { details: { status: s.status } });
    await ctx.services.spend.assertAllowed({ orgId, meter: AI_METERS.output });
    const [p] = await ctx.tx
      .select({ name: procedures.name, category: procedures.category, duration: procedures.durationMinutes })
      .from(procedures)
      .where(eq(procedures.id, s.procedureId));
    const context = JSON.stringify({
      locale: ctx.locale,
      procedure: { name: p?.name, category: p?.category, durationMinutes: p?.duration },
      currency: s.currency,
      currentPriceCents: s.currentPriceCents,
      suggestedPriceCents: s.suggestedPriceCents,
      costPerSessionCents: s.costPerSessionCents,
      targetMarginBp: s.targetMarginBp,
      inputs: s.inputs,
      reasons: s.reasons,
    });
    const key = newId();
    const response = await ctx.services.ai.create({
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: [toolSchema()],
      messages: [
        { role: 'user', content: [{ type: 'text', text: `<suggestion>\n${context}\n</suggestion>` }] },
      ],
      maxTokens: 2_000,
      effort: 'low',
    });
    // Metered in its own transaction: the cost was incurred even if this request fails afterwards.
    const cost = await withContext(ctx.services.db, { scope: 'system' }, async (tx) => {
      let amount = 0;
      let currency: string | null = null;
      const usage: [string, number][] = [
        [AI_METERS.input, response.usage.inputTokens],
        [AI_METERS.output, response.usage.outputTokens],
        [AI_METERS.cacheRead, response.usage.cacheReadTokens],
        [AI_METERS.cacheWrite, response.usage.cacheWriteTokens],
      ];
      for (const [meter, quantity] of usage) {
        if (quantity <= 0) continue;
        const idempotencyKey = `finance-explain:${key}:${meter}`;
        const e = await ctx.services.spend.record(tx, {
          orgId,
          clinicId: ctx.tenant.clinicId,
          meter,
          quantity,
          idempotencyKey,
          sourceType: 'action',
          sourceId: key,
          actorUserId: actor.userId,
          note: 'finance.pricing.explain',
        });
        amount += e.amountCents;
        if (!currency) {
          const c = await tx.execute<{ currency: string }>(
            sql`select currency from spend_ledger where id = ${e.id}::uuid limit 1`,
          );
          currency = c.rows[0]?.currency ?? null;
        }
      }
      return { amountCents: amount, currency: currency ?? 'BRL' };
    });
    if (response.stopReason === 'refusal') throw new AppError('ai_refused');
    const use = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === TOOL,
    );
    const parsed = zModelAnswer.safeParse(use?.input);
    if (!parsed.success)
      throw new AppError('ai_unavailable', { details: { reason: 'invalid_structured_output' } });
    const band = s.inputs.band;
    const refined =
      typeof parsed.data.refinedPriceCents === 'number'
        ? acceptRefinement(parsed.data.refinedPriceCents, {
            suggestedCents: s.suggestedPriceCents,
            costCents: s.costPerSessionCents,
            band,
          })
        : null;
    const factors = parsed.data.factors?.length
      ? `\n\n${parsed.data.factors.map((f) => `• ${f}`).join('\n')}`
      : '';
    const [row] = await ctx.tx
      .update(financePriceSuggestions)
      .set({
        aiExplanation: `${parsed.data.explanation}${factors}`,
        aiRefinedPriceCents: refined,
        aiModel: response.model,
        aiCostCents: cost.amountCents,
        aiCostCurrency: cost.currency,
        aiExplainedAt: ctx.services.now(),
        aiExplainedBy: actor.userId,
      })
      .where(eq(financePriceSuggestions.id, s.id))
      .returning();
    await ctx.audit({
      action: 'finance.pricing.explain',
      targetType: 'price_suggestion',
      targetId: s.id,
      after: {
        model: response.model,
        usage: response.usage,
        cost,
        refinedPriceCents: refined,
        refinementRejected: typeof parsed.data.refinedPriceCents === 'number' && refined === null,
      },
    });
    return suggestionOut(row!);
  },
});

// ── Decisions (a person) ───────────────────────────────────────────────────────────────

export const confirmSuggestion = defineAction({
  ...base,
  id: 'finance.pricing.confirm',
  method: 'POST',
  path: '/finance/pricing/suggestions/{suggestionId}/confirm',
  summary: S(
    'Confirmar a sugestão e alterar o preço do procedimento',
    'Confirm the suggestion and change the procedure’s price',
    'Confirmar la sugerencia y cambiar el precio del procedimiento',
  ),
  permission: PERM.PRICING_CONFIRM,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({
    suggestionId: zId(),
    /** Which price: the engine's, the AI's refinement, or one the person typed. */
    source: z.enum(['suggested', 'ai', 'custom']).default('suggested'),
    priceCents: z.number().int().min(0).max(100_000_000).optional(),
    note: z.string().trim().max(500).optional(),
  }),
  output: zSuggestion,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = ctx.tenant.orgId as string;
    // Changing a price is also editing the procedure: both keys are needed (law 4).
    if (!ctx.perms?.can('clinical.procedure.manage', { kind: 'organization', orgId }))
      throw new AppError('permission_denied', { details: { permission: 'clinical.procedure.manage' } });
    const s = await loadSuggestion(ctx, input.suggestionId, true);
    if (s.status !== 'open') throw new AppError('invalid_state', { details: { status: s.status } });
    const [p] = await ctx.tx
      .select()
      .from(procedures)
      .where(
        and(
          eq(procedures.id, s.procedureId),
          eq(procedures.organizationId, orgId),
          isNull(procedures.deletedAt),
        ),
      )
      .for('update');
    if (!p) throw new AppError('not_found', { details: { resource: 'procedure' } });
    if (p.currency && p.currency !== s.currency)
      throw new AppError('currency_mismatch', { details: { expected: p.currency, got: s.currency } });
    if ((p.priceCents ?? null) !== s.currentPriceCents)
      throw new AppError('conflict', {
        details: { reason: 'price_changed_since_suggestion', priceCents: p.priceCents },
      });
    let price: number;
    if (input.source === 'custom') {
      if (input.priceCents === undefined)
        throw new AppError('validation_failed', {
          details: { fields: { priceCents: 'validation.required' } },
        });
      price = input.priceCents;
    } else if (input.source === 'ai') {
      if (s.aiRefinedPriceCents === null)
        throw new AppError('invalid_state', { details: { reason: 'no_ai_refinement' } });
      price = s.aiRefinedPriceCents;
    } else price = s.suggestedPriceCents;
    const now = ctx.services.now();
    await ctx.tx
      .update(procedures)
      .set({ priceCents: price, currency: s.currency, updatedBy: actor.userId })
      .where(eq(procedures.id, p.id));
    const [row] = await ctx.tx
      .update(financePriceSuggestions)
      .set({
        status: 'confirmed',
        confirmedPriceCents: price,
        decidedBy: actor.userId,
        decidedAt: now,
        decisionNote: input.note || null,
      })
      .where(eq(financePriceSuggestions.id, s.id))
      .returning();
    await ctx.audit({
      action: 'finance.pricing.confirm',
      targetType: 'procedure',
      targetId: p.id,
      reason: input.note ?? null,
      before: { priceCents: p.priceCents, currency: p.currency },
      after: {
        priceCents: price,
        currency: s.currency,
        suggestionId: s.id,
        source: input.source,
        suggestedPriceCents: s.suggestedPriceCents,
      },
    });
    return suggestionOut(row!);
  },
});

export const dismissSuggestion = defineAction({
  ...base,
  id: 'finance.pricing.dismiss',
  method: 'POST',
  path: '/finance/pricing/suggestions/{suggestionId}/dismiss',
  summary: S(
    'Descartar a sugestão de preço',
    'Dismiss the price suggestion',
    'Descartar la sugerencia de precio',
  ),
  permission: PERM.PRICING_GENERATE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ suggestionId: zId(), reason: zReason() }),
  output: zSuggestion,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await loadSuggestion(ctx, input.suggestionId, true);
    if (s.status !== 'open') throw new AppError('invalid_state', { details: { status: s.status } });
    const [row] = await ctx.tx
      .update(financePriceSuggestions)
      .set({
        status: 'dismissed',
        decidedBy: actor.userId,
        decidedAt: ctx.services.now(),
        decisionNote: input.reason,
      })
      .where(eq(financePriceSuggestions.id, s.id))
      .returning();
    await ctx.audit({
      action: 'finance.pricing.dismiss',
      targetType: 'price_suggestion',
      targetId: s.id,
      reason: input.reason,
      before: { status: 'open' },
      after: { status: 'dismissed' },
    });
    return suggestionOut(row!);
  },
});

export const pricingActions = [
  listPricing,
  generateSuggestions,
  getSuggestion,
  explainSuggestion,
  confirmSuggestion,
  dismissSuggestion,
];
