import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  faceComparisons,
  facePacks,
  faceReconstructions,
  faceResultFiles,
  newId,
  patientConsents,
  patientPhotos,
  type patients,
  storedObjects,
  treatmentSessions,
  withContext,
  type ReconstructionInput,
  type Tx,
} from '@af/db';
import { beautyEvolution, parseRegions, readHeadGlb, type RegionMap } from '@af/face3d';
import { defineAction } from '../actions/define';
import type { ActionContext, Services } from '../actions/types';
import { AppError } from '../errors';
import { currentUsagePrice } from '../spend/guard';
import { usageAmount } from '../money/index';
import { requireEntitlement, resolveEntitlements } from '../entitlements/resolve';
import { setReconstructionLinkResolver } from '../face3d/events';
import { PlatformObjectStore } from '../face3d/platform-store';
import { BUILTIN_IDS, storageOf, studioHeadView } from '../face3d/views';
import { openJson, openText, sealJson } from './clinical/crypto';
import { hasConsent, patientDisplayName } from './clinical/patients';
import { age, assertPatientAccess, loadPatient } from './clinical/shared';
import { installedAnatomySha, reconstructionOut, zReconstruction, zStudioHead } from './face3d';
import { S, iso, requireActor, zId, zIso } from './shared';

/**
 * Build 3B · the 3D modules on the clinical records (hand-off "clinical"): a patient's 3D faces from 1–3
 * standardized photos (the PWA) or a TrueDepth scan (the iPhone app, `POST /scans/{scanId}/process`), the
 * Studio's data for a patient, and Beauty Evolution between two of their heads. Processing costs money: it is
 * metered, checked against the kill switch, limits and the plan's monthly allowance, and needs the patient's
 * consent for 3D face capture (LGPD, biometric data).
 */
const TAGS = ['face3d'];
const unit = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS };
export const FACE_CAPTURE_CONSENT = 'face_capture';
export const METHOD_EVOLUTION = 'rigid-regions-normal-v1';

const ownTarget = (_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) => ({
  kind: 'own' as const,
  orgId: ctx.tenant.orgId as string,
  clinicId: ctx.tenant.clinicId,
  ownerUserId: ctx.actor?.userId ?? '',
});

/** The patient, in the caller's organisation, visible to them for `permission` (own patients or the unit). */
export async function patientFor(ctx: ActionContext, patientId: string, permission: string) {
  const patient = await loadPatient(ctx, patientId);
  await assertPatientAccess(ctx, permission, patient);
  return patient;
}

/** The latest valid consent for 3D face capture, or `consent_required`. */
export async function requireFaceConsent(ctx: ActionContext, patientId: string): Promise<string> {
  const orgId = ctx.tenant.orgId as string;
  if (!(await hasConsent(ctx, orgId, patientId, FACE_CAPTURE_CONSENT, ctx.services.now()))) {
    throw new AppError('consent_required', { details: { purpose: FACE_CAPTURE_CONSENT, patientId } });
  }
  // The consent in force now (granted, not revoked), the newest one when there are several.
  const now = ctx.services.now();
  const [c] = await ctx.tx
    .select({ id: patientConsents.id })
    .from(patientConsents)
    .where(
      and(
        eq(patientConsents.organizationId, orgId),
        eq(patientConsents.patientId, patientId),
        eq(patientConsents.purpose, FACE_CAPTURE_CONSENT),
        isNull(patientConsents.deletedAt),
        sql`${patientConsents.grantedAt} <= ${now}`,
        sql`(${patientConsents.revokedAt} is null or ${patientConsents.revokedAt} > ${now})`,
      ),
    )
    .orderBy(desc(patientConsents.grantedAt))
    .limit(1);
  return c!.id;
}

/** The plan includes the 3D Studio and its monthly allowance of reconstructions is not used up. */
export async function requireReconstructionAllowance(ctx: ActionContext): Promise<void> {
  const orgId = ctx.tenant.orgId as string;
  await requireEntitlement(ctx.tx, orgId, 'module.studio_3d');
  const ent = await resolveEntitlements(ctx.tx, orgId);
  const limit = ent.limits['limit.reconstructions_3d_month'];
  if (limit === null || limit === undefined) return;
  const used = await ctx.tx.execute<{ n: number }>(sql`
    select count(*)::int as n from face_reconstructions
    where organization_id = ${orgId} and deleted_at is null and state not in ('failed', 'cancelled')
      and created_at >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'`);
  if (Number(used.rows[0]?.n ?? 0) >= limit) throw new AppError('spend_limit_reached', { details: { entitlement: 'limit.reconstructions_3d_month', limit } });
}

