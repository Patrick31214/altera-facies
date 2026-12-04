import QRCode from 'qrcode';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { applyContext, clinics, encodeCursor, newId, organizations, passportLinks, passportSettings, passportViews, patients, portalLinks, users, withContext } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { hashIp } from '../../auth/tokens';
import { AppError } from '../../errors';
import { isLocale, type Locale } from '../../i18n/index';
import { patientNotifier } from '../../platform/patient-notifier';
import { hasConsent, insertConsentRow } from '../clinical/patients';
import { assertPatientAccess, loadPatient, orgOf, ownScope } from '../clinical/shared';
import { deviceLabel } from '../portal/policy';
import { requirePatient } from '../portal/sessions';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { buildPassport, zPassport } from './history';
import { PASSPORT_PERMS as PERM } from './permissions';
import {
  PASSPORT_POLICY,
  PASSPORT_SECTIONS,
  accessCodeProblem,
  afterWrongCode,
  codeDecision,
  expiryAfter,
  hashAccessCode,
  isLinkToken,
  linkStatus,
  linkTokenHash,
  linkUrl,
  newLinkToken,
  normalizeSections,
  validityProblem,
  type PassportSectionKey,
} from './policy';

/**
 * Beauty Passport share links. The patient shares from the portal (the act is their consent,
 * recorded as `passport_sharing` with method "portal"); permitted staff may create one on the
 * patient's behalf only with that consent on file and a recorded reason. Each link has its
 * sections, a required expiry, an optional recipient label and access code, can be revoked at any
 * time, and every opening is recorded and shown to the patient. The public page shows only a
 * preview (clinic, expiry, status) until a person opens it — link previews of chat apps never
 * count as views and never see health data.
 */
const TAGS = ['passport'];
type LinkRow = typeof passportLinks.$inferSelect;
type PatientRow = typeof patients.$inferSelect;

const zSection = z.enum(PASSPORT_SECTIONS);
const zSettings = z.object({ patientLinksEnabled: z.boolean(), maxLinkHours: z.number().int(), defaultLinkHours: z.number().int() });
const zView = z.object({ id: zId(), viewedAt: zIso(), device: z.string(), viewer: z.string() });
const zLink = z.object({
  id: zId(),
  status: z.enum(['active', 'expired', 'revoked']),
  sections: z.array(zSection),
  expiresAt: zIso(),
  recipientLabel: z.string().nullable(),
  hasAccessCode: z.boolean(),
  createdAt: zIso(),
  createdVia: z.enum(['portal', 'staff']),
  createdByName: z.string().nullable(),
  creationReason: z.string().nullable(),
  revokedAt: zIso().nullable(),
  revokedVia: z.enum(['portal', 'staff', 'consent']).nullable(),
  revocationReason: z.string().nullable(),
  viewCount: z.number().int(),
  lastViewedAt: zIso().nullable(),
  recentViews: z.array(zView),
});
const zCreated = z.object({ link: zLink, url: z.string(), qrSvg: z.string() });
const zCreateInput = {
  sections: z.array(zSection).min(1).max(4),
  hours: z.number().int(),
  recipientLabel: z.string().trim().min(1).max(120).nullish(),
  accessCode: z.string().trim().max(40).nullish(),
};

// ── Shared helpers ───────────────────────────────────────────────────────────────────
export async function passportSettingsOf(tx: ActionContext['tx'], orgId: string): Promise<z.infer<typeof zSettings>> {
  const [s] = await tx.select().from(passportSettings).where(and(eq(passportSettings.organizationId, orgId), isNull(passportSettings.deletedAt)));
  return s ? { patientLinksEnabled: s.patientLinksEnabled, maxLinkHours: s.maxLinkHours, defaultLinkHours: s.defaultLinkHours } : { ...PASSPORT_POLICY.defaults };
}

/** A short, non-reversible fingerprint of the viewer's address (tells different viewers apart). */
const viewerTag = (ipHash: Buffer | null) => (ipHash ? ipHash.toString('hex').slice(0, 6).toUpperCase() : '—');

