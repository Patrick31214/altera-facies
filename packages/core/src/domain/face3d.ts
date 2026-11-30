import { and, desc, eq, isNull, lt, or, sql, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, facePacks, faceReconstructions, faceResultFiles, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { requireEntitlement } from '../entitlements/resolve';
import { L, registerMessages } from '../i18n/index';
import { AR_PLATFORM_LAYOUT } from '../face3d/ar-pack';
import { BUILTIN_IDS, FACE_SOURCES, LAYER_IDS, layerStatuses, requireFace3d, requireStorage, studioHeadView } from '../face3d/views';
import { S, iso, isoOrNull, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';

/**
 * Build 3B · 3D faces for clinics: the anatomy catalogue, the built-in reference heads, reconstructions
 * (status, signed result files, cancel, LGPD export, deletion requests by soft delete) and the AR layer packs the
 * iOS and web mirrors download. Reconstructions of patients are created through the patient endpoints.
 */

const TAGS = ['face3d'];

registerMessages({
  'errors.face_engine_not_configured': L('O motor 3D não está configurado neste servidor.', 'The 3D engine is not configured on this server.', 'El motor 3D no está configurado en este servidor.'),
  'errors.face_engine_unavailable': L('O motor 3D está indisponível no momento. Tente novamente em instantes.', 'The 3D engine is unavailable right now. Try again shortly.', 'El motor 3D no está disponible ahora. Inténtelo de nuevo en unos instantes.'),
  'errors.face_storage_unavailable': L('O armazenamento de arquivos 3D está indisponível.', '3D file storage is unavailable.', 'El almacenamiento de archivos 3D no está disponible.'),
  'errors.face_pack_invalid': L('O pacote não passou na verificação.', 'The pack failed verification.', 'El paquete no pasó la verificación.'),
  'errors.face_pack_licence': L('A licença do pacote precisa permitir uso comercial.', 'The pack licence must allow commercial use.', 'La licencia del paquete debe permitir uso comercial.'),
  'errors.face_pack_state': L('O pacote não está no estado necessário para esta ação.', 'The pack is not in the state this action needs.', 'El paquete no está en el estado necesario para esta acción.'),
  'errors.reconstruction_state': L('O rosto 3D não está no estado necessário para esta ação.', 'The 3D face is not in the state this action needs.', 'El rostro 3D no está en el estado necesario para esta acción.'),
  'errors.builtin_not_installed': L('O modelo 3D de referência ainda não foi instalado.', 'The reference 3D model is not installed yet.', 'El modelo 3D de referencia aún no está instalado.'),
});

export const zLayerId = z.enum(LAYER_IDS);
export const zLayerStatus = z.enum(['available', 'installed', 'not_installed', 'incompatible']);
const zSource = z.enum(FACE_SOURCES);
const zState = z.enum(['queued', 'submitted', 'running', 'storing', 'succeeded', 'failed', 'cancelled']);

export const zStudioHead = z.object({
  reconstructionId: zId(),
  source: zSource,
  fidelity: z.enum(['precise', 'estimated', 'reference']),
  accuracyMm: z.number().nullable(),
  capturedAt: zIso().nullable(),
  headUrl: z.string(),
  landmarksUrl: z.string().nullable(),
  measurementsUrl: z.string().nullable(),
  regionsUrl: z.string().nullable(),
  regionMapUrl: z.string().nullable(),
  anchorsUrl: z.string().nullable(),
  layers: z.array(z.object({ id: zLayerId, status: zLayerStatus, url: z.string().nullable() })),
  urlsExpireAt: zIso(),
});

export const zReconstruction = z.object({
  id: zId(),
  organizationId: zId().nullable(),
  clinicId: zId().nullable(),
  source: zSource,
  fidelity: z.enum(['precise', 'estimated', 'reference']).nullable(),
  state: zState,
  stage: z.string().nullable(),
  progress: z.number(),
  accuracyMm: z.number().nullable(),
  errorCode: z.string().nullable(),
  errorDetails: z.record(z.string(), z.unknown()).nullable(),
  cpuSeconds: z.number().nullable(),
  wallSeconds: z.number().nullable(),
  layers: z.array(z.object({ id: zLayerId, status: zLayerStatus })),
  /** The installed anatomy pack changed since this head was processed (re-process to get the new layers). */
  anatomyOutdated: z.boolean(),
  requestedBy: zId().nullable(),
  createdAt: zIso(),
  submittedAt: zIso().nullable(),
  startedAt: zIso().nullable(),
  finishedAt: zIso().nullable(),
  cancelRequestedAt: zIso().nullable(),
  deletedAt: zIso().nullable(),
  deletionReason: z.string().nullable(),
});

type ReconRow = typeof faceReconstructions.$inferSelect;

export async function installedAnatomySha(tx: Tx): Promise<string | null> {
  const [row] = await tx
    .select({ sha256: facePacks.sha256 })
    .from(facePacks)
    .where(and(eq(facePacks.kind, 'anatomy'), eq(facePacks.status, 'installed'), isNull(facePacks.deletedAt)))
    .limit(1);
  return row?.sha256 ?? null;
}

export function reconstructionOut(r: ReconRow, installedSha: string | null): z.input<typeof zReconstruction> {
  return {
    id: r.id,
    organizationId: r.organizationId,
    clinicId: r.clinicId,
    source: r.source,
    fidelity: r.fidelity ?? null,
    state: r.state,
    stage: r.stage,
    progress: r.progress,
    accuracyMm: r.accuracyMm === null ? null : Number(r.accuracyMm),
    errorCode: r.errorCode,
    errorDetails: r.errorDetails ?? null,
    cpuSeconds: r.cpuSeconds === null ? null : Number(r.cpuSeconds),
    wallSeconds: r.wallSeconds === null ? null : Number(r.wallSeconds),
    layers: layerStatuses(r.layerStatus).map(({ id, status }) => ({ id, status })),
    anatomyOutdated: r.state === 'succeeded' && (r.anatomyPackSha256 ?? null) !== installedSha,
    requestedBy: r.requestedBy,
    createdAt: iso(r.createdAt),
    submittedAt: isoOrNull(r.submittedAt),
    startedAt: isoOrNull(r.startedAt),
    finishedAt: isoOrNull(r.finishedAt),
    cancelRequestedAt: isoOrNull(r.cancelRequestedAt),
    deletedAt: isoOrNull(r.deletedAt),
    deletionReason: r.deletionReason,
  };
}

/**
 * Record-level check (law 4): the row must be in the caller's clinic, and a person holding the permission only
 * over their own records sees only the reconstructions they requested.
 */
export function assertReconAccess(ctx: ActionContext, permission: string, row: ReconRow): void {
  requireActor(ctx);
  if (row.organizationId === null) {
    if (!ctx.perms?.holdsAnywhere('face3d.builtin.read')) throw new AppError('not_found', { details: { resource: 'reconstruction' } });
    return;
  }
  if (row.organizationId !== ctx.tenant.orgId || (ctx.tenant.clinicId && row.clinicId !== ctx.tenant.clinicId)) {
    throw new AppError('not_found', { details: { resource: 'reconstruction' } });
  }
  const allowed = ctx.perms?.can(permission, { kind: 'own', orgId: row.organizationId, clinicId: row.clinicId, ownerUserId: row.requestedBy ?? '' }) ?? false;
  if (!allowed) throw new AppError('not_found', { details: { resource: 'reconstruction' } });
}

export async function loadRecon(ctx: ActionContext, id: string, opts: { includeDeleted?: boolean } = {}): Promise<ReconRow> {
  const [row] = await ctx.tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, id)).limit(1);
  if (!row || (row.deletedAt && !opts.includeDeleted)) throw new AppError('not_found', { details: { resource: 'reconstruction' } });
  return row;
}

