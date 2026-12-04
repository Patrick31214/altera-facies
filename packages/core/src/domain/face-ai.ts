import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { faceAnalyses, faceReconstructions, newId, patientPhotos, storedObjects } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import type { ActionRegistry } from '../actions/registry';
import { maxSingleAiRunCost, runAi } from '../ai/engine';
import { AppError } from '../errors';
import { requireEntitlement } from '../entitlements/resolve';
import { L, localizedText, type LocalizedText } from '../i18n/index';
import { signFileUrl } from '../platform/signed-urls';
import type { Candidate } from '../face3d/analysis';
import type { FaceAiDocument, PhotoCheck } from '../face3d/analysis-run';
import { openJson, openText, sealText } from './clinical/crypto';
import { assertConfirmedPrice, meterUnitPrice, patientFor, requireFaceConsent, zConfirmedPrice, zUnitPrice } from './face3d-clinical';
import { S, iso, isoOrNull, requireActor, zId, zIso } from './shared';

/**
 * Build 3B · Face AI (screen 3) and Photo AI on the clinical records. The analysis itself is deterministic and
 * runs on the face engine in the worker (metered, explicit); the AI only explains it on request (metered through
 * the platform's AI engine) and never decides (law 8): a proposal becomes a Beauty Plan draft only when the
 * professional confirms it, through Build 2's `beauty_plans.create`. Simulations are always illustrative.
 */
const TAGS = ['face-ai'];
const unit = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS };
const ownTarget = (_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) => ({
  kind: 'own' as const,
  orgId: ctx.tenant.orgId as string,
  clinicId: ctx.tenant.clinicId,
  ownerUserId: ctx.actor?.userId ?? '',
});

let registryRef: ActionRegistry | null = null;
export function bindFaceAiRegistry(registry: ActionRegistry): void {
  registryRef = registry;
}


async function photosOfPatient(ctx: ActionContext, patientId: string, ids: string[]) {
  const rows = await ctx.tx
    .select({ id: patientPhotos.id, patientId: patientPhotos.patientId, objectId: patientPhotos.objectId, status: storedObjects.status })
    .from(patientPhotos)
    .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
    .where(and(inArray(patientPhotos.id, ids), isNull(patientPhotos.deletedAt)));
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r || r.patientId !== patientId) throw new AppError('not_found', { details: { resource: 'photo', photoId: id } });
    if (r.status !== 'available') throw new AppError(r.status === 'processing' ? 'file_not_ready' : 'file_rejected', { details: { photoId: id } });
  }
  return rows;
}

const METER_ANALYSIS = 'face_ai.analysis';
const analysisPrice = (ctx: ActionContext) => meterUnitPrice(ctx.tx, METER_ANALYSIS, ctx.tenant.orgId);

const zAnalysisState = z.enum(['queued', 'running', 'succeeded', 'failed']);
const zAnalysisRef = z.object({ id: zId(), kind: z.enum(['face_ai', 'photo_check']), state: zAnalysisState, errorCode: z.string().nullable(), createdAt: zIso(), finishedAt: zIso().nullable() });

