import { and, asc, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { emergencyReferralContacts, emergencySettings, newId, organizations } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { normalizePhoneFor } from '../../countries/phone';
import { AppError } from '../../errors';
import { clinicChannel } from '../../platform/realtime';
import { iso, requireActor, S, zId, zIso, zReason } from '../shared';
import { orgOf } from '../clinical/shared';
import { displayNames, holdersAt } from './people';
import { pathClinicScope, requireClinic, TAGS, tenantClinicScope } from './shared';
import { defaultEmergencyContacts } from './templates';

/**
 * Referral contacts (hospitals, the public emergency service, specialists) and the escalation settings
 * (who is called, in order, when an incident starts).
 */
type ContactRow = typeof emergencyReferralContacts.$inferSelect;

/** The iPhone app's `ReferralContact`, with the web's extras. */
export const zAppContact = z.object({
  id: zId(),
  name: z.string(),
  role: z.string(),
  phone: z.string(),
  isPrimary: z.boolean(),
  kind: z.enum(['emergency_service', 'hospital', 'specialist', 'other']),
  notes: z.string().nullable(),
});

const zContact = zAppContact.extend({ position: z.number().int(), archived: z.boolean(), updatedAt: zIso() });

const contactOut = (c: ContactRow) => ({
  id: c.id,
  name: c.name,
  role: c.role,
  phone: c.phone,
  isPrimary: c.isPrimary,
  kind: c.kind,
  notes: c.notes,
  position: c.position,
  archived: c.deletedAt !== null,
  updatedAt: iso(c.updatedAt),
});

async function orgCountry(ctx: ActionContext): Promise<string> {
  const [o] = await ctx.tx.select({ country: organizations.countryCode }).from(organizations).where(eq(organizations.id, orgOf(ctx)));
  return o?.country ?? 'BR';
}

/** E.164 for real numbers; short public service numbers (192, 112, 911…) are kept as dialled. */
async function normalisePhone(ctx: ActionContext, kind: string, raw: string): Promise<string> {
  const digits = raw.replace(/\D/g, '');
  if (kind === 'emergency_service' && /^\d{3,6}$/.test(raw.trim()) && digits.length <= 6) return digits;
  const e164 = normalizePhoneFor(raw, await orgCountry(ctx));
  if (!e164) throw new AppError('validation_failed', { details: { fields: { phone: 'invalid' } } });
  return e164;
}

function publishContacts(ctx: ActionContext, clinicId: string) {
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(orgOf(ctx), clinicId, 'emergency'), { type: 'emergency.contacts.changed', data: {} }));
}

export const listAppContacts = defineAction({
  id: 'emergency.contacts.list',
  method: 'GET',
  path: '/clinics/{clinicId}/referral-contacts',
  summary: S('Contatos de referência da unidade', 'The unit’s referral contacts', 'Contactos de referencia de la unidad'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'emergency.assist.use',
  scope: pathClinicScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId() }),
  output: z.array(zAppContact),
  handler: async (ctx, input) => {
    await requireClinic(ctx, input.clinicId);
    const rows = await ctx.tx
      .select()
      .from(emergencyReferralContacts)
      .where(and(eq(emergencyReferralContacts.clinicId, input.clinicId), eq(emergencyReferralContacts.organizationId, orgOf(ctx)), isNull(emergencyReferralContacts.deletedAt)))
      .orderBy(desc(emergencyReferralContacts.isPrimary), asc(emergencyReferralContacts.position), asc(emergencyReferralContacts.id))
      .limit(100);
    return rows.map((c) => ({ id: c.id, name: c.name, role: c.role, phone: c.phone, isPrimary: c.isPrimary, kind: c.kind, notes: c.notes }));
  },
});

export const listContacts = defineAction({
  id: 'emergency.contacts.manage_list',
  method: 'GET',
  path: '/emergency/contacts',
  summary: S('Contatos de referência (gestão)', 'Referral contacts (management)', 'Contactos de referencia (gestión)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.contact.manage',
  scope: tenantClinicScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ archived: z.enum(['true', 'false']).optional() }),
  output: z.object({ items: z.array(zContact), suggestions: z.array(z.object({ name: z.string(), role: z.string(), phone: z.string() })) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(emergencyReferralContacts)
      .where(and(eq(emergencyReferralContacts.clinicId, ctx.tenant.clinicId!), input.archived === 'true' ? sql`${emergencyReferralContacts.deletedAt} is not null` : isNull(emergencyReferralContacts.deletedAt)))
      .orderBy(desc(emergencyReferralContacts.isPrimary), asc(emergencyReferralContacts.position), asc(emergencyReferralContacts.id))
      .limit(200);
    const have = new Set(rows.map((r) => r.phone));
    const suggestions = defaultEmergencyContacts(await orgCountry(ctx))
      .filter((d) => !have.has(d.phone))
      .map((d) => ({ name: d.name, role: d.role[ctx.locale], phone: d.phone }));
    return { items: rows.map(contactOut), suggestions };
  },
});

