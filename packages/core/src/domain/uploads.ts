import { createHash } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { newId, storedObjects, uploadParts, uploads, withContext } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import type { ScopeTarget } from '../permissions/scope';
import { clinicalFileHooks, fileKind, type FileKind } from '../platform/file-kinds';
import { signFileUrl } from '../platform/signed-urls';
import { S, iso, requireActor, zId, zIso } from './shared';

/**
 * Resumable uploads, exactly the protocol of the iPhone/iPad app's UploadService
 * (apps/ios/Packages/Networking/Sources/Networking/Upload/UploadService.swift):
 *
 * 1. `POST /uploads` {kind, patientId, sessionId, contentType, byteSize, sha256, metadata}
 *    → {uploadId, partSize, partCount, expiresAt}
 * 2. `PUT /uploads/{uploadId}/parts/{partNumber}` (application/octet-stream body, header
 *    `X-Content-SHA256: <hex>` of that part) → {partNumber, etag, sha256}; re-sending a part
 *    replaces it.
 * 3. `GET /uploads/{uploadId}` → {uploadId, state: open|completed|expired, receivedParts}
 *    (used to resume after the app was killed).
 * 4. `POST /uploads/{uploadId}/complete` {parts} → {objectId, kind, byteSize}: verifies every
 *    part and the whole-file SHA-256, then the worker sniffs the content type, scans it with
 *    ClamAV, strips EXIF/GPS, builds AVIF/WebP derivatives and envelope-encrypts it. The file
 *    is served only after the scan passed.
 *
 * Errors: `upload_expired` (410), `checksum_mismatch` (400), `consent_required` (409),
 * `file_too_large` (413), `content_type_not_allowed` (415).
 */
export const PART_SIZE = 5 * 1024 * 1024;
export const UPLOAD_TTL_HOURS = 24;
export const PROCESS_JOB = 'media.process';
const TAGS = ['uploads'];

const zSha256 = () => z.string().regex(/^[0-9a-fA-F]{64}$/).transform((v) => v.toLowerCase());
const zReceipt = z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().max(200), sha256: z.string() });

const stagingKey = (prefix: string, part: number) => `${prefix}/${String(part).padStart(5, '0')}`;

function targetFor(ctx: Pick<ActionContext, 'tenant'>): ScopeTarget {
  const { orgId, clinicId } = ctx.tenant;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  return clinicId ? { kind: 'clinic', orgId, clinicId } : { kind: 'organization', orgId };
}

function requireKindPermission(ctx: ActionContext, kind: FileKind, which: 'upload' | 'read', target: ScopeTarget) {
  const key = which === 'upload' ? kind.uploadPermission : kind.readPermission;
  if (!ctx.perms?.can(key, target)) throw new AppError('permission_denied', { details: { permission: key } });
}

async function loadOwnUpload(ctx: ActionContext, uploadId: string, lock = false) {
  const actor = requireActor(ctx);
  const q = ctx.tx.select().from(uploads).where(and(eq(uploads.id, uploadId), isNull(uploads.deletedAt)));
  const [u] = lock ? await q.for('update') : await q;
  if (!u) throw new AppError('not_found', { details: { resource: 'upload' } });
  // Only the person who started an upload can continue it.
  if (u.userId !== actor.userId || u.organizationId !== ctx.tenant.orgId) throw new AppError('not_found', { details: { resource: 'upload' } });
  return u;
}

const isExpired = (u: typeof uploads.$inferSelect, now: Date) => u.state === 'expired' || ((u.state === 'open' || u.state === 'completing') && u.expiresAt <= now);

