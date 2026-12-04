import { createHash } from 'node:crypto';
import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { facePacks, newId, withContext } from '@af/db';
import { defineAction } from '../actions/define';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { LAYER_IDS } from '../face3d/views';
import { concatParts, PlatformObjectStore } from '../face3d/platform-store';
import { packOut, zPack } from './face3d-platform';
import { S, requireActor, zId, zIso } from './shared';

/**
 * Build 3B · resumable upload of a licensed pack by the Founder (anatomy up to 1 GB). Platform files have no
 * organisation, so they do not go through the clinic uploads: the same protocol (parts of a fixed size, each
 * with its SHA-256, resumable, 24 h to finish) on the platform side. The parts are staged in object storage,
 * then streamed in order into one envelope-encrypted stored object while the whole file is hashed.
 */
export const PACK_PART_SIZE = 8 * 1024 * 1024;
export const PACK_MAX_BYTES = 1024 * 1024 * 1024;
const UPLOAD_HOURS = 24;
const TAGS = ['founder', 'face3d'];
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: TAGS };
const zSha = () => z.string().regex(/^[0-9a-fA-F]{64}$/).transform((v) => v.toLowerCase());
const AR_LAYERS = LAYER_IDS.filter((l) => l !== 'skin' && l !== 'planned_points');

const stagingKey = (prefix: string, part: number) => `${prefix}/${String(part).padStart(5, '0')}`;

/** Which targets each kind accepts (the web AR textures are baked by the engine, never uploaded). */
export function validTarget(kind: 'anatomy' | 'builtin_head' | 'ar_layer', target: string): boolean {
  if (kind === 'anatomy') return target === 'anatomy';
  if (kind === 'builtin_head') return target === 'model_female' || target === 'model_male';
  const [layout, layer] = target.split(':');
  return layout === 'arkit_face_v1' && AR_LAYERS.includes(layer as (typeof AR_LAYERS)[number]);
}

export const startPackUpload = defineAction({
  ...platform,
  id: 'platform.face_pack.upload_start',
  method: 'POST',
  path: '/founder/face-packs/uploads',
  summary: S('Começar o envio de um pacote licenciado', 'Start uploading a licensed pack', 'Empezar a subir un paquete con licencia'),
  permission: 'platform.face_pack.manage',
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    kind: z.enum(['anatomy', 'builtin_head', 'ar_layer']),
    target: z.string().max(60),
    fileName: z.string().trim().min(1).max(200),
    byteSize: z.number().int().min(1).max(PACK_MAX_BYTES),
    sha256: zSha().optional(),
    /** For iOS AR textures, whose pack.json carries only an attribution: the licence as the vendor states it. */
    licence: z.object({ id: z.string().trim().min(1).max(120), attribution: z.string().trim().min(1).max(500), commercialUse: z.boolean() }).optional(),
  }),
  output: z.object({ pack: zPack, partSize: z.number().int(), partCount: z.number().int(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    if (!validTarget(input.kind, input.target)) throw new AppError('validation_failed', { details: { fields: { target: 'invalid' } } });
    if (input.kind === 'ar_layer' && !input.licence) throw new AppError('validation_failed', { details: { fields: { licence: 'required' } } });
    const id = newId();
    const partCount = Math.ceil(input.byteSize / PACK_PART_SIZE);
    const expiresAt = new Date(ctx.services.now().getTime() + UPLOAD_HOURS * 3_600_000);
    const [row] = await ctx.tx
      .insert(facePacks)
      .values({
        id,
        kind: input.kind,
        target: input.target,
        status: 'uploading',
        byteSize: input.byteSize,
        sha256: input.sha256 ?? null,
        fileName: input.fileName,
        licence: input.licence ?? {},
        commercialUse: false,
        uploadPartSize: PACK_PART_SIZE,
        uploadPartCount: partCount,
        stagingPrefix: `staging/face3d-packs/${id}`,
        uploadExpiresAt: expiresAt,
        createdBy: actor.userId,
      })
      .returning();
    await ctx.audit({ action: 'platform.face_pack.upload_start', targetType: 'face_pack', targetId: id, after: { kind: input.kind, target: input.target, byteSize: input.byteSize, fileName: input.fileName } });
    return { pack: packOut(row!), partSize: PACK_PART_SIZE, partCount, expiresAt: expiresAt.toISOString() };
  },
});

async function loadUploading(tx: Parameters<Parameters<typeof withContext>[2]>[0], packId: string, now: Date, lock: boolean) {
  const q = tx.select().from(facePacks).where(eq(facePacks.id, packId));
  const [row] = lock ? await q.for('update') : await q;
  if (!row || row.deletedAt) throw new AppError('not_found', { details: { resource: 'face_pack' } });
  if (row.status !== 'uploading') throw new AppError('face_pack_state', { details: { status: row.status } });
  if (!row.uploadExpiresAt || row.uploadExpiresAt <= now) throw new AppError('upload_expired');
  return row;
}