// ── Run ──────────────────────────────────────────────────────────────────────────────────────────
export const createFaceAnalysis = defineAction({
  ...unit,
  id: 'face_ai.analysis.create',
  method: 'POST',
  path: '/patients/{patientId}/face-ai/analyses',
  summary: S('Analisar proporções, assimetrias e rugas dinâmicas (Face AI)', 'Analyse proportions, asymmetries and dynamic wrinkles (Face AI)', 'Analizar proporciones, asimetrías y arrugas dinámicas (Face AI)'),
  permission: 'face_ai.analysis.create',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'propose',
  spend: { meter: 'face_ai.analysis' },
  successStatus: 202,
  input: z.object({
    patientId: zId(),
    reconstructionId: zId().optional(),
    photos: z.object({ front: zId(), frown: zId().optional(), raise_brows: zId().optional(), smile: zId().optional(), squint: zId().optional() }),
    /** The unit price shown next to "Analisar" (`face_ai.analysis.price`). */
    confirmedPrice: zConfirmedPrice,
  }),
  output: zAnalysisRef,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const patient = await patientFor(ctx, input.patientId, 'face_ai.analysis.create');
    await requireEntitlement(ctx.tx, ctx.tenant.orgId as string, 'module.face_ai');
    // Landmarks of the face are biometric data (LGPD): the patient's consent for face capture comes first.
    const consentId = await requireFaceConsent(ctx, patient.id);
    const photoIds = Object.fromEntries(Object.entries(input.photos).filter((e): e is [string, string] => typeof e[1] === 'string'));
    await photosOfPatient(ctx, patient.id, Object.values(photoIds));
    if (input.reconstructionId) {
      const [r] = await ctx.tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, input.reconstructionId));
      if (!r || r.patientId !== patient.id || r.deletedAt) throw new AppError('not_found', { details: { resource: 'reconstruction' } });
      if (r.state !== 'succeeded') throw new AppError('reconstruction_state', { details: { state: r.state } });
    }
    assertConfirmedPrice(input.confirmedPrice, await analysisPrice(ctx));
    return enqueueAnalysis(ctx, { kind: 'face_ai', patientId: patient.id, consentId, photoIds, reconstructionId: input.reconstructionId ?? null, requestedBy: actor.userId });
  },
});

export const createPhotoCheck = defineAction({
  ...unit,
  id: 'face_ai.photo.check',
  method: 'POST',
  path: '/patients/{patientId}/photo-checks',
  summary: S('Verificar e alinhar fotos padronizadas (Photo AI)', 'Check and align standardized photos (Photo AI)', 'Verificar y alinear fotos estandarizadas (Photo AI)'),
  permission: 'face_ai.photo.check',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'propose',
  spend: { meter: 'face_ai.analysis' },
  successStatus: 202,
  input: z.object({
    patientId: zId(),
    photoIds: z.array(zId()).min(1).max(8),
    /** The unit price shown next to "Verificar" (`face_ai.photo.check_price`). */
    confirmedPrice: zConfirmedPrice,
  }),
  output: zAnalysisRef,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const patient = await patientFor(ctx, input.patientId, 'face_ai.photo.check');
    await requireEntitlement(ctx.tx, ctx.tenant.orgId as string, 'module.photo_ai');
    // The check finds the face's landmarks (biometric data, LGPD): consent for face capture first.
    const consentId = await requireFaceConsent(ctx, patient.id);
    const ids = [...new Set(input.photoIds)];
    await photosOfPatient(ctx, patient.id, ids);
    assertConfirmedPrice(input.confirmedPrice, await analysisPrice(ctx));
    return enqueueAnalysis(ctx, { kind: 'photo_check', patientId: patient.id, consentId, photoIds: Object.fromEntries(ids.map((id, i) => [`p${i}`, id])), reconstructionId: null, requestedBy: actor.userId });
  },
});

async function enqueueAnalysis(ctx: ActionContext, v: { kind: 'face_ai' | 'photo_check'; patientId: string; consentId: string; photoIds: Record<string, string>; reconstructionId: string | null; requestedBy: string }) {
  const face3d = ctx.services.face3d;
  if (!face3d?.engine) throw new AppError('face_engine_not_configured');
  const id = newId();
  const orgId = ctx.tenant.orgId as string;
  const [row] = await ctx.tx
    .insert(faceAnalyses)
    .values({ id, organizationId: orgId, clinicId: ctx.tenant.clinicId as string, patientId: v.patientId, consentId: v.consentId, kind: v.kind, reconstructionId: v.reconstructionId, photoIds: v.photoIds, requestedBy: v.requestedBy })
    .returning();
  ctx.afterCommit(() => face3d.jobs.analysisRun({ analysisId: id, organizationId: orgId }));
  await ctx.audit({ action: `face_ai.${v.kind === 'face_ai' ? 'analysis' : 'photo_check'}.create`, targetType: 'face_analysis', targetId: id, after: { patientId: v.patientId, photos: Object.keys(v.photoIds).length } });
  return refOut(row!);
}