async function linkViews(ctx: Pick<ActionContext, 'tx'>, links: LinkRow[]) {
  if (!links.length) return new Map<string, z.input<typeof zView>[]>();
  // The latest five openings of each link, in one query.
  const r = await ctx.tx.execute<{ id: string; link_id: string; viewed_at: Date | string; device: string | null; ip_hash: Buffer | null }>(sql`
    select id, link_id, viewed_at, device, ip_hash from (
      select v.*, row_number() over (partition by v.link_id order by v.viewed_at desc, v.id desc) as n
      from passport_views v where v.link_id in (${sql.join(links.map((l) => sql`${l.id}::uuid`), sql`, `)}) and v.deleted_at is null
    ) x where n <= 5 order by viewed_at desc`);
  const out = new Map<string, z.input<typeof zView>[]>();
  for (const v of r.rows) {
    const list = out.get(v.link_id) ?? [];
    list.push({ id: v.id, viewedAt: iso(new Date(v.viewed_at)), device: v.device ?? '—', viewer: viewerTag(v.ip_hash) });
    out.set(v.link_id, list);
  }
  return out;
}

async function linksOut(ctx: ActionContext, rows: LinkRow[]) {
  const now = ctx.services.now();
  const userIds = [...new Set(rows.map((r) => r.createdByUser).filter((x): x is string => !!x))];
  const [names, views] = await Promise.all([
    userIds.length ? ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, userIds)) : Promise.resolve([]),
    linkViews(ctx, rows),
  ]);
  return rows.map((l) => ({
    id: l.id,
    status: linkStatus(l, now),
    sections: l.sections,
    expiresAt: iso(l.expiresAt),
    recipientLabel: l.recipientLabel,
    hasAccessCode: !!l.accessCodeHash,
    createdAt: iso(l.createdAt),
    createdVia: l.createdVia,
    createdByName: l.createdByUser ? (names.find((n) => n.id === l.createdByUser)?.name ?? null) : null,
    creationReason: l.creationReason,
    revokedAt: isoOrNull(l.revokedAt),
    revokedVia: l.revokedVia,
    revocationReason: l.revocationReason,
    viewCount: l.viewCount,
    lastViewedAt: isoOrNull(l.lastViewedAt),
    recentViews: views.get(l.id) ?? [],
  }));
}

