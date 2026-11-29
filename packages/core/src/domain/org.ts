import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, newId, organizations } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { formatCnpj, normalizeCep, normalizeCnpj, normalizePhone, slugify, zBrState } from '../validators/index';
import { resolveEntitlements } from '../entitlements/resolve';
import { S, iso, okOutput, OK, pageOutput, partialShape, zId, zIso, zReason } from './shared';
import { auditPage, zAuditEvent, zAuditFilters } from './founder-org';

const TAGS = ['organization'];
const tenantOrg = { auth: 'session' as const, tenant: 'organization' as const, tags: TAGS };

const zOrganization = z.object({
  id: zId(),
  name: z.string(),
  legalName: z.string().nullable(),
  cnpj: z.string().nullable(),
  slug: z.string(),
  status: z.enum(['active', 'suspended']),
  timeZone: z.string(),
  locale: z.enum(['pt-BR', 'en', 'es']),
  createdAt: zIso(),
});

async function orgOut(ctx: ActionContext, id: string) {
  const [o] = await ctx.tx.select().from(organizations).where(and(eq(organizations.id, id), isNull(organizations.deletedAt)));
  if (!o) throw new AppError('not_found');
  const cnpj = o.cnpjCiphertext ? await ctx.services.crypto.decrypt(o.cnpjCiphertext, aadFor('organizations', 'cnpj', o.id)) : null;
  return { id: o.id, name: o.name, legalName: o.legalName, cnpj: cnpj ? formatCnpj(cnpj) : null, slug: o.slug, status: o.status, timeZone: o.timeZone, locale: o.locale, createdAt: iso(o.createdAt) };
}

export const getOrganization = defineAction({
  ...tenantOrg,
  id: 'org.organization.get',
  method: 'GET',
  path: '/org',
  summary: S('Dados da organização', 'Organization details', 'Datos de la organización'),
  permission: 'org.organization.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zOrganization,
  handler: async (ctx) => orgOut(ctx, ctx.tenant.orgId as string),
});

export const updateOrganization = defineAction({
  ...tenantOrg,
  id: 'org.organization.update',
  method: 'PATCH',
  path: '/org',
  summary: S('Editar dados da organização', 'Edit organization details', 'Editar datos de la organización'),
  permission: 'org.organization.update',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    name: z.string().trim().min(2).max(200).optional(),
    legalName: z.string().trim().max(200).nullable().optional(),
    cnpj: z.string().max(30).nullable().optional(),
    timeZone: z.string().refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz), 'invalid_time_zone').optional(),
  }),
  output: zOrganization,
  handler: async (ctx, input) => {
    const id = ctx.tenant.orgId as string;
    const before = await orgOut(ctx, id);
    const patch: Partial<typeof organizations.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.legalName !== undefined) patch.legalName = input.legalName;
    if (input.timeZone !== undefined) patch.timeZone = input.timeZone;
    if (input.cnpj !== undefined) {
      const cnpj = input.cnpj ? normalizeCnpj(input.cnpj) : null;
      if (input.cnpj && !cnpj) throw new AppError('validation_failed', { details: { fields: { cnpj: 'validation.cnpj' } } });
      patch.cnpjCiphertext = cnpj ? ctx.services.crypto.encrypt(cnpj, aadFor('organizations', 'cnpj', id)) : null;
      patch.cnpjBidx = cnpj ? ctx.services.crypto.blindIndex('cnpj', cnpj) : null;
    }
    if (Object.keys(patch).length) await ctx.tx.update(organizations).set(patch).where(eq(organizations.id, id));
    const after = await orgOut(ctx, id);
    await ctx.audit({ action: 'org.organization.update', targetType: 'organization', targetId: id, before, after });
    return after;
  },
});

// ── Units (clinics) ───────────────────────────────────────────────────────────────
const zClinic = z.object({
  id: zId(),
  name: z.string(),
  slug: z.string(),
  phone: z.string().nullable(),
  timeZone: z.string(),
  addressLine: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  cep: z.string().nullable(),
  status: z.enum(['active', 'suspended']),
  deleted: z.boolean(),
  createdAt: zIso(),
});

async function clinicOut(ctx: ActionContext, c: typeof clinics.$inferSelect) {
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    phone: c.phoneCiphertext ? await ctx.services.crypto.decrypt(c.phoneCiphertext, aadFor('clinics', 'phone', c.id)) : null,
    timeZone: c.timeZone,
    addressLine: c.addressLine,
    city: c.city,
    state: c.state,
    cep: c.cep,
    status: c.status,
    deleted: c.deletedAt !== null,
    createdAt: iso(c.createdAt),
  };
}