/**
 * What one unit of a meter costs the clinic now, or null when no price is set: the Founder's usage price for the
 * organisation's country (else the default), rounded exactly as the spend ledger charges one unit.
 */
export async function meterUnitPrice(tx: Tx, meter: string, orgId: string | null): Promise<{ amountCents: number; currency: string } | null> {
  const p = await currentUsagePrice(tx, meter, orgId);
  return p ? { amountCents: usageAmount(1, p.unitPriceCents, p.perQuantity), currency: p.currency } : null;
}

const estimatedCost = (ctx: ActionContext) => meterUnitPrice(ctx.tx, 'face3d.reconstruction', ctx.tenant.orgId);

export const zUnitPrice = z.object({ amountCents: z.number().int(), currency: z.string() }).nullable();

/**
 * The price the person saw next to the button when they tapped it (null: "no price set", the run is not charged).
 * A paid run is refused with `price_changed` when the price in force differs, so nobody is charged an amount they
 * did not see (law 15). The error carries the price in force for the screen to show.
 */
export const zConfirmedPrice = z.object({ amountCents: z.number().int().min(0), currency: z.string().length(3) }).nullable();

export function assertConfirmedPrice(confirmed: z.infer<typeof zConfirmedPrice>, current: { amountCents: number; currency: string } | null): void {
  const same = confirmed === null ? current === null : current !== null && current.amountCents === confirmed.amountCents && current.currency === confirmed.currency;
  if (!same) throw new AppError('price_changed', { details: { confirmed, current } });
}

/** The price shown next to "Gerar 3D estimado" before anyone taps it (law 15: costs are visible). */
export const reconstructionPrice = defineAction({
  ...unit,
  id: 'face3d.reconstruction.price',
  method: 'GET',
  path: '/face3d/reconstructions/price',
  summary: S('Quanto custa gerar um 3D estimado', 'What making an estimated 3D costs', 'Cuánto cuesta generar un 3D estimado'),
  permission: 'face3d.reconstruction.create',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ unitPrice: zUnitPrice }),
  handler: async (ctx) => ({ unitPrice: await estimatedCost(ctx) }),
});

async function sessionOfPatient(ctx: ActionContext, sessionId: string, patientId: string) {
  const [s] = await ctx.tx
    .select()
    .from(treatmentSessions)
    .where(and(eq(treatmentSessions.id, sessionId), eq(treatmentSessions.organizationId, ctx.tenant.orgId as string), isNull(treatmentSessions.deletedAt)));
  if (!s || s.patientId !== patientId) throw new AppError('not_found', { details: { resource: 'session' } });
  return s;
}

/** A stored object of the caller's organisation, of `kind`, ready to be read (scanned, available). */
async function readyObject(ctx: ActionContext, objectId: string, kind: string) {
  const [o] = await ctx.tx.select().from(storedObjects).where(and(eq(storedObjects.id, objectId), eq(storedObjects.organizationId, ctx.tenant.orgId as string), isNull(storedObjects.deletedAt)));
  if (!o || o.kind !== kind) throw new AppError('not_found', { details: { resource: kind } });
  if (o.status === 'processing') throw new AppError('file_not_ready');
  if (o.status !== 'available') throw new AppError('file_rejected', { details: { status: o.status } });
  return o;
}

async function insertReconstruction(ctx: ActionContext, values: Partial<typeof faceReconstructions.$inferInsert> & Pick<typeof faceReconstructions.$inferInsert, 'source' | 'patientId'>) {
  const actor = requireActor(ctx);
  const id = newId();
  const [row] = await ctx.tx
    .insert(faceReconstructions)
    .values({ id, organizationId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId as string, requestedBy: actor.userId, ...values })
    .returning();
  const face3d = ctx.services.face3d;
  if (!face3d?.engine) throw new AppError('face_engine_not_configured');
  ctx.afterCommit(() => face3d.jobs.reconstructionRun({ reconstructionId: id, organizationId: ctx.tenant.orgId }));
  return row!;
}

