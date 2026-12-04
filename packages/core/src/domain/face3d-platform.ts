import { and, desc, eq, isNull, lt, ne, or, sql, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, facePacks, faceReconstructions, newId, withContext } from '@af/db';
import { defineAction } from '../actions/define';
import { auditDetached } from '../actions/executor';
import type { ActionContext, Services } from '../actions/types';
import { AppError } from '../errors';
import { verifyArPack } from '../face3d/ar-pack';
import { FaceEngineError, type PackReport } from '../face3d/engine-client';
import { BUILTIN_IDS, requireFace3d, storageOf } from '../face3d/views';
import { installedAnatomySha, reconstructionOut, zReconstruction } from './face3d';
import { S, iso, isoOrNull, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';

/**
 * Build 3B · the Founder console for the 3D engine: engine state, the intake pause and "stop everything"
 * (law 15), and the licensed packs (upload → verify → install → retire; never hard-deleted, law 3). Licensed
 * anatomy and built-in heads are bought later; until installed their layers and models are "Em breve".
 */
const TAGS = ['founder', 'face3d'];
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: TAGS };

function engineOf(ctx: Pick<ActionContext, 'services'>) {
  const f = requireFace3d(ctx.services);
  if (!f.engine) throw new AppError('face_engine_not_configured');
  return f.engine;
}

function engineFailure(error: unknown): never {
  if (error instanceof FaceEngineError) {
    if (error.retryable) throw new AppError('face_engine_unavailable', { details: { engineCode: error.code }, cause: error });
    throw new AppError('face_pack_invalid', { details: { engineCode: error.code, ...error.details }, cause: error });
  }
  throw error;
}

// ── Engine ──────────────────────────────────────────────────────────────────────────────────────
export const engineStatus = defineAction({
  ...platform,
  id: 'platform.face_engine.status',
  method: 'GET',
  path: '/founder/face-engine',
  summary: S('Motor 3D: estado, fila e limites', '3D engine: state, queue and limits', 'Motor 3D: estado, cola y límites'),
  permission: 'platform.face_engine.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    configured: z.boolean(),
    reachable: z.boolean(),
    errorCode: z.string().nullable(),
    intakePaused: z.boolean().nullable(),
    queue: z.record(z.string(), z.number()).nullable(),
    version: z.string().nullable(),
    model: z.record(z.string(), z.unknown()).nullable(),
    limits: z.record(z.string(), z.unknown()).nullable(),
    active: z.object({ queued: z.number().int(), running: z.number().int(), storing: z.number().int() }),
    last24h: z.object({ succeeded: z.number().int(), failed: z.number().int(), cancelled: z.number().int(), cpuSeconds: z.number() }),
  }),
  handler: async (ctx) => {
    const counts = await ctx.tx.execute<{ state: string; n: number; cpu: number }>(sql`
      select state, count(*)::int as n, coalesce(sum(cpu_seconds), 0)::float8 as cpu from face_reconstructions
      where deleted_at is null and (state in ('queued','submitted','running','storing') or finished_at > now() - interval '24 hours')
      group by state`);
    const by = Object.fromEntries(counts.rows.map((r) => [r.state, r]));
    const n = (s: string) => Number(by[s]?.n ?? 0);
    const base = {
      active: { queued: n('queued') + n('submitted'), running: n('running'), storing: n('storing') },
      last24h: {
        succeeded: n('succeeded'),
        failed: n('failed'),
        cancelled: n('cancelled'),
        cpuSeconds: ['succeeded', 'failed', 'cancelled'].reduce((a, s) => a + Number(by[s]?.cpu ?? 0), 0),
      },
    };
    const engine = ctx.services.face3d?.engine;
    // Build 6A · not started because a licensed file is missing: say exactly that.
    if (!engine && ctx.services.face3d?.missing?.length) return { configured: false, reachable: false, errorCode: 'face_engine_model_missing', intakePaused: null, queue: null, version: null, model: null, limits: null, ...base };
    if (!engine) return { configured: false, reachable: false, errorCode: 'face_engine_not_configured', intakePaused: null, queue: null, version: null, model: null, limits: null, ...base };
    try {
      const info = await engine.info();
      return {
        configured: true,
        reachable: true,
        errorCode: null,
        intakePaused: info.intakePaused,
        queue: info.queue,
        version: typeof info.version === 'string' ? info.version : null,
        model: (info.model as Record<string, unknown>) ?? null,
        limits: (info.limits as Record<string, unknown>) ?? null,
        ...base,
      };
    } catch (error) {
      return { configured: true, reachable: false, errorCode: error instanceof FaceEngineError ? error.code : 'engine_unreachable', intakePaused: null, queue: null, version: null, model: null, limits: null, ...base };
    }
  },
});