/** The scope the executor pre-checks for clinic records: own records of the caller in the selected unit. */
const ownInClinic = (_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) => ({
  kind: 'own' as const,
  orgId: ctx.tenant.orgId as string,
  clinicId: ctx.tenant.clinicId,
  ownerUserId: ctx.actor?.userId ?? '',
});

const clinic = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS, scope: ownInClinic };
/** Unit-level permissions (not grantable as own): the selected unit. */
const inClinic = (_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) => ({
  kind: 'clinic' as const,
  orgId: ctx.tenant.orgId as string,
  clinicId: ctx.tenant.clinicId as string,
});
/** Optional tenant: own records in the selected organisation, or the platform for the Founder console. */
const ownOrPlatform = (_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) =>
  ctx.tenant.orgId
    ? { kind: 'own' as const, orgId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' }
    : { kind: 'platform' as const };

// ── Anatomy layers (catalogue for the Studio) ──────────────────────────────────────────────────
export const listLayers = defineAction({
  auth: 'session',
  tenant: 'optional',
  tags: TAGS,
  id: 'face3d.layer.list',
  method: 'GET',
  path: '/anatomy/layers',
  summary: S('Camadas anatômicas disponíveis', 'Available anatomy layers', 'Capas anatómicas disponibles'),
  permission: 'face3d.builtin.read',
  scope: ownOrPlatform,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({ id: zLayerId, status: zLayerStatus })),
    pack: z.object({ packKey: z.string().nullable(), packVersion: z.string().nullable(), vendor: z.string().nullable(), attribution: z.string().nullable(), installedAt: zIso().nullable() }).nullable(),
  }),
  handler: async (ctx) => {
    const [pack] = await ctx.tx
      .select()
      .from(facePacks)
      .where(and(eq(facePacks.kind, 'anatomy'), eq(facePacks.status, 'installed'), isNull(facePacks.deletedAt)))
      .limit(1);
    const layers = ((pack?.verification as { layers?: string[] } | null)?.layers ?? []).filter((l): l is string => typeof l === 'string');
    return {
      items: layerStatuses(Object.fromEntries(layers.map((l) => [l, 'installed']))),
      pack: pack
        ? {
            packKey: pack.packKey,
            packVersion: pack.packVersion,
            vendor: pack.vendor,
            attribution: typeof pack.licence.attribution === 'string' ? pack.licence.attribution : null,
            installedAt: isoOrNull(pack.installedAt),
          }
        : null,
    };
  },
});