// ── 3D from 1–3 photos (PWA, web version of screen 6) ──────────────────────────────────────────
export const createFromPhotos = defineAction({
  ...unit,
  id: 'face3d.reconstruction.create_from_photos',
  method: 'POST',
  path: '/patients/{patientId}/reconstructions',
  summary: S('Gerar o 3D estimado a partir de 1 a 3 fotos', 'Make the estimated 3D from 1 to 3 photos', 'Generar el 3D estimado a partir de 1 a 3 fotos'),
  permission: 'face3d.reconstruction.create',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'propose',
  spend: { meter: 'face3d.reconstruction' },
  successStatus: 202,
  input: z.object({
    patientId: zId(),
    photos: z.object({ front: zId(), left: zId().optional(), right: zId().optional() }),
    sessionId: zId().optional(),
    /** The unit price shown next to "Gerar 3D estimado" (`face3d.reconstruction.price`). */
    confirmedPrice: zConfirmedPrice,
  }),
  output: zReconstruction,
  handler: async (ctx, input) => {
    const patient = await patientFor(ctx, input.patientId, 'face3d.reconstruction.create');
    const consentId = await requireFaceConsent(ctx, patient.id);
    await requireReconstructionAllowance(ctx);
    assertConfirmedPrice(input.confirmedPrice, await estimatedCost(ctx));
    if (input.sessionId) await sessionOfPatient(ctx, input.sessionId, patient.id);
    const wanted = Object.entries(input.photos).filter((e): e is [string, string] => typeof e[1] === 'string');
    const rows = await ctx.tx
      .select({ id: patientPhotos.id, objectId: patientPhotos.objectId, patientId: patientPhotos.patientId })
      .from(patientPhotos)
      .where(and(inArray(patientPhotos.id, wanted.map(([, id]) => id)), isNull(patientPhotos.deletedAt)));
    const inputs: ReconstructionInput[] = [];
    for (const [role, photoId] of wanted) {
      const photo = rows.find((r) => r.id === photoId);
      if (!photo || photo.patientId !== patient.id) throw new AppError('not_found', { details: { resource: 'photo', role } });
      const o = await readyObject(ctx, photo.objectId, 'patient_photo');
      inputs.push({ role: role as ReconstructionInput['role'], objectId: o.id, sha256: o.sha256, byteSize: o.byteSize });
    }
    const row = await insertReconstruction(ctx, { source: 'patient_photos', fidelity: 'estimated', patientId: patient.id, sessionId: input.sessionId ?? null, consentId, inputs });
    await ctx.audit({ action: 'face3d.reconstruction.create_from_photos', targetType: 'face_reconstruction', targetId: row.id, after: { patientId: patient.id, photos: Object.keys(input.photos) } });
    return reconstructionOut(row, await installedAnatomySha(ctx.tx));
  },
});

// ── iPhone/iPad TrueDepth scans (contracts §8: exactly the app's API.Scans.Process) ──────────────
const zScanJob = z.object({
  jobId: zId(),
  scanId: zId(),
  state: z.enum(['queued', 'processing', 'done', 'failed']),
  estimatedCost: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
});

export function scanJobState(state: string): z.infer<typeof zScanJob>['state'] {
  if (state === 'queued' || state === 'submitted') return 'queued';
  if (state === 'running' || state === 'storing') return 'processing';
  if (state === 'succeeded') return 'done';
  return 'failed';
}