export const createUpload = defineAction({
  id: 'uploads.create',
  method: 'POST',
  path: '/uploads',
  summary: S('Iniciar o envio de um arquivo', 'Start uploading a file', 'Iniciar la subida de un archivo'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'files.upload.start',
  scope: (_i, ctx) => targetFor(ctx),
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    kind: z.string().max(60),
    patientId: zId().nullish(),
    sessionId: zId().nullish(),
    contentType: z.string().min(3).max(120),
    byteSize: z.number().int().min(1),
    sha256: zSha256(),
    metadata: z.record(z.string().max(60), z.string().max(500)).refine((m) => Object.keys(m).length <= 30, 'too_many_keys').default({}),
  }),
  output: z.object({ uploadId: zId(), partSize: z.number().int(), partCount: z.number().int(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const kind = fileKind(input.kind);
    if (!kind) throw new AppError('validation_failed', { details: { fields: { kind: 'unknown' } } });
    const target = targetFor(ctx);
    requireKindPermission(ctx, kind, 'upload', target);
    if (input.byteSize > kind.maxBytes) throw new AppError('file_too_large', { details: { maxBytes: kind.maxBytes } });
    const declared = input.contentType.toLowerCase().split(';')[0]!.trim();
    if (![...kind.contentTypes, ...(kind.declaredContentTypes ?? [])].includes(declared)) {
      throw new AppError('content_type_not_allowed', { details: { contentType: declared, allowed: [...kind.contentTypes, ...(kind.declaredContentTypes ?? [])] } });
    }
    const orgId = ctx.tenant.orgId!;
    const hooks = clinicalFileHooks();
    if (kind.requiresPatient && !input.patientId) throw new AppError('validation_failed', { details: { fields: { patientId: 'required' } } });
    if (input.patientId) {
      if (!(await hooks.patientInTenant(ctx.tx, orgId, input.patientId))) throw new AppError('not_found', { details: { resource: 'patient' } });
      if (kind.consentPurpose && !(await hooks.hasConsent(ctx.tx, orgId, input.patientId, kind.consentPurpose, ctx.services.now()))) {
        throw new AppError('consent_required', { details: { purpose: kind.consentPurpose } });
      }
    }
    const id = newId();
    const partCount = Math.max(1, Math.ceil(input.byteSize / PART_SIZE));
    const expiresAt = new Date(ctx.services.now().getTime() + UPLOAD_TTL_HOURS * 3_600_000);
    await ctx.tx.insert(uploads).values({
      id,
      organizationId: orgId,
      clinicId: ctx.tenant.clinicId,
      userId: actor.userId,
      kind: kind.kind,
      patientId: input.patientId ?? null,
      sessionId: input.sessionId ?? null,
      declaredContentType: declared,
      byteSize: input.byteSize,
      sha256: input.sha256,
      partSize: PART_SIZE,
      partCount,
      metadata: input.metadata,
      stagingPrefix: `staging/${orgId}/${id}`,
      expiresAt,
    });
    await ctx.audit({ action: 'uploads.create', targetType: 'upload', targetId: id, after: { kind: kind.kind, byteSize: input.byteSize, partCount, patientId: input.patientId ?? null } });
    return { uploadId: id, partSize: PART_SIZE, partCount, expiresAt: iso(expiresAt) };
  },
});

export const getUpload = defineAction({
  id: 'uploads.get',
  method: 'GET',
  path: '/uploads/{uploadId}',
  summary: S('Situação de um envio', 'Upload status', 'Estado de una subida'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'files.upload.start',
  scope: (_i, ctx) => targetFor(ctx),
  audit: 'none',
  ai: 'never',
  input: z.object({ uploadId: zId() }),
  output: z.object({ uploadId: zId(), state: z.enum(['open', 'completed', 'expired']), receivedParts: z.array(zReceipt) }),
  handler: async (ctx, input) => {
    const u = await loadOwnUpload(ctx, input.uploadId);
    const parts = await ctx.tx.select().from(uploadParts).where(and(eq(uploadParts.uploadId, u.id), isNull(uploadParts.deletedAt))).orderBy(asc(uploadParts.partNumber));
    const state: 'open' | 'completed' | 'expired' = u.state === 'completed' ? 'completed' : isExpired(u, ctx.services.now()) || u.state === 'failed' ? 'expired' : 'open';
    return { uploadId: u.id, state, receivedParts: parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag, sha256: p.sha256 })) };
  },
});

