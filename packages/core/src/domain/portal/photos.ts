import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, newId, patientPhotos, portalPhotoShares, storedObjects } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { signFileUrl } from '../../platform/signed-urls';
import { PHOTO_ANGLES, PHOTO_EXPRESSIONS } from '../clinical/photos';
import { assertPatientAccess, loadPatient, ownScope } from '../clinical/shared';
import { S, iso, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { PORTAL_PERMS } from './permissions';
import { requirePatient } from './sessions';

/**
 * "Minha evolução": the standardized photos the clinic chose to show the patient in the portal.
 * A permitted person shares or unshares photos (unsharing is a restorable soft delete); the
 * patient sees only shared, available standardized photos, through short-lived signed URLs.
 */
const TAGS = ['portal', 'photos'];

// ── Clinic side ──────────────────────────────────────────────────────────────────────
export const sharedPhotos = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'portal.photos.shared',
  method: 'GET',
  path: '/patients/{patientId}/portal/photos',
  summary: S('Fotos mostradas ao paciente no portal', 'Photos shown to the patient in the portal', 'Fotos mostradas al paciente en el portal'),
  tags: TAGS,
  permission: PORTAL_PERMS.ACCESS_READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({ items: z.array(z.object({ photoId: zId(), sharedAt: zIso(), sharedBy: zId() })) }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PORTAL_PERMS.ACCESS_READ, p);
    const rows = await ctx.tx.select().from(portalPhotoShares).where(and(eq(portalPhotoShares.patientId, p.id), isNull(portalPhotoShares.deletedAt))).orderBy(desc(portalPhotoShares.sharedAt)).limit(500);
    return { items: rows.map((r) => ({ photoId: r.photoId, sharedAt: iso(r.sharedAt), sharedBy: r.sharedBy })) };
  },
});

export const sharePhotos = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'portal.photos.share',
  method: 'POST',
  path: '/patients/{patientId}/portal/photos/share',
  summary: S('Mostrar fotos ao paciente no portal', 'Show photos to the patient in the portal', 'Mostrar fotos al paciente en el portal'),
  tags: TAGS,
  permission: PORTAL_PERMS.PHOTO_SHARE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ patientId: zId(), photoIds: z.array(zId()).min(1).max(100) }),
  output: z.object({ shared: z.number().int(), alreadyShared: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PORTAL_PERMS.PHOTO_SHARE, p);
    const ids = [...new Set(input.photoIds)];
    const photos = await ctx.tx
      .select({ id: patientPhotos.id, kind: patientPhotos.kind })
      .from(patientPhotos)
      .where(and(eq(patientPhotos.patientId, p.id), inArray(patientPhotos.id, ids), isNull(patientPhotos.deletedAt)));
    if (photos.length !== ids.length) throw new AppError('not_found', { details: { resource: 'photo' } });
    // Only standardized photos go to the portal (clinical and incident photos stay in the record).
    if (photos.some((x) => x.kind !== 'standardized')) throw new AppError('validation_failed', { details: { fields: { photoIds: 'standardized_only' } } });
    const existing = await ctx.tx.select({ photoId: portalPhotoShares.photoId }).from(portalPhotoShares).where(and(inArray(portalPhotoShares.photoId, ids), isNull(portalPhotoShares.deletedAt)));
    const fresh = ids.filter((id) => !existing.some((e) => e.photoId === id));
    const now = ctx.services.now();
    if (fresh.length) {
      await ctx.tx.insert(portalPhotoShares).values(fresh.map((photoId) => ({ id: newId(), organizationId: p.organizationId, patientId: p.id, photoId, sharedBy: actor.userId, sharedAt: now })));
    }
    await ctx.audit({ action: 'portal.photos.share', targetType: 'patient', targetId: p.id, after: { photoIds: fresh }, metadata: { alreadyShared: ids.length - fresh.length } });
    return { shared: fresh.length, alreadyShared: ids.length - fresh.length };
  },
});

export const unsharePhoto = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'portal.photos.unshare',
  method: 'POST',
  path: '/patients/{patientId}/portal/photos/{photoId}/unshare',
  summary: S('Deixar de mostrar a foto no portal', 'Stop showing the photo in the portal', 'Dejar de mostrar la foto en el portal'),
  tags: TAGS,
  permission: PORTAL_PERMS.PHOTO_SHARE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ patientId: zId(), photoId: zId(), reason: zReason() }),
  output: z.object({ ok: z.literal(true) }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PORTAL_PERMS.PHOTO_SHARE, p);
    const rows = await ctx.tx
      .update(portalPhotoShares)
      .set({ deletedAt: ctx.services.now(), deletionReason: input.reason })
      .where(and(eq(portalPhotoShares.patientId, p.id), eq(portalPhotoShares.photoId, input.photoId), isNull(portalPhotoShares.deletedAt)))
      .returning({ id: portalPhotoShares.id });
    if (rows.length === 0) throw new AppError('not_found', { details: { resource: 'portal_photo_share' } });
    await ctx.audit({ action: 'portal.photos.unshare', targetType: 'portal_photo_share', targetId: rows[0]!.id, reason: input.reason, metadata: { patientId: p.id, photoId: input.photoId } });
    return { ok: true as const };
  },
});