// ── AR layer packs (iOS and web mirrors) ───────────────────────────────────────────────────────
/** Exactly the iOS app's `API.Mirror.LayerPacks` (contracts §8): GET /anatomy/layer-packs?platform=ios_arkit_face → [LayerPackInfo]. */
export const listLayerPacks = defineAction({
  ...clinic,
  id: 'anatomy.layer_packs.list',
  method: 'GET',
  path: '/anatomy/layer-packs',
  summary: S('Pacotes de camadas para o espelho AR', 'Layer packs for the AR mirror', 'Paquetes de capas para el espejo AR'),
  permission: 'face3d.ar_mirror.use',
  audit: 'none',
  ai: 'read',
  input: z.object({ platform: z.enum(['ios_arkit_face', 'web_mediapipe_face']).default('ios_arkit_face') }),
  output: z.array(
    z.object({
      layerId: zLayerId,
      status: z.enum(['installed', 'not_installed']),
      version: z.string().nullable().optional(),
      downloadURL: z.string().nullable().optional(),
      sha256: z.string().nullable().optional(),
      byteSize: z.number().int().nullable().optional(),
      licence: z.string().nullable().optional(),
    }),
  ),
  handler: async (ctx, input) => {
    await requireEntitlement(ctx.tx, ctx.tenant.orgId as string, 'module.ar_live');
    const layout = AR_PLATFORM_LAYOUT[input.platform];
    const rows = await ctx.tx
      .select()
      .from(facePacks)
      .where(and(eq(facePacks.kind, 'ar_layer'), eq(facePacks.status, 'installed'), isNull(facePacks.deletedAt), sql`${facePacks.target} like ${`${layout}:%`}`));
    const byLayer = new Map(rows.map((r) => [r.target.split(':')[1], r]));
    const storage = rows.length > 0 ? requireStorage(requireFace3d(ctx.services)) : null;
    const ttl = ctx.services.face3d?.urlTtlSeconds ?? 600;
    return Promise.all(
      LAYER_IDS.map(async (layerId) => {
        const row = byLayer.get(layerId);
        if (!row || !storage) return { layerId, status: 'not_installed' as const };
        const signed = await storage.signedUrl(row.storageRef, { ttlSeconds: ttl, contentType: 'application/zip', downloadName: `${layerId}.zip` });
        return {
          layerId,
          status: 'installed' as const,
          version: row.packVersion,
          downloadURL: signed.url,
          sha256: row.sha256,
          byteSize: row.byteSize,
          licence: typeof row.licence.attribution === 'string' ? row.licence.attribution : (row.licence.id as string | undefined) ?? null,
        };
      }),
    );
  },
});