async function listLinks(ctx: ActionContext, patientId: string, input: { cursor?: string | undefined; limit?: number | undefined; status?: 'active' | 'all' | undefined }) {
  const limit = pageLimit(input.limit);
  const cursor = readCursor(input.cursor, 2);
  const now = ctx.services.now();
  const rows = await ctx.tx
    .select()
    .from(passportLinks)
    .where(
      and(
        eq(passportLinks.patientId, patientId),
        isNull(passportLinks.deletedAt),
        input.status === 'active' ? and(isNull(passportLinks.revokedAt), gt(passportLinks.expiresAt, now)) : undefined,
        cursor ? sql`(${passportLinks.createdAt}, ${passportLinks.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(passportLinks.createdAt), desc(passportLinks.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await linksOut(ctx, page), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
}

async function viewsPage(ctx: ActionContext, linkId: string, input: { cursor?: string | undefined; limit?: number | undefined }) {
  const limit = pageLimit(input.limit);
  const cursor = readCursor(input.cursor, 2);
  const rows = await ctx.tx
    .select()
    .from(passportViews)
    .where(and(eq(passportViews.linkId, linkId), isNull(passportViews.deletedAt), cursor ? sql`(${passportViews.viewedAt}, ${passportViews.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
    .orderBy(desc(passportViews.viewedAt), desc(passportViews.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((v) => ({ id: v.id, viewedAt: iso(v.viewedAt), device: v.device ?? '—', viewer: viewerTag(v.ipHash) })),
    nextCursor: rows.length > limit && last ? encodeCursor([iso(last.viewedAt), last.id]) : null,
  };
}

async function loadLink(ctx: ActionContext, linkId: string, patientId?: string, lock = false): Promise<LinkRow> {
  const q = ctx.tx
    .select()
    .from(passportLinks)
    .where(and(eq(passportLinks.id, linkId), isNull(passportLinks.deletedAt), patientId ? eq(passportLinks.patientId, patientId) : undefined));
  const [l] = lock ? await q.for('update') : await q;
  if (!l) throw new AppError('not_found', { details: { resource: 'passport_link' } });
  return l;
}

interface Creator {
  readonly via: 'portal' | 'staff';
  readonly userId: string | null;
  readonly accountId: string | null;
  readonly reason: string | null;
  readonly clinicId: string | null;
}

/** Validates and creates a link; the clear token exists only in this response. */
async function createLink(ctx: ActionContext, p: PatientRow, input: { sections: readonly string[]; hours: number; recipientLabel?: string | null | undefined; accessCode?: string | null | undefined }, by: Creator) {
  const settings = await passportSettingsOf(ctx.tx, p.organizationId);
  if (by.via === 'portal' && !settings.patientLinksEnabled) throw new AppError('invalid_state', { details: { reason: 'patient_links_disabled' } });
  const problem = validityProblem(input.hours, settings.maxLinkHours);
  if (problem) throw new AppError('validation_failed', { details: { fields: { hours: problem }, maxHours: settings.maxLinkHours } });
  const sections = normalizeSections(input.sections);
  const code = input.accessCode?.trim() || null;
  if (code) {
    const codeProblem = accessCodeProblem(code);
    if (codeProblem) throw new AppError('validation_failed', { details: { fields: { accessCode: codeProblem } } });
  }
  const now = ctx.services.now();
  const [{ n } = { n: 0 }] = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(passportLinks)
    .where(and(eq(passportLinks.patientId, p.id), isNull(passportLinks.deletedAt), isNull(passportLinks.revokedAt), gt(passportLinks.expiresAt, now)));
  if (n >= PASSPORT_POLICY.maxActiveLinks) throw new AppError('conflict', { details: { reason: 'too_many_active_links', max: PASSPORT_POLICY.maxActiveLinks } });
  const id = newId();
  const { token, hash } = newLinkToken();
  const [row] = await ctx.tx
    .insert(passportLinks)
    .values({
      id,
      organizationId: p.organizationId,
      clinicId: by.clinicId ?? p.primaryClinicId,
      patientId: p.id,
      tokenHash: hash,
      sections,
      expiresAt: expiryAfter(now, input.hours),
      recipientLabel: input.recipientLabel ?? null,
      accessCodeHash: code ? hashAccessCode(ctx.services.config.secretKey, id, code) : null,
      createdVia: by.via,
      createdByUser: by.userId,
      createdByAccount: by.accountId,
      creationReason: by.reason,
    })
    .returning();
  await ctx.audit({
    action: by.via === 'portal' ? 'passport.portal.links.create' : 'passport.links.create',
    organizationId: p.organizationId,
    targetType: 'passport_link',
    targetId: id,
    reason: by.reason,
    after: { patientId: p.id, sections, expiresAt: iso(row!.expiresAt), recipientLabel: row!.recipientLabel, accessCode: !!code },
  });
  const url = linkUrl(ctx.services.config.portalUrl ?? ctx.services.config.appUrl, token);
  const qrSvg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
  return { link: (await linksOut(ctx, [row!]))[0]!, url, qrSvg };
}

async function revokeLink(ctx: ActionContext, l: LinkRow, by: { via: 'portal' | 'staff'; userId: string | null; accountId: string | null; reason: string }) {
  if (l.revokedAt) throw new AppError('link_revoked');
  const [row] = await ctx.tx
    .update(passportLinks)
    .set({ revokedAt: ctx.services.now(), revokedVia: by.via, revokedByUser: by.userId, revokedByAccount: by.accountId, revocationReason: by.reason })
    .where(eq(passportLinks.id, l.id))
    .returning();
  await ctx.audit({
    action: by.via === 'portal' ? 'passport.portal.links.revoke' : 'passport.links.revoke',
    organizationId: l.organizationId,
    targetType: 'passport_link',
    targetId: l.id,
    reason: by.reason,
    before: { revokedAt: null },
    after: { revokedAt: iso(row!.revokedAt!), via: by.via },
  });
  return (await linksOut(ctx, [row!]))[0]!;
}

/**
 * Revokes every active link of a patient when the `passport_sharing` consent ends (called by
 * the patient's consent revocation in the portal). Returns how many links stopped working.
 */
export async function revokeLinksForConsent(ctx: ActionContext, patientId: string, reason: string): Promise<number> {
  const now = ctx.services.now();
  const rows = await ctx.tx
    .update(passportLinks)
    .set({ revokedAt: now, revokedVia: 'consent', revocationReason: reason })
    .where(and(eq(passportLinks.patientId, patientId), isNull(passportLinks.revokedAt), isNull(passportLinks.deletedAt), gt(passportLinks.expiresAt, now)))
    .returning({ id: passportLinks.id });
  if (rows.length) await ctx.audit({ action: 'passport.links.revoke_all', targetType: 'patient', targetId: patientId, reason, metadata: { links: rows.map((r) => r.id) } });
  return rows.length;
}

// ── Clinic side ──────────────────────────────────────────────────────────────────────
const staff = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: ownScope };

export const getPassport = defineAction({
  ...staff,
  id: 'passport.get',
  method: 'GET',
  path: '/patients/{patientId}/passport',
  summary: S('Beauty Passport do paciente', 'The patient’s Beauty Passport', 'Beauty Passport del paciente'),
  permission: PERM.READ,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({ passport: zPassport, settings: zSettings, sharingConsent: z.boolean() }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, PERM.READ, p);
    const [passport, settings, consent] = await Promise.all([
      buildPassport(ctx, p, PASSPORT_SECTIONS, ctx.locale),
      passportSettingsOf(ctx.tx, p.organizationId),
      hasConsent(ctx, p.organizationId, p.id, 'passport_sharing', ctx.services.now()),
    ]);
    await ctx.audit({ action: 'passport.get', targetType: 'patient', targetId: p.id });
    return { passport, settings, sharingConsent: consent };
  },
});

export const listPassportLinks = defineAction({
  ...staff,
  id: 'passport.links.list',
  method: 'GET',
  path: '/patients/{patientId}/passport/links',
  summary: S('Links de compartilhamento do Passport', 'Passport share links', 'Enlaces del Passport'),
  permission: PERM.LINK_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), status: z.enum(['active', 'all']).default('all'), ...zPageInput }),
  output: z.object({ items: z.array(zLink), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, PERM.LINK_READ, p);
    return listLinks(ctx, p.id, input);
  },
});