export const engineIntake = defineAction({
  ...platform,
  id: 'platform.face_engine.intake',
  method: 'POST',
  path: '/founder/face-engine/intake',
  summary: S('Pausar ou retomar novos processamentos 3D', 'Pause or resume new 3D processing', 'Pausar o reanudar nuevos procesamientos 3D'),
  permission: 'platform.face_engine.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ paused: z.boolean(), reason: zReason() }),
  output: z.object({ paused: z.boolean() }),
  handler: async (ctx, input) => {
    const engine = engineOf(ctx);
    let before: boolean | null = null;
    try {
      before = (await engine.info()).intakePaused;
      const out = await engine.setIntake(input.paused);
      await ctx.audit({ action: 'platform.face_engine.intake', targetType: 'face_engine', targetId: null, reason: input.reason, before: { paused: before }, after: out });
      return out;
    } catch (error) {
      return engineFailure(error);
    }
  },
});

export const engineCancelAll = defineAction({
  ...platform,
  id: 'platform.face_engine.cancel_all',
  method: 'POST',
  path: '/founder/face-engine/cancel-all',
  summary: S('Parar todos os processamentos 3D agora', 'Stop all 3D processing now', 'Detener todos los procesamientos 3D ahora'),
  permission: 'platform.face_engine.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ reason: zReason() }),
  output: z.object({ cancelledAtEngine: z.number().int(), cancelledRecords: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const engine = engineOf(ctx);
    let cancelledAtEngine = 0;
    try {
      cancelledAtEngine = (await engine.cancelAll()).cancelled;
    } catch (error) {
      engineFailure(error);
    }
    const now = new Date();
    // Records not yet at the engine stop here; those at the engine finish as cancelled through their worker.
    const queued = await ctx.tx
      .update(faceReconstructions)
      .set({ state: 'cancelled', finishedAt: now, cancelRequestedAt: now, cancelRequestedBy: actor.userId })
      .where(and(eq(faceReconstructions.state, 'queued'), isNull(faceReconstructions.engineJobId)))
      .returning({ id: faceReconstructions.id });
    const atEngine = await ctx.tx
      .update(faceReconstructions)
      .set({ cancelRequestedAt: now, cancelRequestedBy: actor.userId })
      .where(and(inArray(faceReconstructions.state, ['queued', 'submitted', 'running']), sql`${faceReconstructions.engineJobId} is not null`))
      .returning({ id: faceReconstructions.id });
    const out = { cancelledAtEngine, cancelledRecords: queued.length + atEngine.length };
    await ctx.audit({ action: 'platform.face_engine.cancel_all', targetType: 'face_engine', targetId: null, reason: input.reason, after: out });
    return out;
  },
});

// ── Licensed packs ──────────────────────────────────────────────────────────────────────────────
const zPackKind = z.enum(['anatomy', 'builtin_head', 'ar_layer']);
const zPackStatus = z.enum(['uploading', 'uploaded', 'verifying', 'verified', 'rejected', 'installing', 'installed', 'failed', 'retired']);

export const zPack = z.object({
  id: zId(),
  kind: zPackKind,
  target: z.string(),
  packKey: z.string().nullable(),
  packVersion: z.string().nullable(),
  vendor: z.string().nullable(),
  licence: z.record(z.string(), z.unknown()),
  commercialUse: z.boolean(),
  sha256: z.string().nullable(),
  byteSize: z.number().int(),
  fileName: z.string().nullable(),
  verification: z.record(z.string(), z.unknown()).nullable(),
  status: zPackStatus,
  errorCode: z.string().nullable(),
  derivedFrom: zId().nullable(),
  createdAt: zIso(),
  createdBy: zId().nullable(),
  verifiedAt: zIso().nullable(),
  installedAt: zIso().nullable(),
  installedBy: zId().nullable(),
  retiredAt: zIso().nullable(),
  retiredBy: zId().nullable(),
});
type PackRow = typeof facePacks.$inferSelect;

export const packOut = (p: PackRow): z.input<typeof zPack> => ({
  id: p.id,
  kind: p.kind,
  target: p.target,
  packKey: p.packKey,
  packVersion: p.packVersion,
  vendor: p.vendor,
  licence: p.licence,
  commercialUse: p.commercialUse,
  sha256: p.sha256,
  byteSize: p.byteSize,
  fileName: p.fileName,
  verification: p.verification ?? null,
  status: p.status,
  errorCode: p.errorCode,
  derivedFrom: p.derivedFrom,
  createdAt: iso(p.createdAt),
  createdBy: p.createdBy,
  verifiedAt: isoOrNull(p.verifiedAt),
  installedAt: isoOrNull(p.installedAt),
  installedBy: p.installedBy,
  retiredAt: isoOrNull(p.retiredAt),
  retiredBy: p.retiredBy,
});

/** The stored file of a pack (every status after `uploading` has one). */
export function storedRef(pack: Pick<PackRow, 'storageRef' | 'status'>): string {
  if (!pack.storageRef) throw new AppError('face_pack_state', { details: { status: pack.status } });
  return pack.storageRef;
}

async function loadPack(ctx: Pick<ActionContext, 'tx'>, id: string): Promise<PackRow> {
  const [row] = await ctx.tx.select().from(facePacks).where(and(eq(facePacks.id, id), isNull(facePacks.deletedAt))).limit(1);
  if (!row) throw new AppError('not_found', { details: { resource: 'face_pack' } });
  return row;
}

export const listPacks = defineAction({
  ...platform,
  id: 'platform.face_pack.list',
  method: 'GET',
  path: '/founder/face-packs',
  summary: S('Pacotes licenciados de anatomia e modelos 3D', 'Licensed anatomy packs and 3D models', 'Paquetes con licencia de anatomía y modelos 3D'),
  permission: 'platform.face_pack.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, kind: zPackKind.optional(), status: zPackStatus.optional() }),
  output: pageOutput(zPack),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(facePacks)
      .where(
        and(
          isNull(facePacks.deletedAt),
          input.kind ? eq(facePacks.kind, input.kind) : undefined,
          input.status ? eq(facePacks.status, input.status) : undefined,
          cursor
            ? or(lt(facePacks.createdAt, new Date(String(cursor[0]))), and(eq(facePacks.createdAt, new Date(String(cursor[0]))), lt(facePacks.id, String(cursor[1]))))
            : undefined,
        ),
      )
      .orderBy(desc(facePacks.createdAt), desc(facePacks.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(packOut), nextCursor: rows.length > limit && last ? encodeCursor([last.createdAt.toISOString(), last.id]) : null };
  },
});

export const getPack = defineAction({
  ...platform,
  id: 'platform.face_pack.get',
  method: 'GET',
  path: '/founder/face-packs/{packId}',
  summary: S('Detalhes de um pacote licenciado', 'Details of a licensed pack', 'Detalles de un paquete con licencia'),
  permission: 'platform.face_pack.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ packId: zId() }),
  output: zPack,
  handler: async (ctx, input) => packOut(await loadPack(ctx, input.packId)),
});

/** Checksums, safe paths, licence (commercial use) and the head-model template, without installing anything. */
export const verifyPack = defineAction({
  ...platform,
  id: 'platform.face_pack.verify',
  method: 'POST',
  path: '/founder/face-packs/{packId}/verify',
  summary: S('Verificar um pacote licenciado', 'Verify a licensed pack', 'Verificar un paquete con licencia'),
  permission: 'platform.face_pack.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ packId: zId() }),
  output: zPack,
  handler: async (ctx, input) => {
    const pack = await loadPack(ctx, input.packId);
    if (!['uploaded', 'verified', 'rejected', 'failed'].includes(pack.status)) throw new AppError('face_pack_state', { details: { status: pack.status } });
    const zip = await storageOf(ctx.services).read(storedRef(pack));
    let report: Record<string, unknown>;
    let ok: boolean;
    let commercialUse: boolean;
    let meta: Partial<Pick<PackRow, 'packKey' | 'packVersion' | 'vendor' | 'licence' | 'target'>> = {};
    if (pack.kind === 'ar_layer') {
      const r = verifyArPack(zip, { layerId: pack.target.split(':')[1], uvLayout: pack.target.split(':')[0] as 'arkit_face_v1' | 'mediapipe_face_v1' });
      commercialUse = pack.licence.commercialUse === true;
      ok = r.ok && commercialUse;
      report = { ...r, ...(commercialUse ? {} : { problems: [...r.problems, { code: 'licence_not_commercial', message: 'the licence must declare commercial use' }] }) };
      meta = { packVersion: r.version };
    } else {
      let r: PackReport;
      try {
        r = await engineOf(ctx).verifyPack(pack.kind, zip);
      } catch (error) {
        return engineFailure(error);
      }
      commercialUse = r.commercialUse === true && r.licence?.commercialUse === true;
      ok = r.ok && commercialUse && (pack.kind !== 'builtin_head' || r.headId === pack.target);
      report = { ...r };
      if (pack.kind === 'builtin_head' && r.headId !== pack.target) {
        report.problems = [...(r.problems ?? []), { code: 'head_mismatch', message: `the archive holds ${r.headId ?? 'no head id'}, expected ${pack.target}` }];
      }
      meta = { packKey: r.packId ?? r.headId ?? null, packVersion: r.packVersion ?? null, vendor: r.vendor ?? null, licence: (r.licence) ?? {} };
    }
    const [row] = await ctx.tx
      .update(facePacks)
      .set({ ...meta, verification: report, commercialUse, status: ok ? 'verified' : 'rejected', errorCode: ok ? null : commercialUse ? 'pack_invalid' : 'licence_not_commercial', verifiedAt: new Date() })
      .where(eq(facePacks.id, pack.id))
      .returning();
    await ctx.audit({ action: 'platform.face_pack.verify', targetType: 'face_pack', targetId: pack.id, before: { status: pack.status }, after: { status: row!.status, commercialUse } });
    return packOut(row!);
  },
});

export const installPack = defineAction({
  ...platform,
  id: 'platform.face_pack.install',
  method: 'POST',
  path: '/founder/face-packs/{packId}/install',
  summary: S('Instalar um pacote licenciado verificado', 'Install a verified licensed pack', 'Instalar un paquete con licencia verificado'),
  permission: 'platform.face_pack.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 202,
  input: z.object({ packId: zId() }),
  output: zPack,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const pack = await loadPack(ctx, input.packId);
    if (pack.status !== 'verified') throw new AppError('face_pack_state', { details: { status: pack.status } });
    if (!pack.commercialUse) throw new AppError('face_pack_licence');
    const face3d = requireFace3d(ctx.services);
    if (pack.kind === 'ar_layer') {
      // Texture packs need no engine: they are served to the mirrors as they are.
      const row = await activatePack(ctx.tx, pack, actor.userId);
      await ctx.audit({ action: 'platform.face_pack.install', targetType: 'face_pack', targetId: pack.id, before: { status: pack.status }, after: { status: 'installed' } });
      return packOut(row);
    }
    if (!face3d.engine) throw new AppError('face_engine_not_configured');
    const [row] = await ctx.tx.update(facePacks).set({ status: 'installing', errorCode: null }).where(eq(facePacks.id, pack.id)).returning();
    ctx.afterCommit(() => face3d.jobs.packInstall({ packId: pack.id, requestedBy: actor.userId }));
    await ctx.audit({ action: 'platform.face_pack.install', targetType: 'face_pack', targetId: pack.id, before: { status: pack.status }, after: { status: 'installing' } });
    return packOut(row!);
  },
});