export const listClinics = defineAction({
  ...tenantOrg,
  id: 'org.clinic.list',
  method: 'GET',
  path: '/org/clinics',
  summary: S('Listar unidades', 'List units', 'Listar unidades'),
  permission: 'org.clinic.read',
  scope: (_i, ctx) => (ctx.tenant.clinicId ? { kind: 'clinic', orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId } : { kind: 'organization', orgId: ctx.tenant.orgId as string }),
  audit: 'none',
  ai: 'read',
  input: z.object({ view: z.enum(['current', 'deleted']).default('current') }),
  output: z.object({ items: z.array(zClinic), limit: z.number().int().nullable() }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(clinics)
      .where(
        and(
          eq(clinics.organizationId, ctx.tenant.orgId as string),
          input.view === 'deleted' ? isNotNull(clinics.deletedAt) : isNull(clinics.deletedAt),
          ctx.tenant.clinicId ? eq(clinics.id, ctx.tenant.clinicId) : undefined,
        ),
      )
      .orderBy(asc(clinics.name))
      .limit(500);
    const ent = await resolveEntitlements(ctx.tx, ctx.tenant.orgId as string);
    return { items: await Promise.all(rows.map((c) => clinicOut(ctx, c))), limit: ent.limits['limit.units'] ?? null };
  },
});

const zClinicFields = {
  name: z.string().trim().min(2).max(200),
  phone: z.string().max(30).nullable().optional(),
  timeZone: z.string().refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz), 'invalid_time_zone').optional(),
  addressLine: z.string().trim().max(300).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  state: zBrState().nullable().optional(),
  cep: z.string().max(10).nullable().optional(),
};

function normalizedClinicFields(ctx: ActionContext, id: string, input: Partial<{ phone: string | null; cep: string | null }>) {
  const out: Partial<typeof clinics.$inferInsert> = {};
  if (input.phone !== undefined) {
    const phone = input.phone ? normalizePhone(input.phone) : null;
    if (input.phone && !phone) throw new AppError('validation_failed', { details: { fields: { phone: 'validation.phone' } } });
    out.phoneCiphertext = phone ? ctx.services.crypto.encrypt(phone, aadFor('clinics', 'phone', id)) : null;
    out.phoneBidx = phone ? ctx.services.crypto.blindIndex('phone', phone) : null;
  }
  if (input.cep !== undefined) {
    const cep = input.cep ? normalizeCep(input.cep) : null;
    if (input.cep && !cep) throw new AppError('validation_failed', { details: { fields: { cep: 'validation.cep' } } });
    out.cep = cep;
  }
  return out;
}

export const createClinic = defineAction({
  ...tenantOrg,
  id: 'org.clinic.create',
  method: 'POST',
  path: '/org/clinics',
  summary: S('Criar uma unidade', 'Create a unit', 'Crear una unidad'),
  permission: 'org.clinic.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zClinicFields),
  output: zClinic,
  handler: async (ctx, input) => {
    const orgId = ctx.tenant.orgId as string;
    const ent = await resolveEntitlements(ctx.tx, orgId);
    const limit = ent.limits['limit.units'];
    const current = await ctx.tx.select({ id: clinics.id }).from(clinics).where(and(eq(clinics.organizationId, orgId), isNull(clinics.deletedAt)));
    if (limit !== null && limit !== undefined && current.length >= limit) {
      throw new AppError('permission_denied', { details: { entitlement: 'limit.units', limit } });
    }
    const id = newId();
    let slug = slugify(input.name) || 'unidade';
    for (let i = 2; ; i++) {
      const [taken] = await ctx.tx.select({ id: clinics.id }).from(clinics).where(and(eq(clinics.organizationId, orgId), eq(clinics.slug, slug), isNull(clinics.deletedAt)));
      if (!taken) break;
      slug = `${slugify(input.name)}-${i}`;
    }
    const [org] = await ctx.tx.select({ tz: organizations.timeZone }).from(organizations).where(eq(organizations.id, orgId));
    const [row] = await ctx.tx
      .insert(clinics)
      .values({
        id,
        organizationId: orgId,
        name: input.name,
        slug,
        timeZone: input.timeZone ?? org?.tz ?? 'America/Sao_Paulo',
        addressLine: input.addressLine ?? null,
        city: input.city ?? null,
        state: input.state ?? null,
        ...normalizedClinicFields(ctx, id, input),
      })
      .returning();
    const after = await clinicOut(ctx, row!);
    await ctx.audit({ action: 'org.clinic.create', targetType: 'clinic', targetId: id, clinicId: id, after });
    return after;
  },
});

