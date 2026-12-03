import type Anthropic from '@anthropic-ai/sdk';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  newId,
  purchaseSuggestions,
  withContext,
  type PurchaseSuggestionAiProposal,
  type PurchaseSuggestionLine,
  type Tx,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AI_METERS } from '../../ai/engine';
import { AppError } from '../../errors';
import { usageAmount } from '../../money/index';
import { clinicOf, orgOf, requireOn } from '../clinical/shared';
import { displayNames } from '../emergency/people';
import { iso, pageLimit, readCursor, requireActor, S, zId, zIso, zPageInput, zReason } from '../shared';
import { totalsByCurrency } from './engine';
import { createDraftOrder } from './orders';
import { PURCHASING_PERMISSIONS as P } from './permissions';
import { HREF, isoN, money, TAGS, zMoneyOut } from './shared';
import { loadClinicStock, type ProductState } from './state';

/**
 * Purchase suggestions (law 8). The deterministic engine (consumption, lead time, minimums, the
 * hyaluronidase rule, expiry) proposes what to buy; a person may ask the AI to explain the list and
 * propose refinements, which costs money: never automatic, the estimate is shown first, the spend
 * guard and limits apply and the cost is recorded. Neither the engine nor the AI orders anything: a
 * permitted person picks and adjusts the lines and confirms, which creates draft orders per supplier.
 */
const unit = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS };

type SuggestionRow = typeof purchaseSuggestions.$inferSelect;

const REASONS = [
  'below_minimum',
  'reorder_point',
  'forecast',
  'expiring_stock',
  'hyaluronidase_safety',
  'out_of_stock',
  'on_order',
] as const;

const zLine = z.object({
  productId: zId(),
  productName: z.string(),
  productKind: z.string(),
  stockUnit: z.string(),
  supplierId: zId().nullable(),
  supplierName: z.string().nullable(),
  packages: z.number().int(),
  unitPrice: zMoneyOut.nullable(),
  lineTotal: zMoneyOut.nullable(),
  reasons: z.array(z.enum(REASONS)),
  usableQuantity: z.number(),
  usablePackages: z.number(),
  incomingPackages: z.number().int(),
  dailyUse: z.number(),
  daysLeft: z.number().nullable(),
  wasteQuantity: z.number(),
  leadTimeDays: z.number().int(),
  minPackages: z.number().int(),
  reorderPointPackages: z.number().int(),
  targetPackages: z.number().int(),
  useFirstLot: z.object({ id: zId(), code: z.string(), expiresOn: z.string() }).nullable(),
});

const zSummary = z.object({
  id: zId(),
  status: z.enum(['open', 'ordered', 'dismissed']),
  generatedAt: zIso(),
  generatedBy: z.object({ id: zId(), name: z.string() }).nullable(),
  lineCount: z.number().int(),
  packages: z.number().int(),
  totals: z.array(zMoneyOut),
  aiStatus: z.enum(['none', 'done']),
  orderIds: z.array(zId()),
  href: z.string(),
});

const zSuggestion = zSummary.extend({
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  lines: z.array(zLine),
  ai: z.object({
    available: z.boolean(),
    /** What one explanation is expected to cost (shown before asking; null when no price is configured). */
    estimate: zMoneyOut.nullable(),
    explanation: z.string().nullable(),
    proposals: z.array(
      z.object({ productId: zId(), productName: z.string(), packages: z.number().int(), reason: z.string() }),
    ),
    model: z.string().nullable(),
    requestedBy: z.object({ id: zId(), name: z.string() }).nullable(),
    requestedAt: zIso().nullable(),
    cost: zMoneyOut.nullable(),
  }),
  decidedAt: zIso().nullable(),
  decidedBy: z.object({ id: zId(), name: z.string() }).nullable(),
  dismissReason: z.string().nullable(),
});