// ── Built-in reference heads ───────────────────────────────────────────────────────────────────
export const listBuiltinModels = defineAction({
  auth: 'session',
  tenant: 'optional',
  tags: TAGS,
  id: 'face3d.builtin.list',
  method: 'GET',
  path: '/face3d/builtin-models',
  summary: S('Modelos 3D de referência (feminino e masculino)', 'Reference 3D models (female and male)', 'Modelos 3D de referencia (femenino y masculino)'),
  permission: 'face3d.builtin.read',
  scope: ownOrPlatform,
  audit: 'none',
  ai: 'read',
  input: z.object({ include: z.enum(['head', 'none']).default('head') }),
  output: z.object({
    items: z.array(
      z.object({
        id: z.enum(BUILTIN_IDS),
        status: z.enum(['ready', 'processing', 'failed', 'not_installed']),
        reconstruction: zReconstruction.nullable(),
        head: zStudioHead.nullable(),
      }),
    ),
  }),
  handler: async (ctx, input) => {
    if (ctx.tenant.orgId) await requireEntitlement(ctx.tx, ctx.tenant.orgId, 'module.studio_3d');
    const installed = await ctx.tx
      .select({ target: facePacks.target })
      .from(facePacks)
      .where(and(eq(facePacks.kind, 'builtin_head'), eq(facePacks.status, 'installed'), isNull(facePacks.deletedAt)));
    const installedSet = new Set(installed.map((r) => r.target));
    const recons = await ctx.tx
      .select()
      .from(faceReconstructions)
      .where(and(sql`${faceReconstructions.organizationId} is null`, inArray(faceReconstructions.source, [...BUILTIN_IDS]), isNull(faceReconstructions.deletedAt)))
      .orderBy(desc(faceReconstructions.createdAt))
      .limit(20);
    const sha = await installedAnatomySha(ctx.tx);
    const items = await Promise.all(
      BUILTIN_IDS.map(async (id) => {
        if (!installedSet.has(id)) return { id, status: 'not_installed' as const, reconstruction: null, head: null };
        const ready = recons.find((r) => r.source === id && r.state === 'succeeded');
        const latest = recons.find((r) => r.source === id);
        if (ready) {
          const head = input.include === 'head' && ctx.services.face3d?.storage ? await studioHeadView(ctx.tx, ctx.services.face3d, ready) : null;
          return { id, status: 'ready' as const, reconstruction: reconstructionOut(ready, sha), head };
        }
        if (latest && ['queued', 'submitted', 'running', 'storing'].includes(latest.state)) {
          return { id, status: 'processing' as const, reconstruction: reconstructionOut(latest, sha), head: null };
        }
        return { id, status: latest?.state === 'failed' ? ('failed' as const) : ('processing' as const), reconstruction: latest ? reconstructionOut(latest, sha) : null, head: null };
      }),
    );
    return { items };
  },
});