const zContactInput = z.object({
  kind: z.enum(['emergency_service', 'hospital', 'specialist', 'other']),
  name: z.string().trim().min(2).max(160),
  role: z.string().trim().min(1).max(160),
  phone: z.string().trim().min(3).max(40),
  isPrimary: z.boolean().default(false),
  notes: z.string().trim().max(1000).nullish(),
  position: z.number().int().min(0).max(1000).optional(),
});

async function clearPrimary(ctx: ActionContext, clinicId: string, except: string) {
  await ctx.tx
    .update(emergencyReferralContacts)
    .set({ isPrimary: false })
    .where(and(eq(emergencyReferralContacts.clinicId, clinicId), eq(emergencyReferralContacts.isPrimary, true), ne(emergencyReferralContacts.id, except), isNull(emergencyReferralContacts.deletedAt)));
}

export const createContact = defineAction({
  id: 'emergency.contacts.create',
  method: 'POST',
  path: '/emergency/contacts',
  summary: S('Adicionar contato de referência', 'Add a referral contact', 'Agregar contacto de referencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.contact.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  input: zContactInput,
  output: zContact,
  handler: async (ctx, input) => {
    const clinicId = ctx.tenant.clinicId!;
    await requireClinic(ctx, clinicId);
    const phone = await normalisePhone(ctx, input.kind, input.phone);
    const id = newId();
    if (input.isPrimary) await clearPrimary(ctx, clinicId, id);
    const [{ maxPos } = { maxPos: -1 }] = await ctx.tx
      .select({ maxPos: sql<number>`coalesce(max(${emergencyReferralContacts.position}), -1)::int` })
      .from(emergencyReferralContacts)
      .where(eq(emergencyReferralContacts.clinicId, clinicId));
    const [row] = await ctx.tx
      .insert(emergencyReferralContacts)
      .values({ id, organizationId: orgOf(ctx), clinicId, kind: input.kind, name: input.name, role: input.role, phone, isPrimary: input.isPrimary, notes: input.notes ?? null, position: input.position ?? maxPos + 1 })
      .returning();
    publishContacts(ctx, clinicId);
    return contactOut(row!);
  },
});

export const updateContact = defineAction({
  id: 'emergency.contacts.update',
  method: 'PATCH',
  path: '/emergency/contacts/{contactId}',
  summary: S('Editar contato de referência', 'Edit a referral contact', 'Editar contacto de referencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.contact.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  input: zContactInput.partial().extend({ contactId: zId() }),
  output: zContact,
  handler: async (ctx, input) => {
    const [c] = await ctx.tx.select().from(emergencyReferralContacts).where(and(eq(emergencyReferralContacts.id, input.contactId), eq(emergencyReferralContacts.clinicId, ctx.tenant.clinicId!), isNull(emergencyReferralContacts.deletedAt))).for('update');
    if (!c) throw new AppError('not_found', { details: { resource: 'contact' } });
    const kind = input.kind ?? c.kind;
    const set: Partial<typeof emergencyReferralContacts.$inferInsert> = {};
    if (input.kind !== undefined) set.kind = input.kind;
    if (input.name !== undefined) set.name = input.name;
    if (input.role !== undefined) set.role = input.role;
    if (input.phone !== undefined) set.phone = await normalisePhone(ctx, kind, input.phone);
    if (input.notes !== undefined) set.notes = input.notes ?? null;
    if (input.position !== undefined) set.position = input.position;
    if (input.isPrimary !== undefined) {
      if (input.isPrimary) await clearPrimary(ctx, c.clinicId, c.id);
      set.isPrimary = input.isPrimary;
    }
    const [row] = Object.keys(set).length ? await ctx.tx.update(emergencyReferralContacts).set(set).where(eq(emergencyReferralContacts.id, c.id)).returning() : [c];
    await ctx.audit({ action: 'emergency.contacts.update', targetType: 'emergency_contact', targetId: c.id, before: { name: c.name, phone: c.phone, isPrimary: c.isPrimary }, after: set });
    publishContacts(ctx, c.clinicId);
    return contactOut(row!);
  },
});

export const archiveContact = defineAction({
  id: 'emergency.contacts.archive',
  method: 'POST',
  path: '/emergency/contacts/{contactId}/archive',
  summary: S('Arquivar contato de referência', 'Archive a referral contact', 'Archivar contacto de referencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.contact.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ contactId: zId(), reason: zReason() }),
  output: zContact,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [c] = await ctx.tx.select().from(emergencyReferralContacts).where(and(eq(emergencyReferralContacts.id, input.contactId), eq(emergencyReferralContacts.clinicId, ctx.tenant.clinicId!), isNull(emergencyReferralContacts.deletedAt))).for('update');
    if (!c) throw new AppError('not_found', { details: { resource: 'contact' } });
    const [row] = await ctx.tx.update(emergencyReferralContacts).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason, isPrimary: false }).where(eq(emergencyReferralContacts.id, c.id)).returning();
    publishContacts(ctx, c.clinicId);
    return contactOut(row!);
  },
});