export const passportLinkViews = defineAction({
  ...staff,
  id: 'passport.links.views',
  method: 'GET',
  path: '/passport/links/{linkId}/views',
  summary: S('Quem abriu o link do Passport', 'Who opened the Passport link', 'Quién abrió el enlace del Passport'),
  permission: PERM.LINK_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ linkId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zView), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const l = await loadLink(ctx, input.linkId);
    await assertPatientAccess(ctx, PERM.LINK_READ, await loadPatient(ctx, l.patientId, { includeArchived: true }));
    return viewsPage(ctx, l.id, input);
  },
});

export const createPassportLink = defineAction({
  ...staff,
  id: 'passport.links.create',
  method: 'POST',
  path: '/patients/{patientId}/passport/links',
  summary: S('Criar link do Passport em nome do paciente', 'Create a Passport link on the patient’s behalf', 'Crear un enlace del Passport en nombre del paciente'),
  permission: PERM.LINK_CREATE,
  audit: 'mutation',
  // Sharing health data outside the clinic: always a person's own act, never the AI's.
  ai: 'never',
  successStatus: 201,
  input: z.object({ patientId: zId(), ...zCreateInput, reason: zReason() }),
  output: zCreated,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PERM.LINK_CREATE, p);
    if (!(await hasConsent(ctx, p.organizationId, p.id, 'passport_sharing', ctx.services.now()))) throw new AppError('consent_required', { details: { purpose: 'passport_sharing' } });
    return createLink(ctx, p, input, { via: 'staff', userId: actor.userId, accountId: null, reason: input.reason, clinicId: ctx.tenant.clinicId });
  },
});