// ── Reconstructions ────────────────────────────────────────────────────────────────────────────
export const getReconstruction = defineAction({
  ...clinic,
  id: 'face3d.reconstruction.get',
  method: 'GET',
  path: '/face3d/reconstructions/{reconstructionId}',
  summary: S('Rosto 3D: estado, medidas e arquivos', '3D face: state, measurements and files', 'Rostro 3D: estado, medidas y archivos'),
  permission: 'face3d.reconstruction.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ reconstructionId: zId(), include: z.enum(['head', 'none']).default('none') }),
  output: zReconstruction.extend({ head: zStudioHead.nullable(), summary: z.record(z.string(), z.unknown()).nullable() }),
  handler: async (ctx, input) => {
    const row = await loadRecon(ctx, input.reconstructionId);
    assertReconAccess(ctx, 'face3d.reconstruction.read', row);
    const sha = await installedAnatomySha(ctx.tx);
    const done = row.state === 'succeeded';
    // The 3D viewer is a plan module; the data itself stays readable and exportable whatever the plan (LGPD).
    if (done && input.include === 'head') await requireEntitlement(ctx.tx, ctx.tenant.orgId as string, 'module.studio_3d');
    const head = done && input.include === 'head' ? await studioHeadView(ctx.tx, requireFace3d(ctx.services), row) : null;
    const summary = done && row.summaryCt ? (JSON.parse(await ctx.services.crypto.decrypt(row.summaryCt, `face_reconstructions.summary_ct:${row.id}`)) as Record<string, unknown>) : null;
    await ctx.audit({ action: 'face3d.reconstruction.get', targetType: 'face_reconstruction', targetId: row.id, metadata: { include: input.include } });
    return { ...reconstructionOut(row, sha), head, summary };
  },
});

