import type Anthropic from '@anthropic-ai/sdk';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, procedures, products, stockLots, treatmentSessions, withContext } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AI_METERS } from '../../ai/engine';
import { maskText, Pseudonymiser } from '../../ai/minimise';
import { AppError } from '../../errors';
import { requireActor, S, zId, zLocale } from '../shared';
import { fold } from '../clinical/crypto';
import { patientDisplayName } from '../clinical/patients';
import { loadPatient, orgOf, ownScope } from '../clinical/shared';
import { clinicTimeZone, expiryInstant, findLotByCode, localDate } from '../clinical/stock';
import { saveDraftOnDictation } from './dictations';
import { zStructuredDraft, type StructuredDraft } from './draft';
import { REGION_IDS, REGIONS } from './regions';

/**
 * `POST /records/drafts/structure` — exactly what the iPhone app's Voice Clinic calls
 * (`API.Records.Structure`): a transcript becomes a structured ClinicalRecordDraft through the AI
 * engine. It is only a proposal for a human: nothing is saved as a record here. The professional reviews
 * it and confirms it through an AI proposal (`records.create`), which then runs as them.
 *
 * Health data is minimised before the model sees it: identifiers are masked and the patient's name is
 * replaced by a pseudonym that is put back only in what the professional reads. The model call is
 * guarded by the spend limits before and metered after (law 15). Every lot the model mentions is checked
 * against the clinic's real stock; every problem becomes a warning the professional must review.
 */
const TRACKED = new Set(['toxin', 'filler', 'biostimulator', 'skinbooster', 'hyaluronidase']);
/** Product kinds the iPhone app understands (others travel as "other" with their product name). */
const APP_KINDS = ['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other'] as const;
type AppKind = (typeof APP_KINDS)[number];
const appKind = (k: string): AppKind => ((APP_KINDS as readonly string[]).includes(k) ? (k as AppKind) : 'other');

const TOOL = 'record_draft';

/** What the model returns (the server adds ids, lots, warnings and the subject). */
const zModelDraft = z.object({
  applications: z
    .array(
      z.object({
        productKind: z.enum(APP_KINDS),
        productName: z.string().max(160).nullable().optional(),
        region: z.object({ id: z.string().max(40), side: z.enum(['left', 'right', 'bilateral', 'midline']) }),
        quantity: z.object({ value: z.number().positive().max(100_000).nullable(), unit: z.enum(['U', 'ml', 'vial']) }),
        lotCode: z.string().max(80).nullable().optional(),
        depth: z.string().max(80).nullable().optional(),
        technique: z.string().max(120).nullable().optional(),
      }),
    )
    .max(60),
  intercurrences: z.array(z.string().max(500)).max(20).nullable(),
  returnInDays: z.number().int().min(0).max(730).nullable().optional(),
  returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  notes: z.string().max(10_000).nullable().optional(),
  unparsedFragments: z.array(z.string().max(500)).max(50).default([]),
});
type ModelDraft = z.infer<typeof zModelDraft>;

const SYSTEM = [
  'You structure a facial-aesthetics professional’s dictation into a clinical record DRAFT. You never decide anything: a human reviews and confirms every field.',
  'Call the record_draft tool exactly once. Use only what was said: never invent products, quantities, lots, regions or dates. When something is missing, leave it null.',
  'One application per product × region × side. Toxin quantities are units ("U"); fillers, biostimulators and skinboosters are millilitres ("ml"); whole vials or syringes are "vial".',
  'Lot codes: copy them as dictated (letters and digits), without guessing.',
  '"Sem intercorrências" / "no complications" means intercurrences = []. If complications were not mentioned at all, intercurrences = null.',
  'Return: "retorno em 14 dias" → returnInDays = 14; an explicit calendar date → returnDate (YYYY-MM-DD).',
  'Anything clinically relevant that does not fit the fields goes to notes; fragments you could not understand go to unparsedFragments.',
  `Region ids (use exactly these; "E"/"esquerdo" = left, "D"/"direito" = right): ${REGIONS.map((r) => `${r.id} (${r.label['pt-BR']}${r.lateralised ? ', lateral' : ''})`).join('; ')}.`,
  'Patient names may appear as pseudonyms like "Paciente·7F3A": keep them exactly as given.',
].join('\n');

const zInput = z.object({
  sessionId: zId().nullish(),
  transcript: z.string().trim().min(1).max(20_000),
  locale: zLocale().optional(),
  /** Web: the dictation this transcript came from (the draft is kept on it). */
  dictationId: zId().nullish(),
  patientId: zId().nullish(),
});

function toolSchema(): Anthropic.Tool {
  return {
    name: TOOL,
    description: 'Return the structured clinical record draft of the dictation.',
    input_schema: z.toJSONSchema(zModelDraft, { io: 'input' }) as Anthropic.Tool.InputSchema,
  };
}