const refOut = (r: typeof faceAnalyses.$inferSelect) => ({ id: r.id, kind: r.kind, state: r.state, errorCode: r.errorCode, createdAt: iso(r.createdAt), finishedAt: isoOrNull(r.finishedAt) });

// ── Read ─────────────────────────────────────────────────────────────────────────────────────────
const zFacePhoto = z.object({ photoId: zId(), url: z.string(), urlExpiresAt: zIso(), imageSize: z.tuple([z.number(), z.number()]), landmarks: z.array(z.tuple([z.number(), z.number()])), passed: z.boolean() });
const zTier = z.object({ tier: z.enum(['natural', 'balance', 'contour']), candidates: z.array(z.lazy(() => zCandidate)) });
const zCandidate = z.object({ regionId: z.string(), productKind: z.enum(['toxin', 'filler', 'biostimulator']), range: z.tuple([z.number(), z.number()]), unit: z.enum(['U', 'ml']), findingIds: z.array(z.string()), tier: z.enum(['natural', 'balance', 'contour']) });

export const getFaceAi = defineAction({
  ...unit,
  id: 'face_ai.analysis.latest',
  method: 'GET',
  path: '/patients/{patientId}/face-ai',
  summary: S('Face AI do paciente: análise e propostas', 'The patient’s Face AI: analysis and proposals', 'Face AI del paciente: análisis y propuestas'),
  permission: 'face_ai.analysis.read',
  scope: ownTarget,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId(), analysisId: zId().optional() }),
  output: z.object({
    analysis: zAnalysisRef.nullable(),
    active: zAnalysisRef.nullable(),
    report: z.record(z.string(), z.unknown()).nullable(),
    photo: zFacePhoto.nullable(),
    tiers: z.array(zTier),
    explanation: z.string().nullable(),
    basisLabel: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const patient = await patientFor(ctx, input.patientId, 'face_ai.analysis.read');
    const rows = await ctx.tx
      .select()
      .from(faceAnalyses)
      .where(and(eq(faceAnalyses.patientId, patient.id), eq(faceAnalyses.kind, 'face_ai'), isNull(faceAnalyses.deletedAt), input.analysisId ? eq(faceAnalyses.id, input.analysisId) : undefined))
      .orderBy(desc(faceAnalyses.createdAt))
      .limit(10);
    const done = rows.find((r) => r.state === 'succeeded') ?? null;
    const active = rows.find((r) => r.state === 'queued' || r.state === 'running') ?? null;
    const latest = done ?? rows[0] ?? null;
    if (!done) {
      return { analysis: latest ? refOut(latest) : null, active: active ? refOut(active) : null, report: null, photo: null, tiers: [], explanation: null, basisLabel: null };
    }
    const doc = (await openJson<FaceAiDocument>(ctx.services.crypto, 'face_analyses', 'report', done.id, done.reportCt))!;
    let photo: z.input<typeof zFacePhoto> | null = null;
    if (doc.photo) {
      const [p] = await ctx.tx.select().from(patientPhotos).where(eq(patientPhotos.id, doc.photo.photoId));
      if (p && !p.deletedAt) {
        const signed = signFileUrl(ctx.services.config.secretKey, p.objectId, 'original', ctx.services.now(), 600);
        photo = { photoId: p.id, url: signed.url, urlExpiresAt: iso(signed.expiresAt), imageSize: doc.photo.imageSize, landmarks: doc.photo.landmarks, passed: doc.photo.passed };
      }
    }
    const explanation = done.explanationCt ? await openText(ctx.services.crypto, 'face_analyses', 'explanation', done.id, done.explanationCt) : null;
    const basis = doc.analysis.basis;
    await ctx.audit({ action: 'face_ai.analysis.latest', targetType: 'face_analysis', targetId: done.id });
    return {
      analysis: refOut(done),
      active: active ? refOut(active) : null,
      report: doc.analysis as unknown as Record<string, unknown>,
      photo,
      tiers: doc.tiers as z.input<typeof zTier>[],
      explanation,
      basisLabel: localizedText(BASIS_LABEL[basis], ctx.locale),
    };
  },
});