export const listReconstructions = defineAction({
  ...clinic,
  id: 'face3d.reconstruction.list',
  method: 'GET',
  path: '/face3d/reconstructions',
  summary: S('Rostos 3D da unidade', '3D faces of the unit', 'Rostros 3D de la unidad'),
  permission: 'face3d.reconstruction.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, state: zState.optional(), source: zSource.optional(), deleted: z.enum(['only', 'exclude']).default('exclude') }),
  output: pageOutput(zReconstruction),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const orgId = ctx.tenant.orgId as string;
    const clinicId = ctx.tenant.clinicId as string;
    // Own-only holders list only what they requested (one query, no N+1).
    const wide = ctx.perms?.can('face3d.reconstruction.read', { kind: 'clinic', orgId, clinicId }) ?? false;
    const rows = await ctx.tx
      .select()
      .from(faceReconstructions)
      .where(
        and(
          eq(faceReconstructions.organizationId, orgId),
          eq(faceReconstructions.clinicId, clinicId),
          wide ? undefined : eq(faceReconstructions.requestedBy, actor.userId),
          input.deleted === 'only' ? sql`${faceReconstructions.deletedAt} is not null` : isNull(faceReconstructions.deletedAt),
          input.state ? eq(faceReconstructions.state, input.state) : undefined,
          input.source ? eq(faceReconstructions.source, input.source) : undefined,
          cursor
            ? or(
                lt(faceReconstructions.createdAt, new Date(String(cursor[0]))),
                and(eq(faceReconstructions.createdAt, new Date(String(cursor[0]))), lt(faceReconstructions.id, String(cursor[1]))),
              )
            : undefined,
        ),
      )
      .orderBy(desc(faceReconstructions.createdAt), desc(faceReconstructions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const sha = await installedAnatomySha(ctx.tx);
    return {
      items: page.map((r) => reconstructionOut(r, sha)),
      nextCursor: rows.length > limit && last ? encodeCursor([last.createdAt.toISOString(), last.id]) : null,
    };
  },
});

export const cancelReconstruction = defineAction({
  ...clinic,
  id: 'face3d.reconstruction.cancel',
  method: 'POST',
  path: '/face3d/reconstructions/{reconstructionId}/cancel',
  summary: S('Cancelar o processamento de um rosto 3D', 'Cancel the processing of a 3D face', 'Cancelar el procesamiento de un rostro 3D'),
  permission: 'face3d.reconstruction.cancel',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ reconstructionId: zId() }),
  output: zReconstruction,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const row = await loadRecon(ctx, input.reconstructionId);
    assertReconAccess(ctx, 'face3d.reconstruction.cancel', row);
    if (!['queued', 'submitted', 'running'].includes(row.state)) throw new AppError('reconstruction_state', { details: { state: row.state } });
    const [updated] = await ctx.tx
      .update(faceReconstructions)
      .set({ cancelRequestedAt: new Date(), cancelRequestedBy: actor.userId, ...(row.engineJobId ? {} : { state: 'cancelled', finishedAt: new Date() }) })
      .where(eq(faceReconstructions.id, row.id))
      .returning();
    // The worker following the job sees the request and cancels at the engine; tell the engine now as well.
    const engine = ctx.services.face3d?.engine;
    if (engine && row.engineJobId) {
      const jobId = row.engineJobId;
      ctx.afterCommit(async () => void (await engine.cancel(jobId, row.organizationId as string).catch(() => undefined)));
    }
    await ctx.audit({ action: 'face3d.reconstruction.cancel', targetType: 'face_reconstruction', targetId: row.id, before: { state: row.state }, after: { state: updated!.state, cancelRequested: true } });
    return reconstructionOut(updated!, await installedAnatomySha(ctx.tx));
  },
});

/** Deletion requests (LGPD) are soft deletes: the record and its files are hidden and can be restored (law 3). */
export const deleteReconstruction = defineAction({
  ...clinic,
  id: 'face3d.reconstruction.delete',
  method: 'POST',
  path: '/face3d/reconstructions/{reconstructionId}/delete',
  summary: S('Excluir um rosto 3D (restaurável)', 'Delete a 3D face (restorable)', 'Eliminar un rostro 3D (restaurable)'),
  permission: 'face3d.reconstruction.delete',
  scope: inClinic,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ reconstructionId: zId(), reason: zReason() }),
  output: zReconstruction,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const row = await loadRecon(ctx, input.reconstructionId);
    assertReconAccess(ctx, 'face3d.reconstruction.delete', row);
    if (['queued', 'submitted', 'running', 'storing'].includes(row.state)) throw new AppError('reconstruction_state', { details: { state: row.state } });
    const now = new Date();
    const [updated] = await ctx.tx
      .update(faceReconstructions)
      .set({ deletedAt: now, deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(faceReconstructions.id, row.id))
      .returning();
    await ctx.tx
      .update(faceResultFiles)
      .set({ deletedAt: now, deletedBy: actor.userId, deletionReason: input.reason })
      .where(and(eq(faceResultFiles.reconstructionId, row.id), isNull(faceResultFiles.deletedAt)));
    await ctx.audit({ action: 'face3d.reconstruction.delete', targetType: 'face_reconstruction', targetId: row.id, reason: input.reason, before: { deletedAt: null }, after: { deletedAt: iso(now) } });
    return reconstructionOut(updated!, await installedAnatomySha(ctx.tx));
  },
});

