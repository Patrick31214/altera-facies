import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { beautyPlanItemSessions, beautyPlanItems, beautyPlanSettings, beautyPlanVersions, beautyPlans, encodeCursor, newId, patients, storedObjects, treatmentSessions, users } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { loadCountrySettings, organizationCountry } from '../../countries/index';
import { AppError } from '../../errors';
import { canOn, loadPatient, orgOf, ownScope, requireOn, wide } from '../clinical/shared';
import { countryInstallments, loadPlan, planSettings, planView, PLAN_METHODS, zPlan, zPlanStatus, zPlanPaymentStatus, type PlanRow } from '../clinical/plans';
import { patientDisplayName } from '../clinical/patients';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { brandingOf, logEvent, openSnapshot, patientChargeOut, patientPlanView, planCharges, progressOf, snapshotOf, timelineOf, zBranding, zEvent, zPatientPlan, zPatientPlanCharge } from './model';
import { firstName } from '../documents/model';
import { advanceProgress, payPlan, sendPlan } from './service';
import { PLAN_PERMS as PERM } from './permissions';

/**
 * Beauty Plan actions for the clinic: send and resend, the patient's preview, the overview
 * (timeline, versions, charges, progress), the organization's plan list, archive and restore,
 * the clinic's presentation and payment defaults, payment links opened for the patient, and
 * sessions linked to steps. Creating and editing plans are `beauty_plans.create/update`
 * (clinical/plans.ts).
 */
const TAGS = ['beauty_plans'];
const base = { tags: TAGS, auth: 'session', tenant: 'organization', scope: ownScope } as const;
const zOption = z.enum(['cash', 'card', 'per_step']);
const zMoney = z.object({ amountCents: z.number().int(), currency: z.string() });

async function planFor(ctx: ActionContext, planId: string, key: string, opts: { lock?: boolean; archived?: boolean } = {}): Promise<PlanRow> {
  const p = await loadPlan(ctx, planId, opts.lock ?? false, opts.archived ?? false);
  requireOn(ctx, key, p.clinicId, p.professionalId);
  return p;
}

export const sendPlanAction = defineAction({
  ...base,
  id: 'beauty_plans.send',
  method: 'POST',
  path: '/beauty-plans/{planId}/send',
  summary: S(
    'Enviar o Beauty Plan ao paciente (ou reenviar a versão atual por outro canal)',
    'Send the Beauty Plan to the patient (or send the current version again by another channel)',
    'Enviar el Beauty Plan al paciente (o reenviar la versión actual por otro canal)',
  ),
  permission: PERM.SEND,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'user' },
  input: z.object({ planId: zId(), channel: z.enum(['whatsapp', 'email', 'portal']) }),
  output: z.object({ plan: zPlan, delivery: z.enum(['whatsapp', 'email', 'portal']), version: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await planFor(ctx, input.planId, PERM.SEND, { lock: true });
    const patient = await loadPatient(ctx, p.patientId, { includeArchived: true });
    if (patient.deletedAt) throw new AppError('invalid_state', { details: { reason: 'patient_archived' } });
    const r = await sendPlan(ctx, p.id, input.channel, actor.userId);
    return { plan: await planView(ctx, r.plan), delivery: r.delivery, version: r.version.number };
  },
});