const BASIS_LABEL: Record<FaceAiDocument['analysis']['basis'], LocalizedText> = {
  scan: L('3D · TrueDepth', '3D · TrueDepth', '3D · TrueDepth'),
  photos: L('3D estimado · fotos', 'Estimated 3D · photos', '3D estimado · fotos'),
  photo_2d: L('Foto frontal (2D)', 'Front photo (2D)', 'Foto frontal (2D)'),
};

export const getPhotoChecks = defineAction({
  ...unit,
  id: 'face_ai.photo.checks',
  method: 'GET',
  path: '/patients/{patientId}/photo-checks',
  summary: S('Resultado da verificação das fotos (Photo AI)', 'Photo check results (Photo AI)', 'Resultado de la verificación de fotos (Photo AI)'),
  permission: 'face_ai.photo.check',
  scope: ownTarget,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId(), analysisId: zId().optional() }),
  output: z.object({
    analysis: zAnalysisRef.nullable(),
    checks: z.array(
      z.object({
        photoId: zId(),
        view: z.string(),
        passed: z.boolean(),
        checks: z.array(z.object({ id: z.string(), ok: z.boolean(), value: z.number().nullable(), target: z.string(), message: z.string() })),
        pose: z.object({ yawDeg: z.number(), pitchDeg: z.number(), rollDeg: z.number() }).nullable(),
        imageSize: z.tuple([z.number(), z.number()]),
        alignment: z.object({ matrix: z.array(z.number()), canonicalSize: z.tuple([z.number(), z.number()]) }).passthrough().nullable(),
      }),
    ),
  }),
  handler: async (ctx, input) => {
    const patient = await patientFor(ctx, input.patientId, 'face_ai.photo.check');
    const [row] = await ctx.tx
      .select()
      .from(faceAnalyses)
      .where(and(eq(faceAnalyses.patientId, patient.id), eq(faceAnalyses.kind, 'photo_check'), isNull(faceAnalyses.deletedAt), input.analysisId ? eq(faceAnalyses.id, input.analysisId) : undefined))
      .orderBy(desc(faceAnalyses.createdAt))
      .limit(1);
    if (!row) return { analysis: null, checks: [] };
    const doc = row.state === 'succeeded' ? await openJson<{ checks: PhotoCheck[] }>(ctx.services.crypto, 'face_analyses', 'report', row.id, row.reportCt) : null;
    return { analysis: refOut(row), checks: doc?.checks ?? [] };
  },
});

async function loadDoneAnalysis(ctx: ActionContext, analysisId: string, permission: string) {
  const [row] = await ctx.tx.select().from(faceAnalyses).where(and(eq(faceAnalyses.id, analysisId), eq(faceAnalyses.organizationId, ctx.tenant.orgId as string), isNull(faceAnalyses.deletedAt)));
  if (!row || row.kind !== 'face_ai') throw new AppError('not_found', { details: { resource: 'face_analysis' } });
  await patientFor(ctx, row.patientId, permission);
  if (row.state !== 'succeeded') throw new AppError('invalid_state', { details: { state: row.state } });
  const doc = (await openJson<FaceAiDocument>(ctx.services.crypto, 'face_analyses', 'report', row.id, row.reportCt))!;
  return { row, doc };
}