function lineOut(l: PurchaseSuggestionLine): z.infer<typeof zLine> {
  const unitPrice = money(l.unitPriceCents, l.currency);
  const total = unitPrice
    ? { amountCents: unitPrice.amountCents * l.packages, currency: unitPrice.currency }
    : null;
  if (total && !Number.isSafeInteger(total.amountCents)) throw new RangeError('amount out of range');
  return {
    productId: l.productId,
    productName: l.productName,
    productKind: l.productKind,
    stockUnit: l.stockUnit,
    supplierId: l.supplierId,
    supplierName: l.supplierName,
    packages: l.packages,
    unitPrice,
    lineTotal: total,
    reasons: l.reasons.filter((r): r is (typeof REASONS)[number] =>
      (REASONS as readonly string[]).includes(r),
    ),
    usableQuantity: l.usableQuantity,
    usablePackages: l.usablePackages,
    incomingPackages: l.incomingPackages,
    dailyUse: l.dailyUse,
    daysLeft: l.daysLeft,
    wasteQuantity: l.wasteQuantity,
    leadTimeDays: l.leadTimeDays,
    minPackages: l.minPackages,
    reorderPointPackages: l.reorderPointPackages,
    targetPackages: l.targetPackages,
    useFirstLot: l.useFirstLot,
  };
}

const person = (id: string | null, names: Map<string, string>) =>
  id ? { id, name: names.get(id) ?? '' } : null;

function summaryOut(s: SuggestionRow, names: Map<string, string>): z.infer<typeof zSummary> {
  return {
    id: s.id,
    status: s.status,
    generatedAt: iso(s.generatedAt),
    generatedBy: person(s.generatedBy, names),
    lineCount: s.lines.length,
    packages: s.lines.reduce((n, l) => n + l.packages, 0),
    totals: s.totals,
    aiStatus: s.aiStatus,
    orderIds: s.orderIds,
    href: HREF.suggestion(s.id),
  };
}

/** Engine output → stored line. */
export function suggestionLine(s: ProductState): PurchaseSuggestionLine {
  return {
    productId: s.product.id,
    productName: s.product.name,
    productKind: s.product.kind,
    stockUnit: s.product.stockUnit,
    supplierId: s.supplier?.supplierId ?? null,
    supplierName: s.supplier?.name ?? null,
    packages: s.suggestion.packages,
    unitPriceCents: s.supplier?.unitPriceCents ?? null,
    currency:
      s.supplier?.unitPriceCents !== null && s.supplier?.unitPriceCents !== undefined
        ? s.supplier.currency
        : null,
    reasons: s.suggestion.reasons,
    usableQuantity: s.suggestion.usableQuantity,
    usablePackages: s.suggestion.usablePackages,
    incomingPackages: s.incomingPackages,
    dailyUse: s.dailyUse,
    daysLeft: s.suggestion.daysLeft,
    wasteQuantity: s.suggestion.waste,
    leadTimeDays: s.leadTimeDays,
    minPackages: s.minPackages,
    reorderPointPackages: s.reorderPointPackages,
    targetPackages: s.targetPackages ?? 0,
    useFirstLot: s.suggestion.useFirst
      ? {
          id: s.suggestion.useFirst.id,
          code: s.suggestion.useFirst.code,
          expiresOn: s.suggestion.useFirst.expiresOn,
        }
      : null,
  };
}

// ── AI cost ───────────────────────────────────────────────────────────────────────────
const AI_MAX_OUTPUT = 2_000;

async function meterPrice(
  tx: Tx,
  orgId: string,
  meter: string,
): Promise<{ unitPriceCents: number; perQuantity: number; currency: string } | null> {
  const r = await tx.execute<{ unit_price_cents: number; per_quantity: number; currency: string }>(sql`
    select unit_price_cents, per_quantity, currency from usage_prices
    where meter_key = ${meter} and deleted_at is null and effective_from <= now() and (effective_until is null or effective_until > now())
      and (country_code is null or country_code = (select country_code from organizations where id = ${orgId}::uuid))
    order by (country_code is not null) desc, effective_from desc limit 1`);
  const p = r.rows[0];
  return p
    ? {
        unitPriceCents: Number(p.unit_price_cents),
        perQuantity: Number(p.per_quantity),
        currency: p.currency,
      }
    : null;
}