export const previewPlan = defineAction({
  ...base,
  id: 'beauty_plans.preview',
  method: 'GET',
  path: '/beauty-plans/{planId}/preview',
  summary: S('Pré-visualizar o Beauty Plan como o paciente vê', 'Preview the Beauty Plan as the patient sees it', 'Previsualizar el Beauty Plan como lo ve el paciente'),
  permission: PERM.READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ planId: zId(), version: z.coerce.number().int().min(1).optional() }),
  output: zPatientPlan,
  handler: async (ctx, input) => {
    const p = await planFor(ctx, input.planId, PERM.READ, { archived: true });
    const patient = await loadPatient(ctx, p.patientId, { includeArchived: true });
    const name = firstName(await patientDisplayName(ctx, patient));
    if (input.version) {
      const [v] = await ctx.tx.select().from(beautyPlanVersions).where(and(eq(beautyPlanVersions.planId, p.id), eq(beautyPlanVersions.number, input.version)));
      if (!v) throw new AppError('not_found', { details: { resource: 'beauty_plan_version' } });
      return patientPlanView(ctx, p, { number: v.number, supersededAt: v.supersededAt, snapshot: await openSnapshot(ctx.services, v) }, { locale: patient.preferredLocale, patientFirstName: name });
    }
    return patientPlanView(ctx, p, { number: p.version, supersededAt: null, snapshot: await snapshotOf(ctx, p) }, { locale: patient.preferredLocale, patientFirstName: name });
  },
});

const zVersion = z.object({
  number: z.number().int(),
  sentAt: zIso(),
  sentByName: z.string().nullable(),
  acceptedAt: zIso().nullable(),
  supersededAt: zIso().nullable(),
  supersededReason: z.string().nullable(),
  documentId: zId(),
  investment: zMoney,
});

const zClinicCharge = zPatientPlanCharge.extend({ refunded: zMoney, installments: z.number().int().nullable(), method: z.string().nullable(), createdAt: zIso() });

export const planOverview = defineAction({
  ...base,
  id: 'beauty_plans.overview',
  method: 'GET',
  path: '/beauty-plans/{planId}/overview',
  summary: S('Linha do tempo, versões, pagamentos e progresso do Beauty Plan', 'Beauty Plan timeline, versions, payments and progress', 'Línea de tiempo, versiones, pagos y progreso del Beauty Plan'),
  permission: PERM.READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ planId: zId() }),
  output: z.object({
    events: z.array(zEvent),
    versions: z.array(zVersion),
    charges: z.array(zClinicCharge),
    progress: z.array(z.object({ stepId: zId(), sessionsDone: z.number().int(), sessions: z.array(z.object({ id: zId(), startsAt: zIso(), status: z.string() })) })),
  }),
  handler: async (ctx, input) => {
    const p = await planFor(ctx, input.planId, PERM.READ, { archived: true });
    const versions = await ctx.tx
      .select({ v: beautyPlanVersions, name: users.displayName })
      .from(beautyPlanVersions)
      .leftJoin(users, eq(users.id, beautyPlanVersions.sentBy))
      .where(and(eq(beautyPlanVersions.planId, p.id), isNull(beautyPlanVersions.deletedAt)))
      .orderBy(desc(beautyPlanVersions.number));
    const charges = await planCharges(ctx.tx, p.id);
    const links = await ctx.tx
      .select({ itemId: beautyPlanItemSessions.itemId, id: treatmentSessions.id, startsAt: treatmentSessions.startsAt, status: treatmentSessions.status })
      .from(beautyPlanItemSessions)
      .innerJoin(treatmentSessions, eq(treatmentSessions.id, beautyPlanItemSessions.sessionId))
      .where(and(eq(beautyPlanItemSessions.planId, p.id), isNull(beautyPlanItemSessions.deletedAt)))
      .orderBy(treatmentSessions.startsAt);
    const progress = await progressOf(ctx.tx, p.id);
    const steps = await ctx.tx.select({ id: beautyPlanItems.id }).from(beautyPlanItems).where(and(eq(beautyPlanItems.planId, p.id), isNull(beautyPlanItems.deletedAt)));
    return {
      events: await timelineOf(ctx.tx, p.id),
      versions: versions.map(({ v, name }) => ({
        number: v.number,
        sentAt: iso(v.sentAt),
        sentByName: name ?? null,
        acceptedAt: isoOrNull(v.acceptedAt),
        supersededAt: isoOrNull(v.supersededAt),
        supersededReason: v.supersededReason,
        documentId: v.documentId,
        investment: { amountCents: v.investmentCents, currency: v.currency },
      })),
      charges: charges.map((c) => ({ ...patientChargeOut(ctx, c), refunded: { amountCents: c.refundedCents, currency: c.currency }, installments: c.installments, method: c.method, createdAt: iso(c.createdAt) })),
      progress: steps.map((s) => ({
        stepId: s.id,
        sessionsDone: progress.get(s.id)?.done ?? 0,
        sessions: links.filter((l) => l.itemId === s.id).map((l) => ({ id: l.id, startsAt: iso(l.startsAt), status: l.status })),
      })),
    };
  },
});