// ── Explain (AI, on request, metered) ───────────────────────────────────────────────────────────
const EXPLAIN_SYSTEM = [
  'You explain a deterministic facial-proportion analysis to the aesthetics professional who requested it.',
  'Explain in plain language what each finding means and why the candidate areas relate to it. Do not diagnose, prescribe, promise results or choose doses: the professional decides.',
  'Measurements from photos are 2D estimates; 3D values from a TrueDepth scan are measured. Wrinkle grades are estimates. Say so where relevant.',
  'Write at most 6 short sentences, in the requested language.',
].join('\n');

/** Exactly what is sent to the model for an explanation: only measurements and findings (no names, photos, ids). */
function explainRequest(doc: FaceAiDocument, locale: string) {
  const { analysis } = doc;
  const facts = { basis: analysis.basis, thirds: analysis.thirds, symmetryIndex: analysis.symmetryIndex, brow: analysis.brow, lips: analysis.lips, nasolabialAngle: analysis.nasolabialAngle, wrinkles: analysis.wrinkles, findings: analysis.findings, candidates: analysis.candidates };
  return { userText: `Explique esta análise facial (${locale}).\n${JSON.stringify(facts)}`, systemPrompt: EXPLAIN_SYSTEM, context: `language: ${locale}`, maxTokens: EXPLAIN_MAX_TOKENS };
}
const EXPLAIN_MAX_TOKENS = 700;

/** The most an AI explanation of this analysis can cost, shown before the tap (law 15). */
export const explainFaceAnalysisPrice = defineAction({
  ...unit,
  id: 'face_ai.analysis.explain_price',
  method: 'GET',
  path: '/face-ai/analyses/{analysisId}/explain/price',
  summary: S('Quanto pode custar explicar a análise com IA', 'The most explaining the analysis with AI can cost', 'Cuánto puede costar explicar el análisis con IA'),
  permission: 'face_ai.analysis.read',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({ analysisId: zId() }),
  output: z.object({
    /** Upper bound of the charge (the AI is billed by tokens; the real charge is usually lower). Null: no AI price set. */
    maxCost: zUnitPrice,
  }),
  handler: async (ctx, input) => {
    const { doc } = await loadDoneAnalysis(ctx, input.analysisId, 'face_ai.analysis.read');
    return { maxCost: await maxSingleAiRunCost(ctx.tx, ctx.tenant.orgId, explainRequest(doc, ctx.locale)) };
  },
});

export const explainFaceAnalysis = defineAction({
  ...unit,
  id: 'face_ai.analysis.explain',
  method: 'POST',
  path: '/face-ai/analyses/{analysisId}/explain',
  summary: S('Explicar a análise da Face AI com IA (gera custo)', 'Explain the Face AI analysis with AI (incurs cost)', 'Explicar el análisis de la Face AI con IA (genera costo)'),
  permission: 'face_ai.analysis.read',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'never',
  spend: { meter: 'ai.tokens.output' },
  successStatus: 200,
  input: z.object({
    analysisId: zId(),
    /** The maximum cost shown next to "Explicar com IA" (`face_ai.analysis.explain_price`). */
    confirmedMaxCost: zConfirmedPrice,
  }),
  output: z.object({ explanation: z.string(), cost: z.object({ amountCents: z.number().int(), currency: z.string() }) }),
  handler: async (ctx, input) => {
    if (!registryRef) throw new Error('Face AI needs the registry (bindFaceAiRegistry)');
    const actor = requireActor(ctx);
    const { row, doc } = await loadDoneAnalysis(ctx, input.analysisId, 'face_ai.analysis.read');
    // Only the measurements and findings go to the model: no names, photos or identifiers.
    const request = explainRequest(doc, ctx.locale);
    assertConfirmedPrice(input.confirmedMaxCost, await maxSingleAiRunCost(ctx.tx, ctx.tenant.orgId, request));
    const result = await runAi({
      base: { services: ctx.services, actor, tenant: ctx.tenant, request: ctx.request, locale: ctx.locale },
      registry: registryRef,
      purpose: 'face_ai_explain',
      userText: request.userText,
      systemPrompt: request.systemPrompt,
      context: request.context,
      toolFilter: () => false,
      allowProposals: false,
      maxRounds: 1,
      maxTokens: request.maxTokens,
      effort: 'low',
    });
    const text = (result.text ?? '').trim();
    if (!text) throw new AppError('ai_unavailable', { details: { reason: 'empty_answer' } });
    await ctx.tx.update(faceAnalyses).set({ explanationCt: sealText(ctx.services.crypto, 'face_analyses', 'explanation', row.id, text), explainedAt: ctx.services.now() }).where(eq(faceAnalyses.id, row.id));
    await ctx.audit({ action: 'face_ai.analysis.explain', targetType: 'face_analysis', targetId: row.id, metadata: { model: result.model, outputTokens: result.usage.outputTokens, costCents: result.cost.amountCents } });
    return { explanation: text, cost: result.cost };
  },
});