/** The expected cost of one explanation: the prompt's tokens (about 3 characters each) and the maximum answer. */
async function aiEstimate(
  tx: Tx,
  orgId: string,
  promptChars: number,
): Promise<{ amountCents: number; currency: string } | null> {
  const input = await meterPrice(tx, orgId, AI_METERS.input);
  const output = await meterPrice(tx, orgId, AI_METERS.output);
  if (!input && !output) return null;
  const inTokens = Math.ceil((SYSTEM.length + promptChars) / 3);
  const amount =
    (input ? usageAmount(inTokens, input.unitPriceCents, input.perQuantity) : 0) +
    (output ? usageAmount(AI_MAX_OUTPUT, output.unitPriceCents, output.perQuantity) : 0);
  return { amountCents: amount, currency: (output ?? input)!.currency };
}

const SYSTEM = [
  'You help an aesthetic clinic review a purchase suggestion computed by a deterministic stock engine.',
  'You never decide or order anything: a person reviews your explanation and decides.',
  'Explain, briefly and concretely, why each line is suggested (minimums, reorder point, consumption forecast, lead time, expiring stock, the hyaluronidase safety rule).',
  'Hyaluronidase is a safety item: in a unit that uses hyaluronic-acid fillers it must never fall below its minimum. Never propose reducing it below the minimum.',
  'Only propose an adjustment when the figures justify it (for example stock that would expire unused, or consumption trends); each proposal needs a short reason.',
  'Use only the products listed. Answer in the requested language. Return the result with the tool.',
].join('\n');

const TOOL = 'purchase_review';
const zModelReview = z.object({
  explanation: z.string().min(1).max(6000),
  proposals: z
    .array(
      z.object({
        productId: z.string(),
        packages: z.number().int().min(0).max(100_000),
        reason: z.string().min(1).max(400),
      }),
    )
    .max(60)
    .default([]),
});

function toolSchema(): Anthropic.Tool {
  return {
    name: TOOL,
    description:
      'Return the explanation of the purchase suggestion and the proposed adjustments (packages per product).',
    input_schema: z.toJSONSchema(zModelReview, { io: 'input' }) as Anthropic.Tool.InputSchema,
  };
}

const LANG = { 'pt-BR': 'Brazilian Portuguese', en: 'English', es: 'Spanish' } as const;

/** The model's input: figures of the lines only (no people, no patients). */
function promptOf(s: SuggestionRow, locale: keyof typeof LANG): string {
  const rows = s.lines.map((l) =>
    [
      `productId=${l.productId}`,
      `name=${l.productName}`,
      `kind=${l.productKind}`,
      `unit=${l.stockUnit}`,
      `suggestedPackages=${l.packages}`,
      `usablePackages=${l.usablePackages}`,
      `onOrderPackages=${l.incomingPackages}`,
      `dailyUse=${l.dailyUse}`,
      `daysLeft=${l.daysLeft ?? 'n/a'}`,
      `expiringUnusedQuantity=${l.wasteQuantity}`,
      `leadTimeDays=${l.leadTimeDays}`,
      `minPackages=${l.minPackages}`,
      `reorderPointPackages=${l.reorderPointPackages}`,
      `targetPackages=${l.targetPackages || 'n/a'}`,
      `reasons=${l.reasons.join('|')}`,
      `supplier=${l.supplierName ?? 'none'}`,
    ].join('; '),
  );
  return [
    `Language: ${LANG[locale]}.`,
    `Date: ${String(s.params.today ?? '')}. Safety days: ${String(s.params.safetyDays ?? '')}. Review days: ${String(s.params.reviewDays ?? '')}.`,
    'Lines:',
    ...rows,
  ].join('\n');
}