export const restoreReconstruction = defineAction({
  ...clinic,
  id: 'face3d.reconstruction.restore',
  method: 'POST',
  path: '/face3d/reconstructions/{reconstructionId}/restore',
  summary: S('Restaurar um rosto 3D excluído', 'Restore a deleted 3D face', 'Restaurar un rostro 3D eliminado'),
  permission: 'face3d.reconstruction.delete',
  scope: inClinic,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ reconstructionId: zId() }),
  output: zReconstruction,
  handler: async (ctx, input) => {
    const row = await loadRecon(ctx, input.reconstructionId, { includeDeleted: true });
    assertReconAccess(ctx, 'face3d.reconstruction.delete', row);
    if (!row.deletedAt) throw new AppError('reconstruction_state', { details: { deleted: false } });
    const deletedAt = row.deletedAt;
    const [updated] = await ctx.tx.update(faceReconstructions).set({ deletedAt: null }).where(eq(faceReconstructions.id, row.id)).returning();
    // Restores the files deleted together with it (same instant), not files deleted on their own before.
    await ctx.tx
      .update(faceResultFiles)
      .set({ deletedAt: null })
      .where(and(eq(faceResultFiles.reconstructionId, row.id), eq(faceResultFiles.deletedAt, deletedAt)));
    await ctx.audit({ action: 'face3d.reconstruction.restore', targetType: 'face_reconstruction', targetId: row.id, before: { deletedAt: iso(deletedAt) }, after: { deletedAt: null } });
    return reconstructionOut(updated!, await installedAnatomySha(ctx.tx));
  },
});

/** LGPD data export: every file of the reconstruction (signed URLs) and the decrypted measurement summary. */
export const exportReconstruction = defineAction({
  ...clinic,
  id: 'face3d.reconstruction.export',
  method: 'POST',
  path: '/face3d/reconstructions/{reconstructionId}/export',
  summary: S('Exportar os dados de um rosto 3D (LGPD)', 'Export the data of a 3D face (data protection)', 'Exportar los datos de un rostro 3D (protección de datos)'),
  permission: 'face3d.reconstruction.export',
  scope: inClinic,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ reconstructionId: zId() }),
  output: z.object({
    reconstruction: zReconstruction,
    summary: z.record(z.string(), z.unknown()).nullable(),
    files: z.array(z.object({ name: z.string(), contentType: z.string(), byteSize: z.number().int(), sha256: z.string(), url: z.string(), expiresAt: zIso() })),
  }),
  handler: async (ctx, input) => {
    const row = await loadRecon(ctx, input.reconstructionId);
    assertReconAccess(ctx, 'face3d.reconstruction.export', row);
    const face3d = requireFace3d(ctx.services);
    const storage = requireStorage(face3d);
    const files = await ctx.tx
      .select()
      .from(faceResultFiles)
      .where(and(eq(faceResultFiles.reconstructionId, row.id), isNull(faceResultFiles.deletedAt)))
      .orderBy(faceResultFiles.name);
    const out = await Promise.all(
      files.map(async (f) => {
        const s = await storage.signedUrl(f.storageRef, { ttlSeconds: face3d.urlTtlSeconds, contentType: f.contentType, downloadName: f.name.replace('/', '_') });
        return { name: f.name, contentType: f.contentType, byteSize: f.byteSize, sha256: f.sha256, url: s.url, expiresAt: iso(s.expiresAt) };
      }),
    );
    const summary = row.summaryCt ? (JSON.parse(await ctx.services.crypto.decrypt(row.summaryCt, `face_reconstructions.summary_ct:${row.id}`)) as Record<string, unknown>) : null;
    await ctx.audit({ action: 'face3d.reconstruction.export', targetType: 'face_reconstruction', targetId: row.id, metadata: { files: out.length } });
    return { reconstruction: reconstructionOut(row, await installedAnatomySha(ctx.tx)), summary, files: out };
  },
});

export const face3dActions = [
  listLayers,
  listLayerPacks,
  listBuiltinModels,
  getReconstruction,
  listReconstructions,
  cancelReconstruction,
  deleteReconstruction,
  restoreReconstruction,
  exportReconstruction,
];