export const revokePassportLink = defineAction({
  ...staff,
  id: 'passport.links.revoke',
  method: 'POST',
  path: '/passport/links/{linkId}/revoke',
  summary: S('Revogar link do Passport', 'Revoke a Passport link', 'Revocar un enlace del Passport'),
  permission: PERM.LINK_REVOKE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ linkId: zId(), reason: zReason() }),
  output: zLink,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const l = await loadLink(ctx, input.linkId, undefined, true);
    await assertPatientAccess(ctx, PERM.LINK_REVOKE, await loadPatient(ctx, l.patientId, { includeArchived: true }));
    return revokeLink(ctx, l, { via: 'staff', userId: actor.userId, accountId: null, reason: input.reason });
  },
});

export const getPassportSettings = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'passport.settings.get',
  method: 'GET',
  path: '/passport/settings',
  summary: S('Regras dos links do Passport', 'Passport link rules', 'Reglas de los enlaces del Passport'),
  permission: PERM.SETTINGS,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zSettings,
  handler: async (ctx) => passportSettingsOf(ctx.tx, orgOf(ctx)),
});

export const updatePassportSettings = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'passport.settings.update',
  method: 'PUT',
  path: '/passport/settings',
  summary: S('Alterar as regras dos links do Passport', 'Change the Passport link rules', 'Cambiar las reglas de los enlaces del Passport'),
  permission: PERM.SETTINGS,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    patientLinksEnabled: z.boolean(),
    maxLinkHours: z.number().int().min(PASSPORT_POLICY.minHours).max(PASSPORT_POLICY.absoluteMaxHours),
    defaultLinkHours: z.number().int().min(PASSPORT_POLICY.minHours).max(PASSPORT_POLICY.absoluteMaxHours),
  }),
  output: zSettings,
  handler: async (ctx, input) => {
    const orgId = orgOf(ctx);
    if (input.defaultLinkHours > input.maxLinkHours) throw new AppError('validation_failed', { details: { fields: { defaultLinkHours: 'above_max' } } });
    const before = await passportSettingsOf(ctx.tx, orgId);
    const [existing] = await ctx.tx.select({ id: passportSettings.id }).from(passportSettings).where(and(eq(passportSettings.organizationId, orgId), isNull(passportSettings.deletedAt))).for('update');
    if (existing) await ctx.tx.update(passportSettings).set(input).where(eq(passportSettings.id, existing.id));
    else await ctx.tx.insert(passportSettings).values({ id: newId(), organizationId: orgId, ...input });
    await ctx.audit({ action: 'passport.settings.update', targetType: 'passport_settings', targetId: orgId, before, after: input });
    return input;
  },
});

// ── Patient side (portal) ────────────────────────────────────────────────────────────
const portal = { tags: ['portal', 'passport'], auth: 'patient' as const, tenant: 'none' as const, permission: PERM.PORTAL, ai: 'never' as const };

async function portalPatient(ctx: ActionContext, patientId: string): Promise<PatientRow> {
  requirePatient(ctx);
  const link = await enterPatientTenant(ctx, patientId);
  const [p] = await ctx.tx.select().from(patients).where(and(eq(patients.id, link.patientId), eq(patients.organizationId, link.orgId), isNull(patients.deletedAt)));
  if (!p) throw new AppError('not_found', { details: { resource: 'patient' } });
  return p;
}