// ── From a proposal to a Beauty Plan draft (the professional confirms, Build 2 creates it) ─────────
/** Treatment regions of the clinical record (the iPhone app's FacialRegion ids) for each candidate. */
export function treatmentRegion(c: Pick<Candidate, 'regionId' | 'productKind'>): { id: string; side: 'left' | 'right' | 'midline' } {
  const side = c.regionId.endsWith('_left') ? 'left' : c.regionId.endsWith('_right') ? 'right' : 'midline';
  const base = c.regionId.replace(/_(left|right)$/, '');
  const map: Record<string, string> = { periorbital: c.productKind === 'toxin' ? 'crows_feet' : 'tear_trough', brow: 'brow_lift', cheek: 'malar', jawline: 'jawline', tear_trough: 'tear_trough' };
  return { id: map[base] ?? base, side };
}

const REGION_LABEL: Record<string, LocalizedText> = {
  glabella: L('glabela', 'glabella', 'glabela'),
  forehead: L('testa', 'forehead', 'frente'),
  crows_feet: L('olhos (pés de galinha)', 'eyes (crow’s feet)', 'ojos (patas de gallo)'),
  tear_trough: L('olheiras', 'tear troughs', 'ojeras'),
  brow_lift: L('sobrancelha', 'brow', 'ceja'),
  upper_lip: L('lábio superior', 'upper lip', 'labio superior'),
  malar: L('malar', 'cheekbones', 'pómulos'),
  chin: L('mento', 'chin', 'mentón'),
  jawline: L('mandíbula', 'jawline', 'mandíbula'),
};
const KIND_LABEL: Record<Candidate['productKind'], LocalizedText> = {
  toxin: L('Toxina', 'Toxin', 'Toxina'),
  filler: L('Ácido hialurônico', 'Hyaluronic acid', 'Ácido hialurónico'),
  biostimulator: L('Bioestimulador', 'Biostimulator', 'Bioestimulador'),
};
const TIER_TITLE: Record<Candidate['tier'], LocalizedText> = {
  natural: L('Proposta A · Natural', 'Proposal A · Natural', 'Propuesta A · Natural'),
  balance: L('Proposta B · Equilíbrio', 'Proposal B · Balance', 'Propuesta B · Equilibrio'),
  contour: L('Proposta C · Contorno', 'Proposal C · Contour', 'Propuesta C · Contorno'),
};