export const putPackPart = defineAction({
  ...platform,
  id: 'platform.face_pack.upload_part',
  method: 'PUT',
  path: '/founder/face-packs/{packId}/parts/{partNumber}',
  summary: S('Enviar uma parte de um pacote licenciado', 'Upload one part of a licensed pack', 'Subir una parte de un paquete con licencia'),
  permission: 'platform.face_pack.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  rawBody: { maxBytes: PACK_PART_SIZE, headers: { sha256: 'X-Content-SHA256' } },
  input: z.object({ packId: zId(), partNumber: z.coerce.number().int().min(1).max(10_000), sha256: zSha() }),
  output: z.object({ partNumber: z.number().int(), sha256: z.string(), received: z.number().int(), partCount: z.number().int() }),
  handler: async (ctx, input) => {
    const body = ctx.rawBody;
    if (!body || body.length === 0) throw new AppError('validation_failed', { details: { fields: { body: 'required' } } });
    const row = await loadUploading(ctx.tx, input.packId, ctx.services.now(), true);
    const count = row.uploadPartCount ?? 0;
    const size = row.uploadPartSize ?? PACK_PART_SIZE;
    if (input.partNumber > count) throw new AppError('validation_failed', { details: { fields: { partNumber: 'out_of_range' } } });
    const expected = input.partNumber < count ? size : row.byteSize - size * (count - 1);
    if (body.length !== expected) throw new AppError('validation_failed', { details: { fields: { body: 'wrong_size' }, expected, received: body.length } });
    const hash = createHash('sha256').update(body).digest('hex');
    if (hash !== input.sha256) throw new AppError('checksum_mismatch', { details: { partNumber: input.partNumber } });
    await ctx.services.storage.put(stagingKey(row.stagingPrefix as string, input.partNumber), body, { contentType: 'application/octet-stream' });
    const parts = [...row.uploadParts.filter((p) => p.partNumber !== input.partNumber), { partNumber: input.partNumber, sha256: hash, byteSize: body.length }].sort((a, b) => a.partNumber - b.partNumber);
    await ctx.tx.update(facePacks).set({ uploadParts: parts }).where(eq(facePacks.id, row.id));
    return { partNumber: input.partNumber, sha256: hash, received: parts.length, partCount: count };
  },
});

/** Resume: which parts the server already holds. */
export const getPackUpload = defineAction({
  ...platform,
  id: 'platform.face_pack.upload_get',
  method: 'GET',
  path: '/founder/face-packs/{packId}/upload',
  summary: S('Estado do envio de um pacote', 'Upload state of a pack', 'Estado de la subida de un paquete'),
  permission: 'platform.face_pack.manage',
  audit: 'none',
  ai: 'never',
  input: z.object({ packId: zId() }),
  output: z.object({ status: z.string(), partSize: z.number().int().nullable(), partCount: z.number().int().nullable(), receivedParts: z.array(z.object({ partNumber: z.number().int(), sha256: z.string() })), expiresAt: zIso().nullable() }),
  handler: async (ctx, input) => {
    const [row] = await ctx.tx.select().from(facePacks).where(eq(facePacks.id, input.packId));
    if (!row || row.deletedAt) throw new AppError('not_found', { details: { resource: 'face_pack' } });
    return {
      status: row.status,
      partSize: row.uploadPartSize,
      partCount: row.uploadPartCount,
      receivedParts: row.uploadParts.map((p) => ({ partNumber: p.partNumber, sha256: p.sha256 })),
      expiresAt: row.uploadExpiresAt ? row.uploadExpiresAt.toISOString() : null,
    };
  },
});

export const completePackUpload = defineAction({
  ...platform,
  id: 'platform.face_pack.upload_complete',
  method: 'POST',
  path: '/founder/face-packs/{packId}/complete',
  summary: S('Concluir o envio de um pacote licenciado', 'Complete the upload of a licensed pack', 'Completar la subida de un paquete con licencia'),
  permission: 'platform.face_pack.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ packId: zId() }),
  output: zPack,
  handler: async (ctx, input) => {
    const row = await loadUploading(ctx.tx, input.packId, ctx.services.now(), true);
    const count = row.uploadPartCount ?? 0;
    const missing = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !row.uploadParts.some((p) => p.partNumber === n));
    if (missing.length > 0) throw new AppError('validation_failed', { details: { fields: { parts: 'missing' }, missing: missing.slice(0, 50) } });
    const prefix = row.stagingPrefix as string;
    const store = new PlatformObjectStore(ctx.services);
    const stored = await store.putStream({
      organizationId: null,
      purpose: 'face3d_pack',
      name: row.fileName ?? `${row.target}.zip`,
      contentType: 'application/zip',
      source: concatParts((i) => ctx.services.storage.getBuffer(stagingKey(prefix, i + 1)), count),
      expectedSha256: row.sha256,
    });
    if (stored.byteSize !== row.byteSize) throw new AppError('checksum_mismatch', { details: { expectedBytes: row.byteSize, receivedBytes: stored.byteSize } });
    const [updated] = await ctx.tx
      .update(facePacks)
      .set({ status: 'uploaded', storageRef: stored.ref, sha256: stored.sha256, uploadParts: [], uploadExpiresAt: null })
      .where(eq(facePacks.id, row.id))
      .returning();
    ctx.afterCommit(async () => {
      for (let i = 1; i <= count; i++) await ctx.services.storage.deleteTransient(stagingKey(prefix, i));
    });
    await ctx.audit({ action: 'platform.face_pack.upload_complete', targetType: 'face_pack', targetId: row.id, after: { sha256: stored.sha256, byteSize: stored.byteSize } });
    return packOut(updated!);
  },
});

/** Abandoned uploads (past their 24 h) become failed and their staged parts are removed (worker, engine sync). */
export async function expirePackUploads(services: Services): Promise<number> {
  const expired = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .update(facePacks)
      .set({ status: 'failed', errorCode: 'upload_expired', uploadParts: [] })
      .where(and(eq(facePacks.status, 'uploading'), lt(facePacks.uploadExpiresAt, sql`now()`)))
      .returning({ prefix: facePacks.stagingPrefix, count: facePacks.uploadPartCount }),
  );
  for (const e of expired) {
    for (let i = 1; i <= (e.count ?? 0); i++) await services.storage.deleteTransient(stagingKey(e.prefix as string, i));
  }
  return expired.length;
}

export const facePackUploadActions = [startPackUpload, putPackPart, getPackUpload, completePackUpload];