export const retirePack = defineAction({
  ...platform,
  id: 'platform.face_pack.retire',
  method: 'POST',
  path: '/founder/face-packs/{packId}/retire',
  summary: S('Retirar um pacote instalado (restaurável)', 'Retire an installed pack (restorable)', 'Retirar un paquete instalado (restaurable)'),
  permission: 'platform.face_pack.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ packId: zId(), reason: zReason() }),
  output: zPack,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const pack = await loadPack(ctx, input.packId);
    if (pack.status !== 'installed') throw new AppError('face_pack_state', { details: { status: pack.status } });
    if (pack.kind !== 'ar_layer') {
      const engine = engineOf(ctx);
      try {
        if (pack.kind === 'anatomy') await engine.retireAnatomyPack();
        else await engine.retireBuiltinHead(pack.target as 'model_female' | 'model_male');
      } catch (error) {
        engineFailure(error);
      }
    }
    const now = new Date();
    const [row] = await ctx.tx.update(facePacks).set({ status: 'retired', retiredAt: now, retiredBy: actor.userId }).where(eq(facePacks.id, pack.id)).returning();
    if (pack.kind === 'anatomy') {
      // The web AR packs baked from it leave with it.
      await ctx.tx
        .update(facePacks)
        .set({ status: 'retired', retiredAt: now, retiredBy: actor.userId })
        .where(and(eq(facePacks.derivedFrom, pack.id), eq(facePacks.status, 'installed')));
    }
    await ctx.audit({ action: 'platform.face_pack.retire', targetType: 'face_pack', targetId: pack.id, reason: input.reason, before: { status: 'installed' }, after: { status: 'retired' } });
    return packOut(row!);
  },
});