export const portalPassport = defineAction({
  ...portal,
  id: 'passport.portal.get',
  method: 'GET',
  path: '/portal/patients/{patientId}/passport',
  summary: S('Meu Beauty Passport', 'My Beauty Passport', 'Mi Beauty Passport'),
  audit: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({ passport: zPassport, settings: zSettings }),
  handler: async (ctx, input) => {
    const p = await portalPatient(ctx, input.patientId);
    const [passport, settings] = await Promise.all([buildPassport(ctx, p, PASSPORT_SECTIONS, requirePatient(ctx).locale), passportSettingsOf(ctx.tx, p.organizationId)]);
    return { passport, settings };
  },
});

export const portalPassportLinks = defineAction({
  ...portal,
  id: 'passport.portal.links.list',
  method: 'GET',
  path: '/portal/patients/{patientId}/passport/links',
  summary: S('Meus links do Passport', 'My Passport links', 'Mis enlaces del Passport'),
  audit: 'none',
  input: z.object({ patientId: zId(), status: z.enum(['active', 'all']).default('all'), ...zPageInput }),
  output: z.object({ items: z.array(zLink), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => listLinks(ctx, (await portalPatient(ctx, input.patientId)).id, input),
});

export const portalPassportLinkViews = defineAction({
  ...portal,
  id: 'passport.portal.links.views',
  method: 'GET',
  path: '/portal/patients/{patientId}/passport/links/{linkId}/views',
  summary: S('Quem abriu meu Passport', 'Who opened my Passport', 'Quién abrió mi Passport'),
  audit: 'none',
  input: z.object({ patientId: zId(), linkId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zView), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const p = await portalPatient(ctx, input.patientId);
    const l = await loadLink(ctx, input.linkId, p.id);
    return viewsPage(ctx, l.id, input);
  },
});

export const portalCreatePassportLink = defineAction({
  ...portal,
  id: 'passport.portal.links.create',
  method: 'POST',
  path: '/portal/patients/{patientId}/passport/links',
  summary: S('Compartilhar meu Passport', 'Share my Passport', 'Compartir mi Passport'),
  audit: 'mutation',
  successStatus: 201,
  rateLimit: { max: 20, windowSeconds: 3600, by: 'ip' },
  input: z.object({ patientId: zId(), ...zCreateInput }),
  output: zCreated,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const p = await portalPatient(ctx, input.patientId);
    const now = ctx.services.now();
    // Sharing is the patient's own act: it is recorded as their consent (once, while it lasts).
    if (!(await hasConsent(ctx, p.organizationId, p.id, 'passport_sharing', now))) {
      await insertConsentRow(ctx, p, {
        clinicId: p.primaryClinicId,
        purpose: 'passport_sharing',
        textVersion: 'portal-v1',
        method: 'portal',
        recordedBy: null,
        evidence: { portalAccountId: principal.accountId, portalSessionId: principal.sessionId },
      });
    }
    const [link] = await ctx.tx.select({ clinicId: portalLinks.clinicId }).from(portalLinks).where(and(eq(portalLinks.patientId, p.id), eq(portalLinks.accountId, principal.accountId), isNull(portalLinks.deletedAt)));
    return createLink(ctx, p, input, { via: 'portal', userId: null, accountId: principal.accountId, reason: null, clinicId: link?.clinicId ?? null });
  },
});

export const portalRevokePassportLink = defineAction({
  ...portal,
  id: 'passport.portal.links.revoke',
  method: 'POST',
  path: '/portal/patients/{patientId}/passport/links/{linkId}/revoke',
  summary: S('Revogar um link do meu Passport', 'Revoke a link to my Passport', 'Revocar un enlace de mi Passport'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ patientId: zId(), linkId: zId(), reason: z.string().trim().max(500).nullish() }),
  output: zLink,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const p = await portalPatient(ctx, input.patientId);
    const l = await loadLink(ctx, input.linkId, p.id, true);
    return revokeLink(ctx, l, { via: 'portal', userId: null, accountId: principal.accountId, reason: input.reason || 'Revogado pelo paciente' });
  },
});