async function suggestionOut(ctx: ActionContext, s: SuggestionRow): Promise<z.infer<typeof zSuggestion>> {
  const names = await displayNames(ctx.tx, [s.generatedBy, s.aiRequestedBy, s.decidedBy]);
  const byId = new Map(s.lines.map((l) => [l.productId, l.productName]));
  return {
    ...summaryOut(s, names),
    params: s.params,
    lines: s.lines.map(lineOut),
    ai: {
      available: ctx.services.ai.configured,
      estimate:
        s.status === 'open' && s.lines.length
          ? await aiEstimate(ctx.tx, s.organizationId, promptOf(s, 'pt-BR').length)
          : null,
      explanation: s.aiExplanation,
      proposals: (s.aiProposals ?? []).map((p) => ({ ...p, productName: byId.get(p.productId) ?? '' })),
      model: s.aiModel,
      requestedBy: person(s.aiRequestedBy, names),
      requestedAt: isoN(s.aiRequestedAt),
      cost: money(s.aiAmountCents, s.aiCurrency),
    },
    decidedAt: isoN(s.decidedAt),
    decidedBy: person(s.decidedBy, names),
    dismissReason: s.dismissReason,
  };
}

async function loadSuggestion(ctx: ActionContext, id: string, lock = false): Promise<SuggestionRow> {
  const q = ctx.tx
    .select()
    .from(purchaseSuggestions)
    .where(
      and(
        eq(purchaseSuggestions.id, id),
        eq(purchaseSuggestions.clinicId, clinicOf(ctx)),
        isNull(purchaseSuggestions.deletedAt),
      ),
    );
  const [s] = lock ? await q.for('update') : await q;
  if (!s) throw new AppError('not_found', { details: { resource: 'purchase_suggestion' } });
  return s;
}

// ── Actions ────────────────────────────────────────────────────────────────────────────
export const generateSuggestion = defineAction({
  ...unit,
  id: 'purchasing.suggestions.generate',
  method: 'POST',
  path: '/purchasing/suggestions',
  summary: S('Calcular sugestão de compra', 'Compute a purchase suggestion', 'Calcular sugerencia de compra'),
  permission: P.SUGGESTION_GENERATE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ productIds: z.array(zId()).min(1).max(500).optional() }),
  output: zSuggestion,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const stock = await loadClinicStock(ctx.tx, orgOf(ctx), clinicOf(ctx), ctx.services.now(), {
      productIds: input.productIds,
    });
    const lines = stock.products.filter((s) => s.suggestion.packages > 0).map(suggestionLine);
    // Safety first, then the most urgent (fewest days left), then by name.
    lines.sort(
      (a, b) =>
        Number(b.reasons.includes('hyaluronidase_safety')) -
          Number(a.reasons.includes('hyaluronidase_safety')) ||
        (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) ||
        a.productName.localeCompare(b.productName),
    );
    const params = {
      today: stock.today,
      forecastWindowDays: stock.settings.forecastWindowDays,
      safetyDays: stock.settings.safetyDays,
      reviewDays: stock.settings.reviewDays,
      defaultLeadTimeDays: stock.settings.defaultLeadTimeDays,
      products: stock.products.length,
      narrowed: !!input.productIds,
    };
    const [row] = await ctx.tx
      .insert(purchaseSuggestions)
      .values({
        id: newId(),
        organizationId: stock.orgId,
        clinicId: stock.clinicId,
        status: 'open',
        generatedAt: ctx.services.now(),
        generatedBy: actor.userId,
        params,
        lines,
        totals: totalsByCurrency(lines),
        createdBy: actor.userId,
      })
      .returning();
    await ctx.audit({
      action: 'purchasing.suggestions.generate',
      targetType: 'purchase_suggestion',
      targetId: row!.id,
      after: {
        lines: lines.map((l) => ({ productId: l.productId, packages: l.packages, reasons: l.reasons })),
        totals: row!.totals,
      },
    });
    return suggestionOut(ctx, row!);
  },
});