/** Makes `pack` the installed one for its target; the previous installed pack becomes retired (never deleted). */
async function activatePack(tx: ActionContext['tx'], pack: PackRow, userId: string | null): Promise<PackRow> {
  const now = new Date();
  await tx
    .update(facePacks)
    .set({ status: 'retired', retiredAt: now, retiredBy: userId })
    .where(and(eq(facePacks.kind, pack.kind), eq(facePacks.target, pack.target), eq(facePacks.status, 'installed'), ne(facePacks.id, pack.id)));
  const [row] = await tx.update(facePacks).set({ status: 'installed', installedAt: now, installedBy: userId, errorCode: null }).where(eq(facePacks.id, pack.id)).returning();
  return row!;
}

/**
 * The worker's face3d.pack_install job: pushes the pack to the engine, then (anatomy) bakes and stores the web AR
 * texture pack of every installed layer. Safe to repeat.
 */
export async function runPackInstall(services: Services, packId: string, requestedBy: string): Promise<{ status: string }> {
  const face3d = services.face3d;
  if (!face3d?.engine) throw new AppError('face_engine_not_configured');
  const storage = storageOf(services);
  const engine = face3d.engine;
  const [pack] = await withContext(services.db, { scope: 'system' }, (tx) => tx.select().from(facePacks).where(eq(facePacks.id, packId)).limit(1));
  if (!pack || pack.status !== 'installing') return { status: pack?.status ?? 'missing' };
  const zip = await storage.read(storedRef(pack));
  let report: PackReport;
  try {
    report = pack.kind === 'anatomy' ? await engine.installAnatomyPack(zip) : await engine.installBuiltinHead(pack.target as 'model_female' | 'model_male', zip);
  } catch (error) {
    if (error instanceof FaceEngineError && error.retryable) throw error;
    const code = error instanceof FaceEngineError ? error.code : 'install_failed';
    await withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .update(facePacks)
        .set({ status: 'failed', errorCode: code, verification: error instanceof FaceEngineError ? { ...(pack.verification ?? {}), install: error.details } : pack.verification })
        .where(eq(facePacks.id, pack.id)),
    );
    await auditDetached(services, { action: 'platform.face_pack.install', outcome: 'failure', actorType: 'system', targetType: 'face_pack', targetId: pack.id, reason: code });
    return { status: 'failed' };
  }
  const derived: { layer: string; bytes: Uint8Array; sha256: string }[] = [];
  if (pack.kind === 'anatomy') {
    for (const layer of report.layers ?? []) {
      const ar = await engine.arPack(layer);
      derived.push({ layer, ...ar });
    }
  }
  const refs = await Promise.all(
    derived.map(async (d) => ({
      ...d,
      ref: await storage.put({ organizationId: null, purpose: 'face3d_pack', name: `face3d/ar/mediapipe_face_v1/${d.layer}-${d.sha256.slice(0, 12)}.zip`, contentType: 'application/zip', bytes: d.bytes, sha256: d.sha256 }),
    })),
  );
  await withContext(services.db, { scope: 'system' }, async (tx) => {
    await activatePack(tx, pack, requestedBy);
    for (const d of refs) {
      const id = newId();
      await tx.insert(facePacks).values({
        id,
        kind: 'ar_layer',
        target: `mediapipe_face_v1:${d.layer}`,
        packKey: pack.packKey,
        packVersion: pack.packVersion,
        vendor: pack.vendor,
        licence: pack.licence,
        commercialUse: pack.commercialUse,
        sha256: d.sha256,
        byteSize: d.bytes.byteLength,
        storageRef: d.ref,
        fileName: `${d.layer}.zip`,
        verification: verifyArPack(d.bytes, { layerId: d.layer, uvLayout: 'mediapipe_face_v1' }) as unknown as Record<string, unknown>,
        status: 'verified',
        derivedFrom: pack.id,
        verifiedAt: new Date(),
        createdBy: requestedBy,
      });
      const [row] = await tx.select().from(facePacks).where(eq(facePacks.id, id));
      await activatePack(tx, row!, requestedBy);
    }
  });
  await auditDetached(services, {
    action: 'platform.face_pack.install',
    outcome: 'success',
    actorType: 'system',
    targetType: 'face_pack',
    targetId: pack.id,
    metadata: { kind: pack.kind, target: pack.target, arLayers: derived.map((d) => d.layer) },
  });
  return { status: 'installed' };
}