// ── Public link (no sign-in) ─────────────────────────────────────────────────────────
const pub = { tags: ['public', 'passport'], auth: 'public' as const, tenant: 'none' as const, permission: null, ai: 'never' as const, dbScope: 'system' as const };
const zToken = z.string().max(64);

/** Finds the link by its token hash (system scope), then narrows the transaction to its organization. */
async function linkByToken(ctx: ActionContext, token: string): Promise<LinkRow> {
  if (!isLinkToken(token)) throw new AppError('not_found', { details: { resource: 'passport_link' } });
  const [l] = await ctx.tx.select().from(passportLinks).where(eq(passportLinks.tokenHash, linkTokenHash(token)));
  if (!l) throw new AppError('not_found', { details: { resource: 'passport_link' } });
  await applyContext(ctx.tx, { scope: 'tenant', userId: null, orgId: l.organizationId });
  return l;
}

async function brandOf(ctx: ActionContext, l: LinkRow) {
  const [[org], cl] = await Promise.all([
    ctx.tx.select({ name: organizations.name, timeZone: organizations.timeZone }).from(organizations).where(eq(organizations.id, l.organizationId)),
    l.clinicId ? ctx.tx.select({ name: clinics.name, timeZone: clinics.timeZone }).from(clinics).where(eq(clinics.id, l.clinicId)) : Promise.resolve([]),
  ]);
  return { organizationName: org?.name ?? '', clinicName: cl[0]?.name ?? org?.name ?? '', timeZone: cl[0]?.timeZone ?? org?.timeZone ?? 'America/Sao_Paulo' };
}

const zPreview = z.object({
  status: z.enum(['active', 'expired', 'revoked']),
  organizationName: z.string(),
  clinicName: z.string(),
  /** The clinic's time zone: dates on the public page are shown as the clinic records them. */
  timeZone: z.string(),
  expiresAt: zIso(),
  sections: z.array(zSection),
  recipientLabel: z.string().nullable(),
  requiresCode: z.boolean(),
  codeLockedUntil: zIso().nullable(),
});

async function previewOf(ctx: ActionContext, l: LinkRow, patientArchived: boolean) {
  const now = ctx.services.now();
  return {
    status: patientArchived ? ('revoked' as const) : linkStatus(l, now),
    ...(await brandOf(ctx, l)),
    expiresAt: iso(l.expiresAt),
    sections: l.sections,
    recipientLabel: l.recipientLabel,
    requiresCode: !!l.accessCodeHash,
    codeLockedUntil: l.codeLockedUntil && l.codeLockedUntil > now ? iso(l.codeLockedUntil) : null,
  };
}

export const previewPublicPassport = defineAction({
  ...pub,
  id: 'passport.public.preview',
  method: 'GET',
  path: '/public/passport/{token}',
  summary: S('Link do Passport: clínica, validade e situação', 'Passport link: clinic, validity and status', 'Enlace del Passport: clínica, validez y situación'),
  audit: 'none',
  rateLimit: { max: 60, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken }),
  output: zPreview,
  handler: async (ctx, input) => {
    const l = await linkByToken(ctx, input.token);
    const [p] = await ctx.tx.select({ deletedAt: patients.deletedAt }).from(patients).where(eq(patients.id, l.patientId));
    return previewOf(ctx, l, !p || !!p.deletedAt);
  },
});

/** A wrong code is counted in its own transaction (the request itself fails and rolls back). */
async function registerWrongCode(ctx: ActionContext, l: LinkRow) {
  const next = afterWrongCode(l.codeFailures, ctx.services.now());
  await withContext(ctx.services.db, { scope: 'system' }, async (tx) => {
    await tx.update(passportLinks).set(next).where(eq(passportLinks.id, l.id));
  });
  return next;
}