export const listSuggestions = defineAction({
  ...unit,
  id: 'purchasing.suggestions.list',
  method: 'GET',
  path: '/purchasing/suggestions',
  summary: S(
    'Sugestões de compra da unidade',
    'Purchase suggestions of the unit',
    'Sugerencias de compra de la unidad',
  ),
  permission: P.SUGGESTION_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, status: z.enum(['open', 'ordered', 'dismissed']).optional() }),
  output: z.object({ items: z.array(zSummary), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(purchaseSuggestions)
      .where(
        and(
          eq(purchaseSuggestions.clinicId, clinicOf(ctx)),
          isNull(purchaseSuggestions.deletedAt),
          input.status ? eq(purchaseSuggestions.status, input.status) : undefined,
          cursor
            ? sql`(${purchaseSuggestions.generatedAt}, ${purchaseSuggestions.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(purchaseSuggestions.generatedAt), desc(purchaseSuggestions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const names = await displayNames(
      ctx.tx,
      page.map((s) => s.generatedBy),
    );
    const last = page[page.length - 1];
    return {
      items: page.map((s) => summaryOut(s, names)),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.generatedAt), last.id]) : null,
    };
  },
});

export const getSuggestion = defineAction({
  ...unit,
  id: 'purchasing.suggestions.get',
  method: 'GET',
  path: '/purchasing/suggestions/{suggestionId}',
  summary: S(
    'Sugestão de compra, itens e explicação',
    'Purchase suggestion, lines and explanation',
    'Sugerencia de compra, ítems y explicación',
  ),
  permission: P.SUGGESTION_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ suggestionId: zId() }),
  output: zSuggestion,
  handler: async (ctx, input) => suggestionOut(ctx, await loadSuggestion(ctx, input.suggestionId)),
});

export const explainSuggestion = defineAction({
  ...unit,
  id: 'purchasing.suggestions.explain',
  method: 'POST',
  path: '/purchasing/suggestions/{suggestionId}/explain',
  summary: S(
    'Pedir à IA a explicação e ajustes da sugestão (custo medido)',
    'Ask the AI to explain and refine the suggestion (metered cost)',
    'Pedir a la IA la explicación y ajustes de la sugerencia (costo medido)',
  ),
  permission: P.SUGGESTION_AI,
  // The AI call itself: never exposed to the AI as a tool; started only by a person.
  audit: 'mutation',
  ai: 'never',
  spend: { meter: AI_METERS.input },
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'user' },
  input: z.object({
    suggestionId: zId(),
    /** The person saw the estimated cost and asked for it (law 15). */
    acceptCost: z.literal(true),
  }),
  output: zSuggestion,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = orgOf(ctx);
    if (!ctx.services.ai.configured)
      throw new AppError('ai_unavailable', { details: { reason: 'not_configured' } });
    const s = await loadSuggestion(ctx, input.suggestionId, true);
    if (s.status !== 'open') throw new AppError('invalid_state', { details: { status: s.status } });
    if (s.lines.length === 0)
      throw new AppError('invalid_state', { details: { reason: 'nothing_to_explain' } });
    const prompt = promptOf(s, ctx.locale);
    const estimate = await aiEstimate(ctx.tx, orgId, prompt.length);
    await ctx.services.spend.assertAllowed({
      orgId,
      meter: AI_METERS.output,
      estimatedAmountCents: estimate?.amountCents ?? 0,
    });

    const callKey = newId();
    const response = await ctx.services.ai.create({
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: [toolSchema()],
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: AI_MAX_OUTPUT,
      effort: 'low',
    });
    // Metered in its own transaction: the cost was incurred even if this request fails afterwards.
    const entries: [string, number][] = [
      [AI_METERS.input, response.usage.inputTokens],
      [AI_METERS.output, response.usage.outputTokens],
      [AI_METERS.cacheRead, response.usage.cacheReadTokens],
      [AI_METERS.cacheWrite, response.usage.cacheWriteTokens],
    ];
    const cost = await withContext(ctx.services.db, { scope: 'system' }, async (tx) => {
      let amount = 0;
      let currency: string | null = null;
      for (const [meter, quantity] of entries) {
        if (quantity <= 0) continue;
        const entry = await ctx.services.spend.record(tx, {
          orgId,
          clinicId: clinicOf(ctx),
          meter,
          quantity,
          idempotencyKey: `purchasing-suggestion:${callKey}:${meter}`,
          sourceType: 'action',
          sourceId: s.id,
          actorUserId: actor.userId,
          note: 'purchasing.suggestions.explain',
        });
        amount += entry.amountCents;
        currency ??= (await meterPrice(tx, orgId, meter))?.currency ?? null;
      }
      return { amount, currency: currency ?? estimate?.currency ?? null };
    });
    if (response.stopReason === 'refusal') throw new AppError('ai_refused');
    const use = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === TOOL,
    );
    if (!use) throw new AppError('ai_unavailable', { details: { reason: 'no_structured_output' } });
    const parsed = zModelReview.safeParse(use.input);
    if (!parsed.success)
      throw new AppError('ai_unavailable', { details: { reason: 'invalid_structured_output' } });
    // Only products of this suggestion; one proposal per product; never below a hyaluronidase safety line.
    const known = new Map(s.lines.map((l) => [l.productId, l]));
    const proposals: PurchaseSuggestionAiProposal[] = [];
    for (const p of parsed.data.proposals) {
      const line = known.get(p.productId);
      if (!line || proposals.some((x) => x.productId === p.productId)) continue;
      if (line.reasons.includes('hyaluronidase_safety') && p.packages < line.packages) continue;
      if (p.packages === line.packages) continue;
      proposals.push({ productId: p.productId, packages: p.packages, reason: p.reason.trim() });
    }
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(purchaseSuggestions)
      .set({
        aiStatus: 'done',
        aiExplanation: parsed.data.explanation.trim(),
        aiProposals: proposals,
        aiModel: response.model,
        aiRequestedBy: actor.userId,
        aiRequestedAt: now,
        aiAmountCents: cost.currency ? cost.amount : null,
        aiCurrency: cost.currency,
        updatedAt: now,
        updatedBy: actor.userId,
      })
      .where(eq(purchaseSuggestions.id, s.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.suggestions.explain',
      targetType: 'purchase_suggestion',
      targetId: s.id,
      before: { aiStatus: s.aiStatus },
      after: { aiStatus: 'done', proposals: proposals.length },
      metadata: {
        model: response.model,
        usage: response.usage,
        amountCents: cost.amount,
        currency: cost.currency,
      },
    });
    return suggestionOut(ctx, row!);
  },
});

export const confirmSuggestion = defineAction({
  ...unit,
  id: 'purchasing.suggestions.confirm',
  method: 'POST',
  path: '/purchasing/suggestions/{suggestionId}/confirm',
  summary: S(
    'Confirmar a sugestão: criar pedidos (rascunho) por fornecedor',
    'Confirm the suggestion: create draft orders per supplier',
    'Confirmar la sugerencia: crear pedidos (borrador) por proveedor',
  ),
  permission: P.ORDER_WRITE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    suggestionId: zId(),
    lines: z
      .array(
        z.object({
          productId: zId(),
          packages: z.number().int().min(1).max(100_000),
          supplierId: zId().nullish(),
        }),
      )
      .min(1)
      .max(500),
    notes: z.string().trim().max(2000).nullish(),
  }),
  output: z.object({
    suggestion: zSuggestion,
    orders: z.array(z.object({ id: zId(), number: z.number().int(), supplierId: zId(), href: z.string() })),
  }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    requireOn(ctx, P.SUGGESTION_READ, clinicOf(ctx), null);
    const s = await loadSuggestion(ctx, input.suggestionId, true);
    if (s.status !== 'open') throw new AppError('invalid_state', { details: { status: s.status } });
    const known = new Map(s.lines.map((l) => [l.productId, l]));
    const fields: Record<string, string> = {};
    const groups = new Map<string, { productId: string; packages: number }[]>();
    input.lines.forEach((l, i) => {
      const line = known.get(l.productId);
      if (!line) fields[`lines.${i}.productId`] = 'not_in_suggestion';
      else if (input.lines.findIndex((x) => x.productId === l.productId) !== i)
        fields[`lines.${i}.productId`] = 'duplicate';
      const supplierId = l.supplierId ?? line?.supplierId ?? null;
      if (!supplierId) fields[`lines.${i}.supplierId`] = 'required';
      else if (line)
        groups.set(supplierId, [
          ...(groups.get(supplierId) ?? []),
          { productId: l.productId, packages: l.packages },
        ]);
    });
    if (Object.keys(fields).length) throw new AppError('validation_failed', { details: { fields } });
    const orders = [];
    for (const [supplierId, lines] of groups) {
      const order = await createDraftOrder(ctx, {
        supplierId,
        notes: input.notes ?? null,
        lines: lines.map((l) => ({ productId: l.productId, packages: l.packages })),
        source: 'suggestion',
        suggestionId: s.id,
      });
      orders.push({ id: order.id, number: order.number, supplierId, href: HREF.order(order.id) });
    }
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(purchaseSuggestions)
      .set({
        status: 'ordered',
        decidedAt: now,
        decidedBy: actor.userId,
        orderIds: orders.map((o) => o.id),
        updatedAt: now,
        updatedBy: actor.userId,
      })
      .where(eq(purchaseSuggestions.id, s.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.suggestions.confirm',
      targetType: 'purchase_suggestion',
      targetId: s.id,
      before: {
        status: 'open',
        lines: s.lines.map((l) => ({ productId: l.productId, packages: l.packages })),
      },
      after: { status: 'ordered', lines: input.lines, orderIds: orders.map((o) => o.id) },
    });
    return { suggestion: await suggestionOut(ctx, row!), orders };
  },
});

export const dismissSuggestion = defineAction({
  ...unit,
  id: 'purchasing.suggestions.dismiss',
  method: 'POST',
  path: '/purchasing/suggestions/{suggestionId}/dismiss',
  summary: S(
    'Descartar sugestão de compra',
    'Dismiss a purchase suggestion',
    'Descartar sugerencia de compra',
  ),
  permission: P.SUGGESTION_GENERATE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ suggestionId: zId(), reason: zReason() }),
  output: zSuggestion,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await loadSuggestion(ctx, input.suggestionId, true);
    if (s.status !== 'open') throw new AppError('invalid_state', { details: { status: s.status } });
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(purchaseSuggestions)
      .set({
        status: 'dismissed',
        decidedAt: now,
        decidedBy: actor.userId,
        dismissReason: input.reason,
        updatedAt: now,
        updatedBy: actor.userId,
      })
      .where(eq(purchaseSuggestions.id, s.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.suggestions.dismiss',
      targetType: 'purchase_suggestion',
      targetId: s.id,
      reason: input.reason,
      before: { status: 'open' },
      after: { status: 'dismissed' },
    });
    return suggestionOut(ctx, row!);
  },
});

export const suggestionActions = [
  generateSuggestion,
  listSuggestions,
  getSuggestion,
  explainSuggestion,
  confirmSuggestion,
  dismissSuggestion,
];