export const processScan = defineAction({
  ...unit,
  id: 'scans.process',
  method: 'POST',
  path: '/scans/{scanId}/process',
  summary: S('Processar um escaneamento TrueDepth (gera custo)', 'Process a TrueDepth scan (incurs cost)', 'Procesar un escaneo TrueDepth (genera costo)'),
  permission: 'face3d.reconstruction.create',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'never',
  spend: { meter: 'face3d.reconstruction' },
  successStatus: 202,
  input: z.object({
    scanId: zId(),
    sessionId: zId().optional(),
    /**
     * The unit price the client showed before the tap (`scans.price`). Optional: the iPhone app's request has no
     * body (contracts §8); when it is sent, a paid run is refused with `price_changed` if the price changed.
     */
    confirmedPrice: zConfirmedPrice.optional(),
  }),
  output: zScanJob,
  handler: async (ctx, input) => {
    const scan = await readyObject(ctx, input.scanId, 'scan_package');
    if (!scan.patientId) throw new AppError('validation_failed', { details: { fields: { scanId: 'no_patient' } } });
    const patient = await patientFor(ctx, scan.patientId, 'face3d.reconstruction.create');
    const cost = await estimatedCost(ctx);
    // One reconstruction per scan: a repeated tap answers the existing job.
    const [existing] = await ctx.tx
      .select()
      .from(faceReconstructions)
      .where(and(eq(faceReconstructions.scanObjectId, scan.id), isNull(faceReconstructions.deletedAt), sql`${faceReconstructions.state} not in ('failed', 'cancelled')`))
      .limit(1);
    if (existing) return { jobId: existing.id, scanId: scan.id, state: scanJobState(existing.state), estimatedCost: cost };
    const consentId = await requireFaceConsent(ctx, patient.id);
    await requireReconstructionAllowance(ctx);
    if (input.confirmedPrice !== undefined) assertConfirmedPrice(input.confirmedPrice, cost);
    const sessionId = input.sessionId ?? (typeof scan.metadata.sessionId === 'string' ? scan.metadata.sessionId : null);
    if (sessionId) await sessionOfPatient(ctx, sessionId, patient.id);
    const row = await insertReconstruction(ctx, {
      source: 'patient_scan',
      fidelity: 'precise',
      patientId: patient.id,
      sessionId,
      consentId,
      scanObjectId: scan.id,
      inputs: [{ role: 'scan', objectId: scan.id, sha256: scan.sha256, byteSize: scan.byteSize }],
    });
    await ctx.audit({ action: 'scans.process', targetType: 'face_reconstruction', targetId: row.id, after: { patientId: patient.id, scanId: scan.id } });
    return { jobId: row.id, scanId: scan.id, state: 'queued' as const, estimatedCost: cost };
  },
});

/**
 * What processing this scan costs, before the tap (law 15): the unit price in force, or nothing when the scan is
 * already processed or processing (a repeated tap answers the existing job and charges nothing).
 */
export const scanPrice = defineAction({
  ...unit,
  id: 'scans.price',
  method: 'GET',
  path: '/scans/{scanId}/price',
  summary: S('Quanto custa processar este escaneamento', 'What processing this scan costs', 'Cuánto cuesta procesar este escaneo'),
  permission: 'face3d.reconstruction.create',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({ scanId: zId() }),
  output: z.object({
    unitPrice: zUnitPrice,
    /** The job of this scan when one is queued, processing or done: tapping again costs nothing. */
    existingJob: z.object({ jobId: zId(), state: z.enum(['queued', 'processing', 'done', 'failed']) }).nullable(),
  }),
  handler: async (ctx, input) => {
    const scan = await readyObject(ctx, input.scanId, 'scan_package');
    if (!scan.patientId) throw new AppError('validation_failed', { details: { fields: { scanId: 'no_patient' } } });
    await patientFor(ctx, scan.patientId, 'face3d.reconstruction.create');
    const [existing] = await ctx.tx
      .select({ id: faceReconstructions.id, state: faceReconstructions.state })
      .from(faceReconstructions)
      .where(and(eq(faceReconstructions.scanObjectId, scan.id), isNull(faceReconstructions.deletedAt), sql`${faceReconstructions.state} not in ('failed', 'cancelled')`))
      .limit(1);
    return { unitPrice: await estimatedCost(ctx), existingJob: existing ? { jobId: existing.id, state: scanJobState(existing.state) } : null };
  },
});