export const updateClinic = defineAction({
  ...tenantOrg,
  id: 'org.clinic.update',
  method: 'PATCH',
  path: '/org/clinics/{clinicId}',
  summary: S('Editar uma unidade', 'Edit a unit', 'Editar una unidad'),
  permission: 'org.clinic.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ clinicId: zId() }).extend(partialShape(zClinicFields)),
  output: zClinic,
  handler: async (ctx, input) => {
    const [c] = await ctx.tx.select().from(clinics).where(and(eq(clinics.id, input.clinicId), eq(clinics.organizationId, ctx.tenant.orgId as string), isNull(clinics.deletedAt)));
    if (!c) throw new AppError('not_found');
    const before = await clinicOut(ctx, c);
    const patch: Partial<typeof clinics.$inferInsert> = normalizedClinicFields(ctx, c.id, input);
    for (const k of ['name', 'timeZone', 'addressLine', 'city', 'state'] as const) {
      if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
    }
    const [row] = await ctx.tx.update(clinics).set(patch).where(eq(clinics.id, c.id)).returning();
    const after = await clinicOut(ctx, row!);
    await ctx.audit({ action: 'org.clinic.update', targetType: 'clinic', targetId: c.id, clinicId: c.id, before, after });
    return after;
  },
});

export const deleteClinic = defineAction({
  ...tenantOrg,
  id: 'org.clinic.delete',
  method: 'POST',
  path: '/org/clinics/{clinicId}/delete',
  summary: S('Arquivar uma unidade (recuperável)', 'Archive a unit (restorable)', 'Archivar una unidad (recuperable)'),
  permission: 'org.clinic.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ clinicId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const r = await ctx.tx
      .update(clinics)
      .set({ deletedAt: ctx.services.now(), deletionReason: input.reason })
      .where(and(eq(clinics.id, input.clinicId), eq(clinics.organizationId, ctx.tenant.orgId as string), isNull(clinics.deletedAt)))
      .returning({ id: clinics.id });
    if (!r.length) throw new AppError('not_found');
    await ctx.audit({ action: 'org.clinic.delete', targetType: 'clinic', targetId: input.clinicId, clinicId: input.clinicId, reason: input.reason });
    ctx.services.permissions.invalidate('*');
    return OK;
  },
});

export const restoreClinic = defineAction({
  ...tenantOrg,
  id: 'org.clinic.restore',
  method: 'POST',
  path: '/org/clinics/{clinicId}/restore',
  summary: S('Restaurar uma unidade', 'Restore a unit', 'Restaurar una unidad'),
  permission: 'org.clinic.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ clinicId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const r = await ctx.tx
      .update(clinics)
      .set({ deletedAt: null })
      .where(and(eq(clinics.id, input.clinicId), eq(clinics.organizationId, ctx.tenant.orgId as string), isNotNull(clinics.deletedAt)))
      .returning({ id: clinics.id });
    if (!r.length) throw new AppError('not_found');
    await ctx.audit({ action: 'org.clinic.restore', targetType: 'clinic', targetId: input.clinicId, clinicId: input.clinicId });
    ctx.services.permissions.invalidate('*');
    return OK;
  },
});

export const orgAudit = defineAction({
  ...tenantOrg,
  id: 'org.audit.list',
  method: 'GET',
  path: '/org/audit',
  summary: S('Registro de auditoria da organização', 'The organization’s audit log', 'Registro de auditoría de la organización'),
  tags: ['organization', 'audit'],
  permission: 'org.audit.read',
  scope: (_i, ctx) => (ctx.tenant.clinicId ? { kind: 'clinic', orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId } : { kind: 'organization', orgId: ctx.tenant.orgId as string }),
  audit: 'read',
  ai: 'read',
  input: z.object(zAuditFilters),
  output: pageOutput(zAuditEvent),
  handler: async (ctx, input) => auditPage(ctx.tx, { ...input, organizationId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId }),
});

export const orgActions = [getOrganization, updateOrganization, listClinics, createClinic, updateClinic, deleteClinic, restoreClinic, orgAudit];