export const faceAiPlanDraft = defineAction({
  ...unit,
  id: 'face_ai.proposal.plan_draft',
  method: 'GET',
  path: '/face-ai/analyses/{analysisId}/plan-draft',
  summary: S('Montar o rascunho de Beauty Plan de uma proposta', 'Prepare the Beauty Plan draft of a proposal', 'Preparar el borrador de Beauty Plan de una propuesta'),
  permission: 'face_ai.analysis.read',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({ analysisId: zId(), tier: z.enum(['natural', 'balance', 'contour']) }),
  output: z.object({
    patientId: zId(),
    title: z.string(),
    intro: z.string(),
    items: z.array(z.object({ title: z.string(), productKind: z.enum(['toxin', 'filler', 'biostimulator']), regionIds: z.array(z.string()), quantity: z.number(), unit: z.enum(['U', 'ml']), sessions: z.number().int(), priceCents: z.number().int() })),
  }),
  handler: async (ctx, input) => {
    const { row, doc } = await loadDoneAnalysis(ctx, input.analysisId, 'face_ai.analysis.read');
    const tier = doc.tiers.find((t) => t.tier === input.tier);
    if (!tier) throw new AppError('not_found', { details: { resource: 'proposal', tier: input.tier } });
    // One item per treatment region and product family; both sides of a region together.
    const groups = new Map<string, { kind: Candidate['productKind']; unit: Candidate['unit']; region: string; quantity: number }>();
    for (const c of tier.candidates) {
      const r = treatmentRegion(c);
      const key = `${r.id}:${c.productKind}`;
      const mid = Math.round(((c.range[0] + c.range[1]) / 2) * 10) / 10;
      const g = groups.get(key);
      if (g) g.quantity = Math.round((g.quantity + mid) * 10) / 10;
      else groups.set(key, { kind: c.productKind, unit: c.unit, region: r.id, quantity: mid });
    }
    const loc = ctx.locale;
    return {
      patientId: row.patientId,
      title: localizedText(TIER_TITLE[input.tier], loc),
      intro: localizedText(
        L(
          'Plano montado a partir da análise da Face AI. Quantidades são referências iniciais: a profissional ajusta antes de enviar. Simulações são ilustrativas.',
          'Plan prepared from the Face AI analysis. Quantities are starting references: the professional adjusts them before sending. Simulations are illustrative.',
          'Plan preparado a partir del análisis de la Face AI. Las cantidades son referencias iniciales: la profesional las ajusta antes de enviar. Las simulaciones son ilustrativas.',
        ),
        loc,
      ),
      items: [...groups.values()].map((g) => ({
        title: `${localizedText(KIND_LABEL[g.kind], loc)} · ${REGION_LABEL[g.region] ? localizedText(REGION_LABEL[g.region]!, loc) : g.region}`,
        productKind: g.kind,
        regionIds: [g.region],
        quantity: g.quantity,
        unit: g.unit,
        sessions: 1,
        // Prices come from the clinic's own procedures; the professional sets them in the plan.
        priceCents: 0,
      })),
    };
  },
});

/** The price shown next to the Photo AI check before anyone taps it (law 15: costs are visible). */
export const photoCheckPrice = defineAction({
  ...unit,
  id: 'face_ai.photo.check_price',
  method: 'GET',
  path: '/face-ai/photo-checks/price',
  summary: S('Quanto custa a verificação de fotos (Photo AI)', 'What the photo check (Photo AI) costs', 'Cuánto cuesta la verificación de fotos (Photo AI)'),
  permission: 'face_ai.photo.check',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ unitPrice: zUnitPrice }),
  handler: async (ctx) => ({ unitPrice: await analysisPrice(ctx) }),
});

/** The price shown next to "Analisar" before anyone taps it (law 15: costs are visible). */
export const faceAnalysisPrice = defineAction({
  ...unit,
  id: 'face_ai.analysis.price',
  method: 'GET',
  path: '/face-ai/analyses/price',
  summary: S('Quanto custa uma análise da Face AI', 'What a Face AI analysis costs', 'Cuánto cuesta un análisis de la Face AI'),
  permission: 'face_ai.analysis.create',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ unitPrice: zUnitPrice }),
  handler: async (ctx) => ({ unitPrice: await analysisPrice(ctx) }),
});

export const faceAiActions = [photoCheckPrice, faceAnalysisPrice, createFaceAnalysis, createPhotoCheck, getFaceAi, getPhotoChecks, explainFaceAnalysisPrice, explainFaceAnalysis, faceAiPlanDraft];