export const putUploadPart = defineAction({
  id: 'uploads.parts.put',
  method: 'PUT',
  path: '/uploads/{uploadId}/parts/{partNumber}',
  summary: S('Enviar uma parte de um arquivo', 'Upload one part of a file', 'Subir una parte de un archivo'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'files.upload.start',
  scope: (_i, ctx) => targetFor(ctx),
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  rawBody: { maxBytes: PART_SIZE, headers: { sha256: 'X-Content-SHA256' } },
  input: z.object({ uploadId: zId(), partNumber: z.coerce.number().int().min(1).max(10_000), sha256: zSha256() }),
  output: zReceipt,
  handler: async (ctx, input) => {
    const body = ctx.rawBody;
    if (!body || body.length === 0) throw new AppError('validation_failed', { details: { fields: { body: 'required' } } });
    const u = await loadOwnUpload(ctx, input.uploadId);
    if (u.state === 'completed') throw new AppError('invalid_state', { details: { state: 'completed' } });
    if (isExpired(u, ctx.services.now()) || u.state === 'failed') throw new AppError('upload_expired');
    if (input.partNumber > u.partCount) throw new AppError('validation_failed', { details: { fields: { partNumber: 'out_of_range' } } });
    const expectedSize = input.partNumber < u.partCount ? u.partSize : u.byteSize - u.partSize * (u.partCount - 1);
    if (body.length !== expectedSize) throw new AppError('validation_failed', { details: { fields: { body: 'wrong_size' }, expected: expectedSize, received: body.length } });
    const hash = createHash('sha256').update(body).digest('hex');
    if (hash !== input.sha256) throw new AppError('checksum_mismatch', { details: { partNumber: input.partNumber } });
    const { etag } = await ctx.services.storage.put(stagingKey(u.stagingPrefix, input.partNumber), body, { contentType: 'application/octet-stream' });
    await ctx.tx
      .insert(uploadParts)
      .values({ id: newId(), uploadId: u.id, organizationId: u.organizationId, partNumber: input.partNumber, byteSize: body.length, sha256: hash, etag })
      .onConflictDoUpdate({ target: [uploadParts.uploadId, uploadParts.partNumber], targetWhere: isNull(uploadParts.deletedAt), set: { byteSize: body.length, sha256: hash, etag } });
    return { partNumber: input.partNumber, etag, sha256: hash };
  },
});

export const completeUpload = defineAction({
  id: 'uploads.complete',
  method: 'POST',
  path: '/uploads/{uploadId}/complete',
  summary: S('Concluir o envio de um arquivo', 'Complete a file upload', 'Completar la subida de un archivo'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'files.upload.start',
  scope: (_i, ctx) => targetFor(ctx),
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ uploadId: zId(), parts: z.array(zReceipt).min(1).max(10_000) }),
  output: z.object({ objectId: zId(), kind: z.string(), byteSize: z.number().int() }),
  handler: async (ctx, input) => {
    let u = await loadOwnUpload(ctx, input.uploadId);
    if (u.state === 'completed' && u.objectId) return { objectId: u.objectId, kind: u.kind, byteSize: u.byteSize };
    if (isExpired(u, ctx.services.now()) || u.state === 'failed') throw new AppError('upload_expired');
    const parts = await ctx.tx.select().from(uploadParts).where(and(eq(uploadParts.uploadId, u.id), isNull(uploadParts.deletedAt))).orderBy(asc(uploadParts.partNumber));
    if (parts.length !== u.partCount) throw new AppError('validation_failed', { details: { fields: { parts: 'missing' }, received: parts.length, expected: u.partCount } });
    const byNumber = new Map(input.parts.map((p) => [p.partNumber, p]));
    for (const p of parts) {
      const r = byNumber.get(p.partNumber);
      if (!r || r.etag !== p.etag || r.sha256.toLowerCase() !== p.sha256) throw new AppError('checksum_mismatch', { details: { partNumber: p.partNumber } });
    }
    // Whole-file SHA-256 over the parts in order (before locking the row).
    const whole = createHash('sha256');
    for (const p of parts) {
      const stream = await ctx.services.storage.get(stagingKey(u.stagingPrefix, p.partNumber));
      for await (const chunk of stream) whole.update(chunk as Buffer);
    }
    if (whole.digest('hex') !== u.sha256) {
      // The upload cannot succeed any more: mark it failed (survives this request's rollback),
      // so the app starts a new upload (upload_expired) instead of retrying forever.
      const id = u.id;
      await withContext(ctx.services.db, { scope: 'system' }, (tx) => tx.update(uploads).set({ state: 'failed', failureCode: 'checksum_mismatch' }).where(eq(uploads.id, id)));
      throw new AppError('checksum_mismatch', { details: { whole: true } });
    }
    u = await loadOwnUpload(ctx, input.uploadId, true);
    if (u.state === 'completed' && u.objectId) return { objectId: u.objectId, kind: u.kind, byteSize: u.byteSize };
    if (u.state !== 'open') throw new AppError('upload_expired');
    const kind = fileKind(u.kind)!;
    const objectId = newId();
    await ctx.tx.insert(storedObjects).values({
      id: objectId,
      organizationId: u.organizationId,
      clinicId: u.clinicId,
      kind: u.kind,
      clinical: kind.clinical,
      status: 'processing',
      objectKey: `objects/${u.organizationId}/${u.kind}/${objectId}`,
      declaredContentType: u.declaredContentType,
      byteSize: u.byteSize,
      sha256: u.sha256,
      metadata: u.metadata,
      ownerType: u.sessionId ? 'session' : u.patientId ? 'patient' : null,
      ownerId: u.sessionId ?? u.patientId ?? null,
      patientId: u.patientId,
      uploadId: u.id,
    });
    await ctx.tx.update(uploads).set({ state: 'completed', objectId, completedAt: ctx.services.now() }).where(eq(uploads.id, u.id));
    await ctx.audit({ action: 'uploads.complete', targetType: 'stored_object', targetId: objectId, after: { uploadId: u.id, kind: u.kind, byteSize: u.byteSize } });
    ctx.afterCommit(async () => {
      await ctx.services.jobs.enqueue(PROCESS_JOB, { objectId });
    });
    return { objectId, kind: u.kind, byteSize: u.byteSize };
  },
});