export const restoreContact = defineAction({
  id: 'emergency.contacts.restore',
  method: 'POST',
  path: '/emergency/contacts/{contactId}/restore',
  summary: S('Restaurar contato de referência', 'Restore a referral contact', 'Restaurar contacto de referencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.contact.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ contactId: zId() }),
  output: zContact,
  handler: async (ctx, input) => {
    const [c] = await ctx.tx.select().from(emergencyReferralContacts).where(and(eq(emergencyReferralContacts.id, input.contactId), eq(emergencyReferralContacts.clinicId, ctx.tenant.clinicId!))).for('update');
    if (!c) throw new AppError('not_found', { details: { resource: 'contact' } });
    if (!c.deletedAt) return contactOut(c);
    const [row] = await ctx.tx.update(emergencyReferralContacts).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(emergencyReferralContacts.id, c.id)).returning();
    publishContacts(ctx, c.clinicId);
    return contactOut(row!);
  },
});

// ── Escalation settings ───────────────────────────────────────────────────────────────
const zSettings = z.object({
  clinicId: zId(),
  responders: z.array(z.object({ userId: zId(), displayName: z.string(), canRespond: z.boolean() })),
  escalationMinutes: z.number().int(),
  /** Everyone who may respond in this unit (called after the named responders, or first when none are named). */
  candidates: z.array(z.object({ userId: zId(), displayName: z.string() })),
  updatedAt: zIso().nullable(),
});

export async function loadSettings(ctx: Pick<ActionContext, 'tx'>, clinicId: string) {
  const [s] = await ctx.tx.select().from(emergencySettings).where(and(eq(emergencySettings.clinicId, clinicId), isNull(emergencySettings.deletedAt)));
  return s ?? null;
}

async function settingsOut(ctx: ActionContext, clinicId: string) {
  const s = await loadSettings(ctx, clinicId);
  const candidates = await holdersAt(ctx.tx, orgOf(ctx), clinicId, 'emergency.incident.respond');
  const ids = s?.responderUserIds ?? [];
  const names = await displayNames(ctx.tx, ids);
  return {
    clinicId,
    responders: ids.map((id) => ({ userId: id, displayName: names.get(id) ?? '—', canRespond: candidates.some((c) => c.id === id) })),
    escalationMinutes: s?.escalationMinutes ?? 3,
    candidates: candidates.map((c) => ({ userId: c.id, displayName: c.displayName })),
    updatedAt: s ? iso(s.updatedAt) : null,
  };
}

export const getSettings = defineAction({
  id: 'emergency.settings.get',
  method: 'GET',
  path: '/emergency/settings',
  summary: S('Quem é acionado em uma intercorrência', 'Who is called on an incident', 'A quién se llama en un incidente'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.settings.manage',
  scope: tenantClinicScope,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zSettings,
  handler: async (ctx) => settingsOut(ctx, ctx.tenant.clinicId!),
});

export const updateSettings = defineAction({
  id: 'emergency.settings.update',
  method: 'PUT',
  path: '/emergency/settings',
  summary: S('Definir quem é acionado e a escalada', 'Set who is called and the escalation', 'Definir a quién se llama y la escalada'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.settings.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ responderUserIds: z.array(zId()).max(10).refine((a) => new Set(a).size === a.length, 'duplicate'), escalationMinutes: z.number().int().min(1).max(60) }),
  output: zSettings,
  handler: async (ctx, input) => {
    const clinicId = ctx.tenant.clinicId!;
    await requireClinic(ctx, clinicId);
    // Only people who may respond here can be on the rota (default deny).
    const candidates = new Set((await holdersAt(ctx.tx, orgOf(ctx), clinicId, 'emergency.incident.respond')).map((c) => c.id));
    const refused = input.responderUserIds.filter((id) => !candidates.has(id));
    if (refused.length) throw new AppError('validation_failed', { details: { fields: { responderUserIds: 'cannot_respond' }, userIds: refused } });
    const before = await loadSettings(ctx, clinicId);
    if (before) {
      await ctx.tx.update(emergencySettings).set({ responderUserIds: input.responderUserIds, escalationMinutes: input.escalationMinutes }).where(eq(emergencySettings.id, before.id));
    } else {
      await ctx.tx.insert(emergencySettings).values({ id: newId(), clinicId, organizationId: orgOf(ctx), responderUserIds: input.responderUserIds, escalationMinutes: input.escalationMinutes });
    }
    await ctx.audit({ action: 'emergency.settings.update', targetType: 'clinic', targetId: clinicId, before: before ? { responderUserIds: before.responderUserIds, escalationMinutes: before.escalationMinutes } : null, after: input });
    return settingsOut(ctx, clinicId);
  },
});

export const contactActions = [listAppContacts, listContacts, createContact, updateContact, archiveContact, restoreContact, getSettings, updateSettings];