// ── A patient's 3D faces ───────────────────────────────────────────────────────────────────────
export const listPatientReconstructions = defineAction({
  ...unit,
  id: 'face3d.reconstruction.by_patient',
  method: 'GET',
  path: '/patients/{patientId}/reconstructions',
  summary: S('Rostos 3D do paciente', 'The patient’s 3D faces', 'Rostros 3D del paciente'),
  permission: 'face3d.reconstruction.read',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({ items: z.array(zReconstruction.extend({ sessionId: zId().nullable() })) }),
  handler: async (ctx, input) => {
    const patient = await patientFor(ctx, input.patientId, 'face3d.reconstruction.read');
    const rows = await ctx.tx
      .select()
      .from(faceReconstructions)
      .where(and(eq(faceReconstructions.patientId, patient.id), isNull(faceReconstructions.deletedAt)))
      .orderBy(desc(faceReconstructions.createdAt))
      .limit(100);
    const sha = await installedAnatomySha(ctx.tx);
    return { items: rows.map((r) => ({ ...reconstructionOut(r, sha), sessionId: r.sessionId })) };
  },
});

/** Everything the Studio needs for one patient, in one call: header, face sources with heads, sessions. */
export const patientStudio = defineAction({
  ...unit,
  id: 'face3d.studio.patient',
  method: 'GET',
  path: '/patients/{patientId}/studio',
  summary: S('Estúdio 3D do paciente', 'The patient’s 3D Studio', 'Estudio 3D del paciente'),
  permission: 'face3d.reconstruction.read',
  scope: ownTarget,
  audit: 'read',
  ai: 'never',
  input: z.object({ patientId: zId() }),
  output: z.object({
    patient: z.object({ id: zId(), name: z.string(), ageYears: z.number().int().nullable(), recordNumber: z.number().int() }),
    consent: z.object({ faceCapture: z.boolean() }),
    sources: z.array(
      z.object({
        id: z.enum(['patient_scan', 'patient_photos', 'model_female', 'model_male']),
        status: z.enum(['ready', 'processing', 'failed', 'not_available', 'not_installed']),
        reconstruction: zReconstruction.nullable(),
        head: zStudioHead.nullable(),
      }),
    ),
    sessions: z.array(z.object({ id: zId(), number: z.number().int(), startsAt: zIso(), status: z.string(), procedureSummary: z.string().nullable() })),
  }),
  handler: async (ctx, input) => {
    const patient = await patientFor(ctx, input.patientId, 'face3d.reconstruction.read');
    await requireEntitlement(ctx.tx, ctx.tenant.orgId as string, 'module.studio_3d');
    const sha = await installedAnatomySha(ctx.tx);
    const mine = await ctx.tx
      .select()
      .from(faceReconstructions)
      .where(and(eq(faceReconstructions.patientId, patient.id), isNull(faceReconstructions.deletedAt)))
      .orderBy(desc(faceReconstructions.createdAt))
      .limit(50);
    const builtins = await ctx.tx
      .select()
      .from(faceReconstructions)
      .where(and(sql`${faceReconstructions.organizationId} is null`, inArray(faceReconstructions.source, [...BUILTIN_IDS]), eq(faceReconstructions.state, 'succeeded'), isNull(faceReconstructions.deletedAt)))
      .orderBy(desc(faceReconstructions.finishedAt))
      .limit(10);
    const installedHeads = new Set(
      (
        await ctx.tx
          .select({ target: facePacks.target })
          .from(facePacks)
          .where(and(eq(facePacks.kind, 'builtin_head'), eq(facePacks.status, 'installed'), isNull(facePacks.deletedAt)))
      ).map((r) => r.target),
    );
    const sources = [];
    for (const id of ['patient_scan', 'patient_photos'] as const) {
      const ready = mine.find((r) => r.source === id && r.state === 'succeeded');
      const latest = mine.find((r) => r.source === id);
      if (ready) sources.push({ id, status: 'ready' as const, reconstruction: reconstructionOut(ready, sha), head: await studioHeadView(ctx.tx, ctx.services, ready) });
      else if (latest) sources.push({ id, status: ['failed', 'cancelled'].includes(latest.state) ? ('failed' as const) : ('processing' as const), reconstruction: reconstructionOut(latest, sha), head: null });
      else sources.push({ id, status: 'not_available' as const, reconstruction: null, head: null });
    }
    for (const id of BUILTIN_IDS) {
      const ready = builtins.find((r) => r.source === id);
      if (!installedHeads.has(id)) sources.push({ id, status: 'not_installed' as const, reconstruction: null, head: null });
      else if (ready) sources.push({ id, status: 'ready' as const, reconstruction: reconstructionOut(ready, sha), head: await studioHeadView(ctx.tx, ctx.services, ready) });
      else sources.push({ id, status: 'processing' as const, reconstruction: null, head: null });
    }
    const sessions = await ctx.tx
      .select()
      .from(treatmentSessions)
      .where(and(eq(treatmentSessions.patientId, patient.id), isNull(treatmentSessions.deletedAt)))
      .orderBy(treatmentSessions.startsAt)
      .limit(200);
    await ctx.audit({ action: 'face3d.studio.patient', targetType: 'patient', targetId: patient.id });
    return {
      patient: { id: patient.id, name: await patientDisplayName(ctx, patient), ageYears: await patientAge(ctx, patient), recordNumber: patient.recordNumber },
      consent: { faceCapture: await hasConsent(ctx, ctx.tenant.orgId as string, patient.id, FACE_CAPTURE_CONSENT, ctx.services.now()) },
      sources,
      sessions: sessions.map((s) => ({ id: s.id, number: s.number, startsAt: iso(s.startsAt), status: s.status, procedureSummary: s.procedureSummary })),
    };
  },
});