/** Replaces the patient's name (full and first) with a stable pseudonym, then masks identifiers. */
function minimiseTranscript(text: string, names: string[], p: Pseudonymiser): string {
  let out = text;
  for (const name of names.filter((n) => n.trim().length >= 3).sort((a, b) => b.length - a.length)) {
    const token = p.token(names[0]!);
    const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'giu');
    out = out.replace(re, token);
  }
  return maskText(out);
}

async function meterModelCall(ctx: ActionContext, key: string, usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) {
  const entries: [string, number][] = [
    [AI_METERS.input, usage.inputTokens],
    [AI_METERS.output, usage.outputTokens],
    [AI_METERS.cacheRead, usage.cacheReadTokens],
    [AI_METERS.cacheWrite, usage.cacheWriteTokens],
  ];
  // In its own transaction: the cost was incurred even if this request fails afterwards.
  await withContext(ctx.services.db, { scope: 'system' }, async (tx) => {
    for (const [meter, quantity] of entries) {
      if (quantity <= 0) continue;
      await ctx.services.spend.record(tx, { orgId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId, meter, quantity, idempotencyKey: `voice-structure:${key}:${meter}`, sourceType: 'action', sourceId: key, actorUserId: ctx.actor?.userId ?? null, note: 'records.drafts.structure' });
    }
  });
}

export const structureDraft = defineAction({
  id: 'records.drafts.structure',
  method: 'POST',
  path: '/records/drafts/structure',
  summary: S('Estruturar o ditado em um rascunho de prontuário (IA)', 'Structure the dictation into a draft record (AI)', 'Estructurar el dictado en un borrador de historia clínica (IA)'),
  tags: ['voice', 'records'],
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  // The AI call itself: never exposed to the AI as a tool.
  audit: 'mutation',
  ai: 'never',
  spend: { meter: AI_METERS.input },
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'user' },
  input: zInput,
  output: zStructuredDraft,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const clinicId = ctx.tenant.clinicId!;
    if (!ctx.services.ai.configured) throw new AppError('ai_unavailable', { details: { reason: 'not_configured' } });
    await ctx.services.spend.assertAllowed({ orgId: orgOf(ctx), meter: AI_METERS.output });

    // Subject: the session (and its patient), or a patient.
    let session: typeof treatmentSessions.$inferSelect | null = null;
    if (input.sessionId) {
      const [s] = await ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, input.sessionId), eq(treatmentSessions.organizationId, orgOf(ctx)), isNull(treatmentSessions.deletedAt)));
      if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
      session = s;
    }
    const patientId = session?.patientId ?? input.patientId ?? null;
    const names: string[] = [];
    if (patientId) {
      const p = await loadPatient(ctx, patientId);
      const display = await patientDisplayName(ctx, p);
      names.push(display, ...display.split(/\s+/).slice(0, 1));
    }
    const pseudonyms = new Pseudonymiser(ctx.services.config.secretKey, `voice:${actor.userId}:${patientId ?? 'none'}`);
    const minimised = minimiseTranscript(input.transcript, names, pseudonyms);

    // Context the model needs (no personal data): the procedure and the lots in stock.
    const tz = await clinicTimeZone(ctx.tx, clinicId);
    const today = localDate(ctx.services.now(), tz);
    const lots = await ctx.tx
      .select({ code: stockLots.code, kind: products.kind, name: products.name, unit: products.stockUnit, expiresOn: stockLots.expiresOn })
      .from(stockLots)
      .innerJoin(products, eq(products.id, stockLots.productId))
      .where(and(eq(stockLots.clinicId, clinicId), eq(stockLots.status, 'active'), isNull(stockLots.deletedAt), sql`${stockLots.expiresOn} >= ${today}::date`))
      .orderBy(asc(stockLots.expiresOn))
      .limit(200);
    const [procedure] = session?.procedureId ? await ctx.tx.select({ name: procedures.name }).from(procedures).where(eq(procedures.id, session.procedureId)) : [];
    const context = [
      `Locale: ${input.locale ?? ctx.locale}. Today in the clinic: ${today}.`,
      procedure ? `Planned procedure: ${procedure.name}.` : null,
      session?.procedureSummary ? `Session summary: ${maskText(session.procedureSummary)}.` : null,
      lots.length ? `Lots in stock (code · product · kind · unit): ${lots.map((l) => `${l.code} · ${l.name} · ${l.kind} · ${l.unit}`).join('; ')}` : 'No lots in stock.',
    ]
      .filter(Boolean)
      .join('\n');

    const callKey = newId();
    const response = await ctx.services.ai.create({
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: [toolSchema()],
      messages: [{ role: 'user', content: [{ type: 'text', text: `<context>\n${context}\n</context>` }, { type: 'text', text: `<dictation>\n${minimised}\n</dictation>` }] }],
      maxTokens: 4_000,
      effort: 'low',
    });
    await meterModelCall(ctx, callKey, response.usage);
    if (response.stopReason === 'refusal') throw new AppError('ai_refused');
    const use = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === TOOL);
    if (!use) throw new AppError('ai_unavailable', { details: { reason: 'no_structured_output' } });
    const parsed = zModelDraft.safeParse(use.input);
    if (!parsed.success) throw new AppError('ai_unavailable', { details: { reason: 'invalid_structured_output' } });

    const draft = await finishDraft(ctx, clinicId, parsed.data, pseudonyms, { transcript: input.transcript, patientId, sessionId: session?.id ?? null, tz });
    if (input.dictationId) await saveDraftOnDictation(ctx, input.dictationId, draft);
    // The transcript is clinical content: the audit keeps sizes and counts only.
    await ctx.audit({
      action: 'records.drafts.structure',
      targetType: input.dictationId ? 'voice_dictation' : 'session',
      targetId: input.dictationId ?? session?.id ?? null,
      metadata: { transcriptLength: input.transcript.length, applications: draft.applications.length, warnings: draft.warnings.map((w) => w.code), model: response.model, usage: response.usage },
    });
    return draft;
  },
});

