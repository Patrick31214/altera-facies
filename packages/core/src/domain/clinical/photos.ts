import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, newId, patientPhotos, patients, storedObjects, treatmentSessions } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { signFileUrl } from '../../platform/signed-urls';
import { S, iso, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { hasConsent, patientDisplayName } from './patients';
import { assertPatientAccess, clinicOf, loadPatient, orgOf, ownPatientSql, ownScope, unitScope, wide } from './shared';
import { clinicTimeZone, localDate } from './stock';

/**
 * Standardized photos (front, 45° left and right, profiles, expressions) with consent, and
 * before/after comparisons. Files go through the upload pipeline (EXIF/GPS removed, AVIF/WebP
 * derivatives, envelope encryption, ClamAV); lists return short-lived signed URLs.
 */
const TAGS = ['photos', 'patients'];
export const PHOTO_ANGLES = ['front', 'left_45', 'right_45', 'left_profile', 'right_profile', 'top', 'bottom', 'other'] as const;
export const PHOTO_EXPRESSIONS = ['neutral', 'smile', 'frown', 'raised_brows', 'eyes_closed', 'pucker', 'squint', 'other'] as const;

/** The guided capture sequence shown in the camera (angle × expression). */
export const STANDARD_SEQUENCE: readonly { angle: (typeof PHOTO_ANGLES)[number]; expression: (typeof PHOTO_EXPRESSIONS)[number] }[] = [
  { angle: 'front', expression: 'neutral' },
  { angle: 'left_45', expression: 'neutral' },
  { angle: 'right_45', expression: 'neutral' },
  { angle: 'left_profile', expression: 'neutral' },
  { angle: 'right_profile', expression: 'neutral' },
  { angle: 'front', expression: 'smile' },
  { angle: 'front', expression: 'frown' },
  { angle: 'front', expression: 'raised_brows' },
  { angle: 'front', expression: 'eyes_closed' },
  { angle: 'front', expression: 'pucker' },
];

/** The iPhone app's PatientPhoto (plus the extra fields the web uses). */
export const zPhoto = z.object({
  id: zId(),
  sessionId: zId().nullable(),
  takenAt: zIso(),
  angle: z.enum(PHOTO_ANGLES),
  url: z.string(),
  urlExpiresAt: zIso(),
  expression: z.enum(PHOTO_EXPRESSIONS),
  kind: z.enum(['standardized', 'clinical', 'incident', 'document']),
  status: z.enum(['processing', 'available', 'quarantined', 'rejected']),
  thumbnailUrl: z.string().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  /** Archived photos (listed with `archived=true`) keep their reason; they can always be restored. */
  archivedAt: zIso().nullable(),
  archiveReason: z.string().nullable(),
});

type Row = { photo: typeof patientPhotos.$inferSelect; object: typeof storedObjects.$inferSelect };

/** Absolute so the iPhone app can download it; the same origin serves /v1 for the web. */
function photoOut(ctx: Pick<ActionContext, 'services'>, r: Row) {
  const base = ctx.services.config.appUrl.replace(/\/$/, '');
  const now = ctx.services.now();
  const has = (v: string) => r.object.derivatives.some((d) => d.variant === v);
  const original = signFileUrl(ctx.services.config.secretKey, r.object.id, 'original', now);
  const thumbVariant = has('w320.avif') ? 'w320.avif' : has('w320.webp') ? 'w320.webp' : null;
  return {
    id: r.photo.id,
    sessionId: r.photo.sessionId,
    takenAt: iso(r.photo.takenAt),
    angle: r.photo.angle,
    url: `${base}${original.url}`,
    urlExpiresAt: iso(original.expiresAt),
    expression: r.photo.expression,
    kind: r.photo.kind,
    status: r.object.status,
    thumbnailUrl: thumbVariant ? `${base}${signFileUrl(ctx.services.config.secretKey, r.object.id, thumbVariant, now).url}` : null,
    width: r.object.width,
    height: r.object.height,
    archivedAt: r.photo.deletedAt ? iso(r.photo.deletedAt) : null,
    archiveReason: r.photo.deletedAt ? r.photo.deletionReason : null,
  };
}

export const listPhotos = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'patients.photos.list',
  method: 'GET',
  path: '/patients/{patientId}/photos',
  summary: S('Fotos do paciente', 'Patient photos', 'Fotos del paciente'),
  tags: TAGS,
  permission: 'patients.photo.read',
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  input: z.object({
    patientId: zId(),
    ...zPageInput,
    kind: z.enum(['standardized', 'clinical', 'incident', 'document']).optional(),
    sessionId: zId().optional(),
    angle: z.enum(PHOTO_ANGLES).optional(),
    /** Photos still being scanned are included (without a usable URL) only when asked. */
    includeProcessing: z.coerce.boolean().optional(),
    /** `true`: only the archived photos (to restore them). */
    archived: z.enum(['true', 'false']).optional(),
  }),
  output: z.object({ items: z.array(zPhoto), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, 'patients.photo.read', p);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ photo: patientPhotos, object: storedObjects })
      .from(patientPhotos)
      .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
      .where(
        and(
          eq(patientPhotos.patientId, p.id),
          input.archived === 'true' ? isNotNull(patientPhotos.deletedAt) : isNull(patientPhotos.deletedAt),
          input.includeProcessing ? sql`${storedObjects.status} in ('processing', 'available')` : eq(storedObjects.status, 'available'),
          input.kind ? eq(patientPhotos.kind, input.kind) : undefined,
          input.sessionId ? eq(patientPhotos.sessionId, input.sessionId) : undefined,
          input.angle ? eq(patientPhotos.angle, input.angle) : undefined,
          cursor ? sql`(${patientPhotos.takenAt}, ${patientPhotos.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(patientPhotos.takenAt), desc(patientPhotos.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((r) => photoOut(ctx, r)), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.photo.takenAt), last.photo.id]) : null };
  },
});

export const createPhoto = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'patients.photos.create',
  method: 'POST',
  path: '/patients/{patientId}/photos',
  summary: S('Registrar foto padronizada', 'Record a standardized photo', 'Registrar foto estandarizada'),
  tags: TAGS,
  permission: 'patients.photo.create',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    patientId: zId(),
    objectId: zId(),
    angle: z.enum(PHOTO_ANGLES),
    expression: z.enum(PHOTO_EXPRESSIONS).default('neutral'),
    kind: z.enum(['standardized', 'clinical', 'incident', 'document']).default('standardized'),
    sessionId: zId().nullish(),
    takenAt: zIso().optional(),
    capture: z.object({ device: z.string().max(120).optional(), guide: z.boolean().optional(), lighting: z.string().max(60).optional(), distanceCm: z.number().min(10).max(500).optional() }).default({}),
  }),
  output: zPhoto,
  handler: async (ctx, input) => {
    requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    const [o] = await ctx.tx.select().from(storedObjects).where(and(eq(storedObjects.id, input.objectId), eq(storedObjects.organizationId, orgOf(ctx)), isNull(storedObjects.deletedAt)));
    if (!o || !['patient_photo', 'incident_photo', 'clinical_document'].includes(o.kind)) throw new AppError('not_found', { details: { resource: 'file' } });
    if (o.patientId !== p.id) throw new AppError('validation_failed', { details: { fields: { objectId: 'other_patient' } } });
    if (o.status === 'quarantined' || o.status === 'rejected') throw new AppError('file_rejected', { details: { status: o.status } });
    const now = ctx.services.now();
    if (input.kind === 'standardized' && !(await hasConsent(ctx, p.organizationId, p.id, 'photo_capture', now))) throw new AppError('consent_required', { details: { purpose: 'photo_capture' } });
    if (input.sessionId) {
      const [s] = await ctx.tx.select({ id: treatmentSessions.id }).from(treatmentSessions).where(and(eq(treatmentSessions.id, input.sessionId), eq(treatmentSessions.patientId, p.id)));
      if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
    }
    const [consent] = await ctx.tx.execute<{ id: string }>(sql`select id from patient_consents where patient_id = ${p.id} and purpose = 'photo_capture' and revoked_at is null and deleted_at is null order by granted_at desc limit 1`).then((r) => r.rows);
    const [row] = await ctx.tx
      .insert(patientPhotos)
      .values({ id: newId(), organizationId: p.organizationId, clinicId: ctx.tenant.clinicId, patientId: p.id, sessionId: input.sessionId ?? null, objectId: o.id, kind: input.kind, angle: input.angle, expression: input.expression, takenAt: input.takenAt ? new Date(input.takenAt) : now, consentId: consent?.id ?? null, capture: input.capture })
      .returning();
    return photoOut(ctx, { photo: row!, object: o });
  },
});

export const archivePhoto = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'patients.photos.archive',
  method: 'POST',
  path: '/patients/{patientId}/photos/{photoId}/archive',
  summary: S('Arquivar foto', 'Archive a photo', 'Archivar foto'),
  tags: TAGS,
  permission: 'patients.photo.archive',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ patientId: zId(), photoId: zId(), reason: zReason() }),
  output: z.object({ ok: z.literal(true) }),
  handler: async (ctx, input) => {
    const r = await ctx.tx
      .update(patientPhotos)
      .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason })
      .where(and(eq(patientPhotos.id, input.photoId), eq(patientPhotos.patientId, input.patientId), eq(patientPhotos.organizationId, orgOf(ctx)), isNull(patientPhotos.deletedAt)))
      .returning({ id: patientPhotos.id });
    if (!r.length) throw new AppError('not_found', { details: { resource: 'photo' } });
    await ctx.audit({ action: 'patients.photos.archive', targetType: 'patient_photo', targetId: input.photoId, before: { archived: false }, after: { archived: true }, reason: input.reason });
    return { ok: true as const };
  },
});

/** One photo (archived ones included, so the viewer opened from a link can restore it). */
export const getPhoto = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'patients.photos.get',
  method: 'GET',
  path: '/patients/{patientId}/photos/{photoId}',
  summary: S('Foto do paciente', 'Patient photo', 'Foto del paciente'),
  tags: TAGS,
  permission: 'patients.photo.read',
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  input: z.object({ patientId: zId(), photoId: zId() }),
  output: zPhoto,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, 'patients.photo.read', p);
    const [r] = await ctx.tx
      .select({ photo: patientPhotos, object: storedObjects })
      .from(patientPhotos)
      .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
      .where(and(eq(patientPhotos.id, input.photoId), eq(patientPhotos.patientId, p.id)));
    if (!r) throw new AppError('not_found', { details: { resource: 'photo' } });
    return photoOut(ctx, r);
  },
});

/** Brings an archived photo back (nothing is ever deleted; the archive reason stays in the audit). */
export const restorePhoto = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'patients.photos.restore',
  method: 'POST',
  path: '/patients/{patientId}/photos/{photoId}/restore',
  summary: S('Restaurar foto arquivada', 'Restore an archived photo', 'Restaurar foto archivada'),
  tags: TAGS,
  permission: 'patients.photo.archive',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ patientId: zId(), photoId: zId() }),
  output: zPhoto,
  handler: async (ctx, input) => {
    const [found] = await ctx.tx
      .select({ photo: patientPhotos, object: storedObjects })
      .from(patientPhotos)
      .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
      .where(and(eq(patientPhotos.id, input.photoId), eq(patientPhotos.patientId, input.patientId), eq(patientPhotos.organizationId, orgOf(ctx))))
      .for('update', { of: patientPhotos });
    if (!found) throw new AppError('not_found', { details: { resource: 'photo' } });
    if (!found.photo.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_archived' } });
    // The patient must still be active (an archived patient is restored first).
    await loadPatient(ctx, input.patientId);
    const [row] = await ctx.tx.update(patientPhotos).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(patientPhotos.id, found.photo.id)).returning();
    await ctx.audit({ action: 'patients.photos.restore', targetType: 'patient_photo', targetId: found.photo.id, before: { archived: true, reason: found.photo.deletionReason }, after: { archived: false } });
    return photoOut(ctx, { photo: row!, object: found.object });
  },
});

/** Before/after: for each angle and expression, the photo of each of two sessions (or dates). */
export const comparePhotos = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'patients.photos.compare',
  method: 'GET',
  path: '/patients/{patientId}/photos/comparison',
  summary: S('Comparação antes e depois', 'Before and after comparison', 'Comparación antes y después'),
  tags: TAGS,
  permission: 'patients.photo.read',
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  input: z.object({ patientId: zId(), beforeSessionId: zId(), afterSessionId: zId() }),
  output: z.object({ pairs: z.array(z.object({ angle: z.enum(PHOTO_ANGLES), expression: z.enum(PHOTO_EXPRESSIONS), before: zPhoto.nullable(), after: zPhoto.nullable() })) }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, 'patients.photo.read', p);
    const rows = await ctx.tx
      .select({ photo: patientPhotos, object: storedObjects })
      .from(patientPhotos)
      .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
      .where(and(eq(patientPhotos.patientId, p.id), isNull(patientPhotos.deletedAt), eq(storedObjects.status, 'available'), inArray(patientPhotos.sessionId, [input.beforeSessionId, input.afterSessionId])))
      .orderBy(desc(patientPhotos.takenAt));
    const pick = (session: string, angle: string, expression: string) => rows.find((r) => r.photo.sessionId === session && r.photo.angle === angle && r.photo.expression === expression) ?? null;
    const keys = new Map<string, { angle: (typeof PHOTO_ANGLES)[number]; expression: (typeof PHOTO_EXPRESSIONS)[number] }>();
    for (const s of STANDARD_SEQUENCE) keys.set(`${s.angle}:${s.expression}`, s);
    for (const r of rows) keys.set(`${r.photo.angle}:${r.photo.expression}`, { angle: r.photo.angle, expression: r.photo.expression });
    const pairs = [...keys.values()]
      .map((k) => {
        const b = pick(input.beforeSessionId, k.angle, k.expression);
        const a = pick(input.afterSessionId, k.angle, k.expression);
        return { ...k, before: b ? photoOut(ctx, b) : null, after: a ? photoOut(ctx, a) : null };
      })
      .filter((x) => x.before || x.after);
    return { pairs };
  },
});

/** The groups the /fotos page lists: one per session, or per patient and local day without a session. */
const zPhotoSession = z.object({
  key: z.string(),
  patient: z.object({ id: zId(), displayName: z.string() }),
  session: z.object({ id: zId(), number: z.number().int(), status: z.string(), professionalId: zId().nullable() }).nullable(),
  /** Local day (clinic time zone) of the latest photo, YYYY-MM-DD. */
  day: z.string(),
  lastTakenAt: zIso(),
  count: z.number().int(),
  angles: z.array(z.enum(PHOTO_ANGLES)),
  kinds: z.array(z.enum(['standardized', 'clinical', 'incident', 'document'])),
  previews: z.array(zPhoto),
});

/** The longest period the /fotos page groups at once (days). */
export const PHOTO_SESSIONS_MAX_DAYS = 366;
const zDay = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Shifts a YYYY-MM-DD date by whole days. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * The unit's recent photo sessions (the "Fotos" module), newest first. The period is bounded (default the
 * last 90 days, at most one year) so the grouping stays fast on any volume; filters live in the page's URL.
 */
export const listPhotoSessions = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'photos.sessions.list',
  method: 'GET',
  path: '/photos/sessions',
  summary: S('Sessões de fotos recentes da unidade', 'Recent photo sessions of the unit', 'Sesiones de fotos recientes de la unidad'),
  tags: TAGS,
  permission: 'patients.photo.read',
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  input: z.object({
    ...zPageInput,
    from: zDay().optional(),
    to: zDay().optional(),
    kind: z.enum(['standardized', 'clinical', 'incident', 'document']).optional(),
    angle: z.enum(PHOTO_ANGLES).optional(),
    patientId: zId().optional(),
    professionalId: zId().optional(),
  }),
  output: z.object({ items: z.array(zPhotoSession), nextCursor: z.string().nullable(), from: z.string(), to: z.string() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const clinicId = clinicOf(ctx);
    const tz = await clinicTimeZone(ctx.tx, clinicId);
    const to = input.to ?? localDate(ctx.services.now(), tz);
    const from = input.from ?? addDays(to, -89);
    if (from > to) throw new AppError('validation_failed', { details: { fields: { from: 'after_to' } } });
    if (addDays(from, PHOTO_SESSIONS_MAX_DAYS) <= to) throw new AppError('validation_failed', { details: { fields: { from: 'window_too_long' }, maxDays: PHOTO_SESSIONS_MAX_DAYS } });
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const unitWide = wide(ctx, 'patients.photo.read', clinicId);
    // The group key is computed once per photo in a sub-query, so grouping, paging and ordering use the same value.
    const rows = ctx.tx
      .select({
        key: sql<string>`coalesce(${patientPhotos.sessionId}::text, ${patientPhotos.patientId}::text || '|' || ((${patientPhotos.takenAt} at time zone ${tz})::date)::text)`.as('key'),
        patientId: patientPhotos.patientId,
        sessionId: patientPhotos.sessionId,
        photoId: patientPhotos.id,
        takenAt: patientPhotos.takenAt,
        angle: patientPhotos.angle,
        kind: patientPhotos.kind,
      })
      .from(patientPhotos)
      .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
      .innerJoin(patients, eq(patients.id, patientPhotos.patientId))
      .leftJoin(treatmentSessions, eq(treatmentSessions.id, patientPhotos.sessionId))
      .where(
        and(
          eq(patientPhotos.clinicId, clinicId),
          eq(patientPhotos.organizationId, orgOf(ctx)),
          isNull(patientPhotos.deletedAt),
          isNull(patients.deletedAt),
          eq(storedObjects.status, 'available'),
          sql`${patientPhotos.takenAt} >= ((${from}::date)::timestamp at time zone ${tz})`,
          sql`${patientPhotos.takenAt} < ((${addDays(to, 1)}::date)::timestamp at time zone ${tz})`,
          input.kind ? eq(patientPhotos.kind, input.kind) : undefined,
          input.angle ? eq(patientPhotos.angle, input.angle) : undefined,
          input.patientId ? eq(patientPhotos.patientId, input.patientId) : undefined,
          input.professionalId ? eq(treatmentSessions.professionalId, input.professionalId) : undefined,
          unitWide ? undefined : ownPatientSql(actor.userId),
        ),
      )
      .as('g');
    const groups = await ctx.tx
      .select({
        key: rows.key,
        patientId: rows.patientId,
        sessionId: sql<string | null>`max(${rows.sessionId}::text)`,
        lastTakenAt: sql<string>`to_json(max(${rows.takenAt}))#>>'{}'`,
        count: sql<number>`count(*)::int`,
        angles: sql<string[]>`array_agg(distinct ${rows.angle})`,
        kinds: sql<string[]>`array_agg(distinct ${rows.kind})`,
        previewIds: sql<string[]>`(array_agg(${rows.photoId} order by ${rows.takenAt} desc, ${rows.photoId} desc))[1:4]`,
      })
      .from(rows)
      .groupBy(rows.key, rows.patientId)
      .having(cursor ? sql`(max(${rows.takenAt}), ${rows.key}) < (${cursor[0]}::timestamptz, ${cursor[1]}::text)` : undefined)
      .orderBy(sql`max(${rows.takenAt}) desc`, desc(rows.key))
      .limit(limit + 1);
    const page = groups.slice(0, limit);
    if (page.length === 0) return { items: [], nextCursor: null, from, to };
    const patientIds = [...new Set(page.map((g) => g.patientId))];
    const sessionIds = [...new Set(page.map((g) => g.sessionId).filter((x): x is string => !!x))];
    const previewIds = page.flatMap((g) => g.previewIds);
    const [pats, sessions, previews] = await Promise.all([
      ctx.tx.select().from(patients).where(inArray(patients.id, patientIds)),
      sessionIds.length ? ctx.tx.select().from(treatmentSessions).where(inArray(treatmentSessions.id, sessionIds)) : Promise.resolve([]),
      ctx.tx.select({ photo: patientPhotos, object: storedObjects }).from(patientPhotos).innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId)).where(inArray(patientPhotos.id, previewIds)),
    ]);
    const names = new Map<string, string>();
    for (const p of pats) names.set(p.id, await patientDisplayName(ctx, p));
    const previewById = new Map(previews.map((r) => [r.photo.id, r]));
    const items = page.map((g) => {
      const s = g.sessionId ? sessions.find((x) => x.id === g.sessionId) : undefined;
      const last = new Date(g.lastTakenAt);
      return {
        key: g.key,
        patient: { id: g.patientId, displayName: names.get(g.patientId) ?? '' },
        session: s ? { id: s.id, number: s.number, status: s.status, professionalId: s.professionalId } : null,
        day: localDate(last, tz),
        lastTakenAt: iso(last),
        count: g.count,
        angles: [...g.angles].sort() as (typeof PHOTO_ANGLES)[number][],
        kinds: [...g.kinds].sort() as ('standardized' | 'clinical' | 'incident' | 'document')[],
        previews: g.previewIds
          .map((id) => previewById.get(id))
          .filter((r): r is Row => !!r)
          .map((r) => photoOut(ctx, r)),
      };
    });
    const lastGroup = page[page.length - 1]!;
    return { items, nextCursor: groups.length > limit ? encodeCursor([iso(new Date(lastGroup.lastTakenAt)), lastGroup.key]) : null, from, to };
  },
});

export const photoActions = [listPhotos, getPhoto, createPhoto, archivePhoto, restorePhoto, comparePhotos, listPhotoSessions];