async function patientAge(ctx: ActionContext, p: typeof patients.$inferSelect): Promise<number | null> {
  const birth = p.birthDateCiphertext ? await openText(ctx.services.crypto, 'patients', 'birth_date', p.id, p.birthDateCiphertext) : null;
  if (birth) return age(birth, ctx.services.now());
  return p.birthYear ? ctx.services.now().getUTCFullYear() - p.birthYear : null;
}

// ── Beauty Evolution ───────────────────────────────────────────────────────────────────────────
const zRegionChange = z.object({ id: z.string(), volumeMl: z.number(), meanMm: z.number().nullable(), maxMm: z.number().nullable(), minMm: z.number().nullable(), peakMm: z.number().nullable() });

interface EvolutionSummary {
  method: string;
  totalVolumeMl: number;
  alignmentRmsMm: number | null;
  alignedOnRegions: boolean;
  regions: z.infer<typeof zRegionChange>[];
}

async function headMesh(services: Services, tx: Tx, reconstructionId: string) {
  const files = await tx
    .select()
    .from(faceResultFiles)
    .where(and(eq(faceResultFiles.reconstructionId, reconstructionId), isNull(faceResultFiles.deletedAt), inArray(faceResultFiles.name, ['head.glb', 'regions.json', 'regions.u8'])));
  const by = new Map(files.map((f) => [f.name, f]));
  const head = by.get('head.glb');
  if (!head) throw new AppError('reconstruction_state', { details: { missing: 'head.glb' } });
  const storage = storageOf(services);
  const glb = await readHeadGlb(await storage.read(head.storageRef));
  let regions: RegionMap | null = null;
  const rj = by.get('regions.json');
  const ru = by.get('regions.u8');
  if (rj && ru) {
    regions = parseRegions(JSON.parse(new TextDecoder().decode(await storage.read(rj.storageRef))), await storage.read(ru.storageRef), glb.mesh.vertexCount);
  }
  return { mesh: glb.mesh, regions };
}