export const restorePhotoShare = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'portal.photos.restore',
  method: 'POST',
  path: '/patients/{patientId}/portal/photos/{photoId}/restore',
  summary: S('Voltar a mostrar a foto no portal', 'Show the photo in the portal again', 'Volver a mostrar la foto en el portal'),
  tags: TAGS,
  permission: PORTAL_PERMS.PHOTO_SHARE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ patientId: zId(), photoId: zId() }),
  output: z.object({ ok: z.literal(true) }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PORTAL_PERMS.PHOTO_SHARE, p);
    const [active] = await ctx.tx.select({ id: portalPhotoShares.id }).from(portalPhotoShares).where(and(eq(portalPhotoShares.photoId, input.photoId), isNull(portalPhotoShares.deletedAt)));
    if (active) throw new AppError('already_exists', { details: { resource: 'portal_photo_share' } });
    const [last] = await ctx.tx
      .select()
      .from(portalPhotoShares)
      .where(and(eq(portalPhotoShares.patientId, p.id), eq(portalPhotoShares.photoId, input.photoId), sql`${portalPhotoShares.deletedAt} is not null`))
      .orderBy(desc(portalPhotoShares.deletedAt))
      .limit(1);
    if (!last) throw new AppError('not_found', { details: { resource: 'portal_photo_share' } });
    await ctx.tx.update(portalPhotoShares).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(portalPhotoShares.id, last.id));
    await ctx.audit({ action: 'portal.photos.restore', targetType: 'portal_photo_share', targetId: last.id, before: { deletedAt: iso(last.deletedAt!), reason: last.deletionReason }, after: { deletedAt: null }, metadata: { patientId: p.id, photoId: input.photoId } });
    return { ok: true as const };
  },
});

// ── Patient side ─────────────────────────────────────────────────────────────────────
const zPortalPhoto = z.object({
  id: zId(),
  takenAt: zIso(),
  angle: z.enum(PHOTO_ANGLES),
  expression: z.enum(PHOTO_EXPRESSIONS),
  url: z.string(),
  thumbnailUrl: z.string().nullable(),
  urlExpiresAt: zIso(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
});

function portalPhotoOut(ctx: ActionContext, r: { photo: typeof patientPhotos.$inferSelect; object: typeof storedObjects.$inferSelect }) {
  const now = ctx.services.now();
  const key = ctx.services.config.secretKey;
  const has = (v: string) => r.object.derivatives.some((d) => d.variant === v);
  const large = has('w1280.avif') ? 'w1280.avif' : has('w1280.webp') ? 'w1280.webp' : 'original';
  const thumb = has('w320.avif') ? 'w320.avif' : has('w320.webp') ? 'w320.webp' : null;
  const main = signFileUrl(key, r.object.id, large, now);
  // Relative URLs: the portal serves /v1 on its own origin.
  return {
    id: r.photo.id,
    takenAt: iso(r.photo.takenAt),
    angle: r.photo.angle,
    expression: r.photo.expression,
    url: main.url,
    thumbnailUrl: thumb ? signFileUrl(key, r.object.id, thumb, now).url : null,
    urlExpiresAt: iso(main.expiresAt),
    width: r.object.width,
    height: r.object.height,
  };
}

export const portalPhotos = defineAction({
  auth: 'patient',
  tenant: 'none',
  id: 'portal.photos.list',
  method: 'GET',
  path: '/portal/patients/{patientId}/photos',
  summary: S('Minha evolução: fotos', 'My progress: photos', 'Mi evolución: fotos'),
  tags: TAGS,
  permission: PORTAL_PERMS.SELF,
  audit: 'read',
  ai: 'never',
  input: z.object({ patientId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zPortalPhoto), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    requirePatient(ctx);
    const link = await enterPatientTenant(ctx, input.patientId);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ photo: patientPhotos, object: storedObjects })
      .from(portalPhotoShares)
      .innerJoin(patientPhotos, eq(patientPhotos.id, portalPhotoShares.photoId))
      .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
      .where(
        and(
          eq(portalPhotoShares.patientId, link.patientId),
          isNull(portalPhotoShares.deletedAt),
          isNull(patientPhotos.deletedAt),
          eq(patientPhotos.patientId, link.patientId),
          eq(patientPhotos.kind, 'standardized'),
          eq(storedObjects.status, 'available'),
          cursor ? sql`(${patientPhotos.takenAt}, ${patientPhotos.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(patientPhotos.takenAt), desc(patientPhotos.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((r) => portalPhotoOut(ctx, r)), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.photo.takenAt), last.photo.id]) : null };
  },
});

export const photoActions = [sharedPhotos, sharePhotos, unsharePhoto, restorePhotoShare, portalPhotos];