/** Ids, real lots, warnings and re-identified text: the draft the professional reviews. */
export async function finishDraft(
  ctx: ActionContext,
  clinicId: string,
  m: ModelDraft,
  pseudonyms: Pseudonymiser,
  subject: { transcript: string; patientId: string | null; sessionId: string | null; tz: string },
): Promise<StructuredDraft> {
  const now = ctx.services.now();
  const warnings: StructuredDraft['warnings'] = [];
  const applications: StructuredDraft['applications'] = [];
  for (const a of m.applications) {
    const id = newId();
    let lot: StructuredDraft['applications'][number]['lot'] = null;
    let productKind: AppKind = a.productKind;
    let productName = a.productName ?? null;
    if (a.lotCode?.trim()) {
      const matches = await findLotByCode(ctx, clinicId, a.lotCode);
      const match = matches.find((x) => appKind(x.product.kind) === a.productKind) ?? matches[0];
      if (!match) {
        lot = { code: a.lotCode.trim() };
        warnings.push({ code: 'lot_not_in_stock', applicationId: id, detail: a.lotCode.trim() });
      } else {
        productKind = appKind(match.product.kind);
        productName = match.product.name;
        lot = { code: match.lot.code, productId: match.product.id, productName: match.product.name, productKind };
        if (expiryInstant(match.lot.expiresOn, subject.tz) <= now) warnings.push({ code: 'lot_expired', applicationId: id, detail: match.lot.code });
        else if (match.lot.status !== 'active') warnings.push({ code: 'lot_not_in_stock', applicationId: id, detail: match.lot.code });
      }
    } else if (TRACKED.has(a.productKind)) {
      warnings.push({ code: 'lot_missing', applicationId: id, detail: null });
    }
    if (a.quantity.value === null) warnings.push({ code: 'quantity_missing', applicationId: id, detail: null });
    const regionKnown = REGION_IDS.has(a.region.id);
    if (!regionKnown) warnings.push({ code: 'region_unknown', applicationId: id, detail: a.region.id });
    if (a.productKind === 'other' && !productName) warnings.push({ code: 'product_unknown', applicationId: id, detail: null });
    applications.push({
      id,
      productKind,
      productName: productName ? pseudonyms.reidentify(productName) : null,
      region: { id: regionKnown ? a.region.id : fold(a.region.id).replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '').replace(/^[^a-z]+/, '') || 'unknown', side: a.region.side },
      // A missing quantity is kept visible (and must be fixed before confirming).
      quantity: { value: a.quantity.value ?? 0, unit: a.quantity.unit },
      lot,
      depth: a.depth ?? null,
      technique: a.technique ?? null,
    });
  }
  const returnInDays = m.returnInDays ?? null;
  const returnDate = m.returnDate ? new Date(`${m.returnDate}T12:00:00Z`).toISOString() : null;
  if (returnInDays === null && returnDate === null) warnings.push({ code: 'return_date_missing', applicationId: null, detail: null });
  return {
    patientId: subject.patientId,
    sessionId: subject.sessionId,
    transcript: subject.transcript,
    applications,
    intercurrences: m.intercurrences ? m.intercurrences.map((i) => pseudonyms.reidentify(i)) : null,
    returnDate,
    returnInDays,
    notes: m.notes ? pseudonyms.reidentify(m.notes) : null,
    unparsedFragments: m.unparsedFragments.map((f) => pseudonyms.reidentify(f)),
    warnings,
  };
}