export const evolution = defineAction({
  ...unit,
  id: 'face3d.evolution.compare',
  method: 'GET',
  path: '/patients/{patientId}/face3d/evolution',
  summary: S('Beauty Evolution: comparação 3D entre duas sessões', 'Beauty Evolution: 3D comparison between two sessions', 'Beauty Evolution: comparación 3D entre dos sesiones'),
  permission: 'face3d.evolution.read',
  scope: ownTarget,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId(), baselineId: zId(), compareId: zId() }),
  output: z.object({
    baselineId: zId(),
    compareId: zId(),
    method: z.string(),
    totalVolumeMl: z.number(),
    alignmentRmsMm: z.number().nullable(),
    alignedOnRegions: z.boolean(),
    regions: z.array(zRegionChange),
    /** Signed displacement per model vertex in mm (float32 little-endian, base64; NaN where unknown). */
    displacement: z.string(),
  }),
  handler: async (ctx, input) => {
    const patient = await patientFor(ctx, input.patientId, 'face3d.evolution.read');
    await requireEntitlement(ctx.tx, ctx.tenant.orgId as string, 'module.studio_3d');
    if (input.baselineId === input.compareId) throw new AppError('validation_failed', { details: { fields: { compareId: 'same_as_baseline' } } });
    const recons = await ctx.tx.select().from(faceReconstructions).where(inArray(faceReconstructions.id, [input.baselineId, input.compareId]));
    for (const id of [input.baselineId, input.compareId]) {
      const r = recons.find((x) => x.id === id);
      if (!r || r.patientId !== patient.id || r.deletedAt) throw new AppError('not_found', { details: { resource: 'reconstruction', id } });
      if (r.state !== 'succeeded') throw new AppError('reconstruction_state', { details: { id, state: r.state } });
    }
    const storage = new PlatformObjectStore(ctx.services);
    const [cached] = await ctx.tx
      .select()
      .from(faceComparisons)
      .where(and(eq(faceComparisons.baselineId, input.baselineId), eq(faceComparisons.compareId, input.compareId), eq(faceComparisons.method, METHOD_EVOLUTION), isNull(faceComparisons.deletedAt)));
    let summary: EvolutionSummary;
    let displacement: Uint8Array;
    if (cached?.displacementRef) {
      summary = (await openJson<EvolutionSummary>(ctx.services.crypto, 'face_comparisons', 'summary', cached.id, cached.summaryCt))!;
      displacement = await storage.read(cached.displacementRef);
    } else {
      const base = await headMesh(ctx.services, ctx.tx, input.baselineId);
      const cmp = await headMesh(ctx.services, ctx.tx, input.compareId);
      const result = beautyEvolution(base.mesh, cmp.mesh, { regions: base.regions ?? cmp.regions });
      summary = {
        method: METHOD_EVOLUTION,
        totalVolumeMl: result.totalVolumeMl,
        alignmentRmsMm: Number.isFinite(result.alignment.rmsMm) ? result.alignment.rmsMm : null,
        alignedOnRegions: result.alignedOnRegions,
        regions: result.regions.map((r) => ({ id: r.id, volumeMl: r.volumeMl, meanMm: r.meanMm, maxMm: r.maxMm, minMm: r.minMm, peakMm: r.peakMm })),
      };
      displacement = new Uint8Array(result.displacementMm.buffer.slice(result.displacementMm.byteOffset, result.displacementMm.byteOffset + result.displacementMm.byteLength));
      const { createHash } = await import('node:crypto');
      const ref = await storage.put({
        organizationId: patient.organizationId,
        purpose: 'face3d_result',
        name: `face3d/evolution/${input.baselineId}-${input.compareId}.f32`,
        contentType: 'application/octet-stream',
        bytes: displacement,
        sha256: createHash('sha256').update(displacement).digest('hex'),
      });
      const id = newId();
      await ctx.tx.insert(faceComparisons).values({
        id,
        organizationId: patient.organizationId,
        patientId: patient.id,
        baselineId: input.baselineId,
        compareId: input.compareId,
        method: METHOD_EVOLUTION,
        summaryCt: sealJson(ctx.services.crypto, 'face_comparisons', 'summary', id, summary),
        displacementRef: ref,
      });
    }
    await ctx.audit({ action: 'face3d.evolution.compare', targetType: 'patient', targetId: patient.id, metadata: { baselineId: input.baselineId, compareId: input.compareId } });
    return { baselineId: input.baselineId, compareId: input.compareId, ...summary, displacement: Buffer.from(displacement).toString('base64') };
  },
});

/** Notifications about a patient's 3D face open the patient's Studio on that face (law 13). */
setReconstructionLinkResolver(async (services, reconstructionId, organizationId) => {
  if (!organizationId) return '/founder/motor-3d#modelos';
  const [r] = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.select({ patientId: faceReconstructions.patientId, source: faceReconstructions.source }).from(faceReconstructions).where(eq(faceReconstructions.id, reconstructionId)),
  );
  return r?.patientId ? `/estudio-3d/${r.patientId}?rosto=${r.source}&reconstrucao=${reconstructionId}` : `/estudio-3d?reconstrucao=${reconstructionId}`;
});

export const face3dClinicalActions = [reconstructionPrice, createFromPhotos, scanPrice, processScan, listPatientReconstructions, patientStudio, evolution];