const zVariant = z.string().regex(/^(original|w\d{2,4}\.(avif|webp))$/).default('original');

export const fileLink = defineAction({
  id: 'files.link.create',
  method: 'POST',
  path: '/files/{objectId}/link',
  summary: S('Gerar um link temporário para um arquivo', 'Create a temporary link to a file', 'Crear un enlace temporal a un archivo'),
  tags: ['files'],
  auth: 'session',
  tenant: 'organization',
  permission: 'files.link.create',
  scope: (_i, ctx) => targetFor(ctx),
  audit: 'read',
  ai: 'never',
  successStatus: 200,
  input: z.object({ objectId: zId(), variant: zVariant }),
  output: z.object({ url: z.string(), expiresAt: zIso(), status: z.enum(['processing', 'available', 'quarantined', 'rejected']), contentType: z.string().nullable() }),
  handler: async (ctx, input) => {
    const [o] = await ctx.tx.select().from(storedObjects).where(and(eq(storedObjects.id, input.objectId), isNull(storedObjects.deletedAt)));
    if (!o || o.organizationId !== ctx.tenant.orgId) throw new AppError('not_found', { details: { resource: 'file' } });
    const kind = fileKind(o.kind);
    if (!kind) throw new AppError('not_found', { details: { resource: 'file' } });
    requireKindPermission(ctx, kind, 'read', o.clinicId ? { kind: 'clinic', orgId: o.organizationId!, clinicId: o.clinicId } : { kind: 'organization', orgId: o.organizationId! });
    if (o.status === 'processing') throw new AppError('file_not_ready');
    if (o.status !== 'available') throw new AppError('file_rejected', { details: { status: o.status } });
    if (input.variant !== 'original' && !o.derivatives.some((d) => d.variant === input.variant)) throw new AppError('not_found', { details: { resource: 'variant' } });
    const signed = signFileUrl(ctx.services.config.secretKey, o.id, input.variant, ctx.services.now());
    await ctx.audit({ action: 'files.link.create', targetType: 'stored_object', targetId: o.id, metadata: { variant: input.variant, kind: o.kind } });
    const variant = o.derivatives.find((d) => d.variant === input.variant);
    return { url: signed.url, expiresAt: iso(signed.expiresAt), status: o.status, contentType: variant?.contentType ?? o.contentType };
  },
});

/** Signed URL helper for domain outputs (photos lists, passports…): null until the file is available. */
export function fileUrl(ctx: Pick<ActionContext, 'services'>, o: { id: string; status: string; derivatives: { variant: string }[] }, preferred: string[] = []) {
  if (o.status !== 'available') return null;
  const variant = preferred.find((v) => o.derivatives.some((d) => d.variant === v)) ?? 'original';
  const signed = signFileUrl(ctx.services.config.secretKey, o.id, variant, ctx.services.now());
  return { url: signed.url, expiresAt: iso(signed.expiresAt), variant };
}

export const uploadActions = [createUpload, getUpload, putUploadPart, completeUpload, fileLink];