export const openPublicPassport = defineAction({
  ...pub,
  id: 'passport.public.open',
  method: 'POST',
  path: '/public/passport/{token}/open',
  summary: S('Abrir o Passport compartilhado', 'Open the shared Passport', 'Abrir el Passport compartido'),
  audit: 'none',
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken, code: z.string().max(40).nullish(), locale: z.string().max(10).nullish() }),
  output: z.object({ preview: zPreview, passport: zPassport }),
  handler: async (ctx, input) => {
    const l = await linkByToken(ctx, input.token);
    const now = ctx.services.now();
    const [p] = await ctx.tx.select().from(patients).where(eq(patients.id, l.patientId));
    const status = !p || p.deletedAt ? 'revoked' : linkStatus(l, now);
    if (status === 'revoked') throw new AppError('link_revoked');
    if (status === 'expired') throw new AppError('link_expired');
    const gate = codeDecision(ctx.services.config.secretKey, l, input.code, now);
    if (gate === 'locked') throw new AppError('rate_limited', { details: { retryAfterSeconds: Math.ceil((l.codeLockedUntil!.getTime() - now.getTime()) / 1000), reason: 'code_locked' } });
    if (gate === 'required') throw new AppError('otp_invalid', { details: { reason: 'code_required' } });
    if (gate === 'wrong') {
      const next = await registerWrongCode(ctx, l);
      if (next.codeLockedUntil) throw new AppError('rate_limited', { details: { retryAfterSeconds: Math.ceil(PASSPORT_POLICY.code.lockMs / 1000), reason: 'code_locked' } });
      throw new AppError('otp_invalid', { details: { reason: 'code_wrong', attemptsLeft: PASSPORT_POLICY.code.maxFailures - next.codeFailures } });
    }
    // The opening is recorded (the patient sees it) before anything is shown.
    const ipHash = hashIp(ctx.services.config.secretKey, ctx.request.ip);
    const viewId = newId();
    await ctx.tx.insert(passportViews).values({
      id: viewId,
      organizationId: l.organizationId,
      linkId: l.id,
      patientId: l.patientId,
      viewedAt: now,
      ipHash,
      userAgent: ctx.request.userAgent?.slice(0, 300) ?? null,
      device: deviceLabel(ctx.request.userAgent).slice(0, 80),
    });
    const [updated] = await ctx.tx
      .update(passportLinks)
      .set({ viewCount: sql`${passportLinks.viewCount} + 1`, lastViewedAt: now, firstViewedAt: l.firstViewedAt ?? now, ...(gate === 'ok' && l.codeFailures > 0 ? { codeFailures: 0 } : {}) })
      .where(eq(passportLinks.id, l.id))
      .returning();
    await ctx.audit({
      action: 'passport.public.open',
      outcome: 'success',
      organizationId: l.organizationId,
      clinicId: l.clinicId,
      targetType: 'passport_link',
      targetId: l.id,
      metadata: { patientId: l.patientId, viewId, sections: l.sections, withCode: gate === 'ok' },
    });
    // The patient hears about the first opening of each link (portal "Privacidade e seus dados").
    if (!l.firstViewedAt) {
      await patientNotifier()?.notify(ctx, {
        orgId: l.organizationId,
        clinicId: l.clinicId,
        patientId: l.patientId,
        purpose: 'passport',
        link: `/passaporte?link=${l.id}`,
        source: { type: 'passport_link_viewed', id: l.id },
      });
    }
    const locale: Locale = input.locale && isLocale(input.locale) ? input.locale : p!.preferredLocale;
    return { preview: await previewOf(ctx, updated!, false), passport: await buildPassport(ctx, p!, l.sections as PassportSectionKey[], locale) };
  },
});

export const passportActions = [
  getPassport,
  listPassportLinks,
  passportLinkViews,
  createPassportLink,
  revokePassportLink,
  getPassportSettings,
  updatePassportSettings,
  portalPassport,
  portalPassportLinks,
  portalPassportLinkViews,
  portalCreatePassportLink,
  portalRevokePassportLink,
  previewPublicPassport,
  openPublicPassport,
];