// ── Built-in reference heads ────────────────────────────────────────────────────────────────────
/** Processes an installed built-in head into a renderable head with the installed anatomy. Costs money (law 15). */
export const processBuiltin = defineAction({
  ...platform,
  id: 'platform.face_builtin.process',
  method: 'POST',
  path: '/founder/face-builtin/{modelId}/process',
  summary: S('Processar um modelo 3D de referência', 'Process a reference 3D model', 'Procesar un modelo 3D de referencia'),
  permission: 'platform.face_pack.manage',
  audit: 'mutation',
  ai: 'never',
  spend: { meter: 'face3d.reconstruction' },
  successStatus: 202,
  input: z.object({ modelId: z.enum(BUILTIN_IDS) }),
  output: zReconstruction,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const face3d = requireFace3d(ctx.services);
    if (!face3d.engine) throw new AppError('face_engine_not_configured');
    const [installed] = await ctx.tx
      .select({ id: facePacks.id })
      .from(facePacks)
      .where(and(eq(facePacks.kind, 'builtin_head'), eq(facePacks.target, input.modelId), eq(facePacks.status, 'installed'), isNull(facePacks.deletedAt)))
      .limit(1);
    if (!installed) throw new AppError('builtin_not_installed', { details: { modelId: input.modelId } });
    const [active] = await ctx.tx
      .select({ id: faceReconstructions.id })
      .from(faceReconstructions)
      .where(and(sql`${faceReconstructions.organizationId} is null`, eq(faceReconstructions.source, input.modelId), inArray(faceReconstructions.state, ['queued', 'submitted', 'running', 'storing'])))
      .limit(1);
    if (active) throw new AppError('reconstruction_state', { details: { activeReconstructionId: active.id } });
    const id = newId();
    const [row] = await ctx.tx
      .insert(faceReconstructions)
      .values({ id, organizationId: null, clinicId: null, source: input.modelId, fidelity: 'reference', requestedBy: actor.userId })
      .returning();
    ctx.afterCommit(() => face3d.jobs.reconstructionRun({ reconstructionId: id, organizationId: null }));
    await ctx.audit({ action: 'platform.face_builtin.process', targetType: 'face_reconstruction', targetId: id, after: { source: input.modelId } });
    return reconstructionOut(row!, await installedAnatomySha(ctx.tx));
  },
});

export const face3dPlatformActions = [engineStatus, engineIntake, engineCancelAll, listPacks, getPack, verifyPack, installPack, retirePack, processBuiltin];