const zListRow = z.object({
  id: zId(),
  patientId: zId(),
  patientName: z.string(),
  clinicId: zId(),
  title: z.string(),
  status: zPlanStatus,
  paymentStatus: zPlanPaymentStatus,
  investment: zMoney,
  paid: zMoney,
  version: z.number().int(),
  validUntil: z.string().nullable(),
  sentAt: zIso().nullable(),
  updatedAt: zIso(),
  archived: z.boolean(),
});

export const listPlans = defineAction({
  ...base,
  id: 'beauty_plans.list',
  method: 'GET',
  path: '/beauty-plans',
  summary: S('Beauty Plans da clínica (por status)', 'The clinic’s Beauty Plans (by status)', 'Beauty Plans de la clínica (por estado)'),
  permission: PERM.READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ status: zPlanStatus.optional(), archived: z.enum(['true', 'false']).optional(), clinicId: zId().optional(), ...zPageInput }),
  output: z.object({ items: z.array(zListRow), nextCursor: z.string().nullable(), counts: z.record(z.string(), z.number().int()) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = orgOf(ctx);
    const clinicId = input.clinicId ?? ctx.tenant.clinicId;
    const broad = wide(ctx, PERM.READ, null) || (!!clinicId && wide(ctx, PERM.READ, clinicId));
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const scope = and(
      eq(beautyPlans.organizationId, orgId),
      clinicId ? eq(beautyPlans.clinicId, clinicId) : undefined,
      broad ? undefined : eq(beautyPlans.professionalId, actor.userId),
      input.archived === 'true' ? sql`${beautyPlans.deletedAt} is not null` : isNull(beautyPlans.deletedAt),
    );
    const rows = await ctx.tx
      .select({ plan: beautyPlans, patient: patients })
      .from(beautyPlans)
      .innerJoin(patients, eq(patients.id, beautyPlans.patientId))
      .where(and(scope, input.status ? eq(beautyPlans.status, input.status) : undefined, cursor ? sql`(${beautyPlans.updatedAt}, ${beautyPlans.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
      .orderBy(desc(beautyPlans.updatedAt), desc(beautyPlans.id))
      .limit(limit + 1);
    const counts = await ctx.tx.select({ status: beautyPlans.status, n: sql<number>`count(*)::int` }).from(beautyPlans).where(scope).groupBy(beautyPlans.status);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const items = [];
    for (const { plan: p, patient } of page) {
      items.push({
        id: p.id,
        patientId: p.patientId,
        patientName: await patientDisplayName(ctx, patient),
        clinicId: p.clinicId,
        title: p.title,
        status: p.status,
        paymentStatus: p.paymentStatus,
        investment: { amountCents: p.totalCents - p.discountCents, currency: p.currency },
        paid: { amountCents: p.paidCents - p.refundedCents, currency: p.currency },
        version: p.version,
        validUntil: p.validUntil,
        sentAt: isoOrNull(p.sentAt),
        updatedAt: iso(p.updatedAt),
        archived: p.deletedAt !== null,
      });
    }
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.plan.updatedAt), last.plan.id]) : null,
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
    };
  },
});

const ARCHIVABLE: readonly PlanRow['status'][] = ['draft', 'cancelled', 'completed', 'expired', 'declined'];

export const archivePlan = defineAction({
  ...base,
  id: 'beauty_plans.archive',
  method: 'POST',
  path: '/beauty-plans/{planId}/archive',
  summary: S('Arquivar Beauty Plan (pode ser restaurado)', 'Archive a Beauty Plan (can be restored)', 'Archivar Beauty Plan (se puede restaurar)'),
  permission: PERM.ARCHIVE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId(), reason: zReason() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPlan(ctx, input.planId, true);
    requireOn(ctx, PERM.ARCHIVE, p.clinicId, null);
    if (!ARCHIVABLE.includes(p.status)) throw new AppError('invalid_state', { details: { status: p.status, reason: 'cancel_first' } });
    const [row] = await ctx.tx.update(beautyPlans).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(beautyPlans.id, p.id)).returning();
    await logEvent(ctx.tx, p, 'archived', { type: 'user', userId: actor.userId }, { reason: input.reason });
    await ctx.audit({ action: 'beauty_plans.archive', targetType: 'beauty_plan', targetId: p.id, reason: input.reason, before: { archived: false }, after: { archived: true } });
    return planView(ctx, row!);
  },
});

export const restorePlan = defineAction({
  ...base,
  id: 'beauty_plans.restore',
  method: 'POST',
  path: '/beauty-plans/{planId}/restore',
  summary: S('Restaurar Beauty Plan arquivado', 'Restore an archived Beauty Plan', 'Restaurar Beauty Plan archivado'),
  permission: PERM.ARCHIVE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPlan(ctx, input.planId, true, true);
    requireOn(ctx, PERM.ARCHIVE, p.clinicId, null);
    if (!p.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_archived' } });
    const [row] = await ctx.tx.update(beautyPlans).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(beautyPlans.id, p.id)).returning();
    await logEvent(ctx.tx, p, 'restored', { type: 'user', userId: actor.userId }, {});
    await ctx.audit({ action: 'beauty_plans.restore', targetType: 'beauty_plan', targetId: p.id, before: { archived: true, reason: p.deletionReason }, after: { archived: false } });
    return planView(ctx, row!);
  },
});

// ── Presentation and payment defaults ─────────────────────────────────────────────────
const zSettings = z.object({
  clinicId: zId().nullable(),
  /** Whether these values come from a saved setting (else the defaults). */
  saved: z.boolean(),
  branding: zBranding,
  logoObjectId: zId().nullable(),
  accentColor: z.string().nullable(),
  defaultValidityDays: z.number().int(),
  paymentMethods: z.array(z.enum(PLAN_METHODS)),
  maxInstallments: z.number().int(),
  cashDiscountBps: z.number().int(),
  allowPerStep: z.boolean(),
  closingNote: z.string().nullable(),
  country: z.object({ maxInstallments: z.number().int(), currency: z.string(), paymentMethods: z.array(z.string()) }),
});

async function settingsOut(ctx: ActionContext, orgId: string, clinicId: string | null) {
  const s = await planSettings(ctx, orgId, clinicId);
  const country = await loadCountrySettings(ctx.tx, await organizationCountry(ctx.tx, orgId));
  return {
    clinicId,
    saved: !!s && s.clinicId === clinicId,
    branding: await brandingOf(ctx, orgId, clinicId),
    logoObjectId: s?.logoObjectId ?? null,
    accentColor: s?.accentColor ?? null,
    defaultValidityDays: s?.defaultValidityDays ?? 30,
    paymentMethods: s?.paymentMethods ?? ['pix', 'boleto', 'card'],
    maxInstallments: Math.min(s?.maxInstallments ?? country.maxInstallments, country.maxInstallments),
    cashDiscountBps: s?.cashDiscountBps ?? 0,
    allowPerStep: s?.allowPerStep ?? false,
    closingNote: s?.closingNote ?? null,
    country: { maxInstallments: country.maxInstallments, currency: country.currency, paymentMethods: [...country.paymentMethods] },
  };
}

export const getPlanSettings = defineAction({
  ...base,
  id: 'beauty_plans.settings.get',
  method: 'GET',
  path: '/beauty-plans/settings',
  summary: S('Apresentação e condições de pagamento dos Beauty Plans', 'Beauty Plans’ presentation and payment terms', 'Presentación y condiciones de pago de los Beauty Plans'),
  permission: PERM.READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId().optional() }),
  output: zSettings,
  handler: async (ctx, input) => settingsOut(ctx, orgOf(ctx), input.clinicId ?? ctx.tenant.clinicId),
});

export const updatePlanSettings = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'beauty_plans.settings.update',
  method: 'PUT',
  path: '/beauty-plans/settings',
  summary: S('Configurar a apresentação e as condições de pagamento', 'Configure the presentation and payment terms', 'Configurar la presentación y las condiciones de pago'),
  permission: PERM.SETTINGS,
  scope: (i: { clinicId?: string | null }, ctx) => (i.clinicId ? { kind: 'clinic', orgId: orgOf(ctx), clinicId: i.clinicId } : { kind: 'organization', orgId: orgOf(ctx) }),
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    clinicId: zId().nullish(),
    logoObjectId: zId().nullish(),
    accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullish(),
    defaultValidityDays: z.number().int().min(1).max(180),
    paymentMethods: z.array(z.enum(PLAN_METHODS)).min(1).max(3),
    maxInstallments: z.number().int().min(1).max(36),
    cashDiscountBps: z.number().int().min(0).max(5000),
    allowPerStep: z.boolean(),
    closingNote: z.string().trim().max(2000).nullish(),
  }),
  output: zSettings,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = orgOf(ctx);
    const clinicId = input.clinicId ?? null;
    const max = await countryInstallments(ctx, orgId);
    if (input.maxInstallments > max) throw new AppError('validation_failed', { details: { fields: { maxInstallments: 'exceeds_country_max' }, max } });
    if (input.logoObjectId) {
      const [o] = await ctx.tx.select().from(storedObjects).where(and(eq(storedObjects.id, input.logoObjectId), eq(storedObjects.organizationId, orgId), eq(storedObjects.kind, 'clinic_asset'), isNull(storedObjects.deletedAt)));
      if (!o) throw new AppError('not_found', { details: { resource: 'file' } });
    }
    const values = {
      logoObjectId: input.logoObjectId ?? null,
      accentColor: input.accentColor ? input.accentColor.toLowerCase() : null,
      defaultValidityDays: input.defaultValidityDays,
      paymentMethods: [...new Set(input.paymentMethods)],
      maxInstallments: input.paymentMethods.includes('card') ? input.maxInstallments : 1,
      cashDiscountBps: input.cashDiscountBps,
      allowPerStep: input.allowPerStep,
      closingNote: input.closingNote ?? null,
    };
    const [cur] = await ctx.tx
      .select()
      .from(beautyPlanSettings)
      .where(and(eq(beautyPlanSettings.organizationId, orgId), clinicId ? eq(beautyPlanSettings.clinicId, clinicId) : isNull(beautyPlanSettings.clinicId), isNull(beautyPlanSettings.deletedAt)))
      .for('update');
    if (cur) await ctx.tx.update(beautyPlanSettings).set(values).where(eq(beautyPlanSettings.id, cur.id));
    else await ctx.tx.insert(beautyPlanSettings).values({ id: newId(), organizationId: orgId, clinicId, ...values });
    const { id: _id, createdAt: _c, updatedAt: _u, ...before } = cur ?? ({} as Record<string, unknown>);
    await ctx.audit({ action: 'beauty_plans.settings.update', targetType: 'beauty_plan_settings', targetId: cur?.id ?? orgId, before: cur ? before : null, after: { clinicId, ...values, updatedBy: actor.userId } });
    return settingsOut(ctx, orgId, clinicId);
  },
});

// ── Payment links opened by the clinic for the patient ──────────────────────────────
export const chargePlan = defineAction({
  ...base,
  id: 'beauty_plans.charge',
  method: 'POST',
  path: '/beauty-plans/{planId}/charges',
  summary: S(
    'Gerar os links de pagamento do Beauty Plan aceito (opção escolhida pelo paciente)',
    'Create the payment links of an accepted Beauty Plan (the option the patient chose)',
    'Generar los enlaces de pago del Beauty Plan aceptado (opción elegida por el paciente)',
  ),
  permission: PERM.CHARGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId(), option: zOption, installments: z.number().int().min(1).max(36).nullish() }),
  output: z.object({ plan: zPlan, charges: z.array(zPatientPlanCharge) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await planFor(ctx, input.planId, PERM.CHARGE, { lock: true });
    const r = await payPlan(ctx, p.id, { option: input.option, installments: input.installments ?? null }, { type: 'user', userId: actor.userId });
    await ctx.audit({ action: 'beauty_plans.charge', targetType: 'beauty_plan', targetId: p.id, after: { option: input.option, installments: input.installments ?? null, charges: r.charges.map((c) => ({ id: c.id, amountCents: c.amountCents, status: c.status })) } });
    return { plan: await planView(ctx, r.plan), charges: r.charges.map((c) => patientChargeOut(ctx, c)) };
  },
});

// ── Progress: sessions linked to steps ────────────────────────────────────────────────
async function stepOf(ctx: ActionContext, p: PlanRow, itemId: string) {
  const [i] = await ctx.tx.select().from(beautyPlanItems).where(and(eq(beautyPlanItems.id, itemId), eq(beautyPlanItems.planId, p.id), isNull(beautyPlanItems.deletedAt)));
  if (!i) throw new AppError('not_found', { details: { resource: 'plan_step' } });
  return i;
}

export const linkSession = defineAction({
  ...base,
  id: 'beauty_plans.steps.link_session',
  method: 'POST',
  path: '/beauty-plans/{planId}/steps/{itemId}/sessions',
  summary: S('Vincular uma sessão a uma etapa do Beauty Plan', 'Link a session to a Beauty Plan step', 'Vincular una sesión a una etapa del Beauty Plan'),
  permission: PERM.PROGRESS,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId(), itemId: zId(), sessionId: zId() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await planFor(ctx, input.planId, PERM.PROGRESS, { lock: true });
    if (p.status === 'cancelled') throw new AppError('invalid_state', { details: { status: p.status } });
    const step = await stepOf(ctx, p, input.itemId);
    const [s] = await ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, input.sessionId), eq(treatmentSessions.organizationId, p.organizationId), isNull(treatmentSessions.deletedAt)));
    if (!s || s.patientId !== p.patientId) throw new AppError('not_found', { details: { resource: 'session' } });
    if (!canOn(ctx, 'clinical.session.read', s.clinicId, s.professionalId)) throw new AppError('permission_denied', { details: { permission: 'clinical.session.read' } });
    const [dupe] = await ctx.tx.select({ id: beautyPlanItemSessions.id }).from(beautyPlanItemSessions).where(and(eq(beautyPlanItemSessions.itemId, step.id), eq(beautyPlanItemSessions.sessionId, s.id), isNull(beautyPlanItemSessions.deletedAt)));
    if (dupe) throw new AppError('conflict', { details: { reason: 'already_linked' } });
    const id = newId();
    await ctx.tx.insert(beautyPlanItemSessions).values({ id, organizationId: p.organizationId, planId: p.id, itemId: step.id, sessionId: s.id, linkedBy: actor.userId });
    await logEvent(ctx.tx, p, 'step_linked', { type: 'user', userId: actor.userId }, { itemId: step.id, sessionId: s.id });
    const row = (await advanceProgress(ctx.tx, ctx.services, p.id, { type: 'user', userId: actor.userId }))!;
    await ctx.audit({ action: 'beauty_plans.steps.link_session', targetType: 'beauty_plan', targetId: p.id, after: { linkId: id, itemId: step.id, sessionId: s.id, status: row.status } });
    return planView(ctx, row);
  },
});

export const unlinkSession = defineAction({
  ...base,
  id: 'beauty_plans.steps.unlink_session',
  method: 'POST',
  path: '/beauty-plans/{planId}/steps/{itemId}/sessions/{sessionId}/unlink',
  summary: S('Desvincular uma sessão de uma etapa do Beauty Plan', 'Unlink a session from a Beauty Plan step', 'Desvincular una sesión de una etapa del Beauty Plan'),
  permission: PERM.PROGRESS,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId(), itemId: zId(), sessionId: zId(), reason: zReason() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await planFor(ctx, input.planId, PERM.PROGRESS, { lock: true });
    const step = await stepOf(ctx, p, input.itemId);
    const rows = await ctx.tx
      .update(beautyPlanItemSessions)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(and(eq(beautyPlanItemSessions.itemId, step.id), eq(beautyPlanItemSessions.sessionId, input.sessionId), isNull(beautyPlanItemSessions.deletedAt)))
      .returning({ id: beautyPlanItemSessions.id });
    if (rows.length === 0) throw new AppError('not_found', { details: { resource: 'plan_step_session' } });
    await logEvent(ctx.tx, p, 'step_unlinked', { type: 'user', userId: actor.userId }, { itemId: step.id, sessionId: input.sessionId, reason: input.reason });
    await ctx.audit({ action: 'beauty_plans.steps.unlink_session', targetType: 'beauty_plan', targetId: p.id, reason: input.reason, before: { linkIds: rows.map((r) => r.id), itemId: step.id, sessionId: input.sessionId } });
    return planView(ctx, await loadPlan(ctx, p.id));
  },
});

/** Plans of the patients whose sessions are listed (the session sheet shows which step it serves). */
export const plansForSession = defineAction({
  ...base,
  id: 'beauty_plans.for_session',
  method: 'GET',
  path: '/sessions/{sessionId}/beauty-plan-steps',
  summary: S('Etapas de Beauty Plan vinculadas à sessão', 'Beauty Plan steps linked to the session', 'Etapas de Beauty Plan vinculadas a la sesión'),
  permission: PERM.READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ sessionId: zId() }),
  output: z.object({ items: z.array(z.object({ planId: zId(), planTitle: z.string(), itemId: zId(), stepTitle: z.string() })) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select({ plan: beautyPlans, itemId: beautyPlanItems.id, stepTitle: beautyPlanItems.title })
      .from(beautyPlanItemSessions)
      .innerJoin(beautyPlans, eq(beautyPlans.id, beautyPlanItemSessions.planId))
      .innerJoin(beautyPlanItems, eq(beautyPlanItems.id, beautyPlanItemSessions.itemId))
      .where(and(eq(beautyPlanItemSessions.sessionId, input.sessionId), eq(beautyPlanItemSessions.organizationId, orgOf(ctx)), isNull(beautyPlanItemSessions.deletedAt), isNull(beautyPlans.deletedAt), inArray(beautyPlans.status, ['draft', 'sent', 'viewed', 'accepted', 'in_progress', 'completed'])));
    return { items: rows.filter((r) => canOn(ctx, PERM.READ, r.plan.clinicId, r.plan.professionalId)).map((r) => ({ planId: r.plan.id, planTitle: r.plan.title, itemId: r.itemId, stepTitle: r.stepTitle })) };
  },
});

export const clinicActions = [sendPlanAction, previewPlan, planOverview, listPlans, archivePlan, restorePlan, getPlanSettings, updatePlanSettings, chargePlan, linkSession, unlinkSession, plansForSession];
