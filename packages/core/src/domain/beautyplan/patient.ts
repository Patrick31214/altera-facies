import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { beautyPlans, beautyPlanVersions, documents, patients } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { writeAudit } from '../../audit/writer';
import { AppError } from '../../errors';
import { zPlanPaymentStatus, zPlanStatus, type PlanRow } from '../clinical/plans';
import { firstName, openContent, patientName } from '../documents/model';
import { openSigningRequest, signingLinkOf } from '../documents/signing';
import { PORTAL_PERMS } from '../portal/permissions';
import { enterRecord, recordsOf } from '../portal/records';
import { requirePatient } from '../portal/sessions';
import { S, iso, isoOrNull, zId, zIso } from '../shared';
import { brandingOf, latestVersion, liveVersion, openSnapshot, patientChargeOut, patientPlanView, planCharges, sentPlansOf, zBranding, zPatientPlan, zPatientPlanCharge, type VersionRow } from './model';
import { cashPrice, installments, offeredOptions, stepShares } from './money';
import { markViewed, payPlan } from './service';

/**
 * The patient's side of a Beauty Plan. Two doors to the same plan: the personal link sent by
 * WhatsApp or e-mail (`/plano/<token>` on the clinic app's origin, next to `/assinar` and
 * `/pagar`), which is the documents module's signing link, so the one-time code that unlocks
 * reading is the same one that signs; and the patient portal ("Meu plano"), where the session
 * already proves who the patient is. Payment never needs the plan's clinical content: after the
 * signature the link shows only amounts, options and charges.
 */
const TAGS = ['beauty_plans', 'public'];
const zOption = z.enum(['cash', 'card', 'per_step']);
const zToken = z.string().max(64);
const zMoney = z.object({ amountCents: z.number().int(), currency: z.string() });

const publicBase = { tags: TAGS, auth: 'public', tenant: 'none', permission: null, dbScope: 'system', audit: 'none', ai: 'never' } as const;

async function byLink(ctx: ActionContext, token: string, accessKey?: string) {
  const link = await signingLinkOf(ctx, token, accessKey);
  const [v] = await ctx.tx.select().from(beautyPlanVersions).where(and(eq(beautyPlanVersions.documentId, link.document.id), isNull(beautyPlanVersions.deletedAt)));
  if (!v) throw new AppError('not_found', { details: { resource: 'beauty_plan' } });
  const [p] = await ctx.tx.select().from(beautyPlans).where(and(eq(beautyPlans.id, v.planId), isNull(beautyPlans.deletedAt)));
  if (!p) throw new AppError('not_found', { details: { resource: 'beauty_plan' } });
  return { link, v, p };
}

async function linkAudit(ctx: ActionContext, p: PlanRow, action: string, extra: Record<string, unknown> = {}) {
  await writeAudit(ctx.tx, {
    action,
    outcome: 'success',
    actorType: 'patient',
    organizationId: p.organizationId,
    clinicId: p.clinicId,
    targetType: 'beauty_plan',
    targetId: p.id,
    ip: ctx.request.ip,
    userAgent: ctx.request.userAgent,
    requestId: ctx.request.requestId,
    metadata: { patientId: p.patientId, ...extra },
  });
}

export const publicReadPlan = defineAction({
  ...publicBase,
  id: 'public.beauty_plan.read',
  method: 'POST',
  path: '/public/beauty-plans/{token}/read',
  summary: S('Ler o Beauty Plan (link do paciente, após o código)', 'Read the Beauty Plan (patient link, after the code)', 'Leer el Beauty Plan (enlace del paciente, tras el código)'),
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken, accessKey: z.string().max(64) }),
  output: zPatientPlan,
  handler: async (ctx, input) => {
    const { link, v, p } = await byLink(ctx, input.token, input.accessKey);
    if (!v.supersededAt) await markViewed(ctx.tx, ctx.services, p.id);
    const [fresh] = await ctx.tx.select().from(beautyPlans).where(eq(beautyPlans.id, p.id));
    const content = await openContent(ctx.services, link.document);
    await linkAudit(ctx, p, 'beauty_plans.public.read', { version: v.number, signingRequestId: link.request.id });
    return patientPlanView(ctx, fresh!, { number: v.number, supersededAt: v.supersededAt, snapshot: await openSnapshot(ctx.services, v) }, { locale: link.locale, patientFirstName: firstName(content.patientName) });
  },
});

const zPayView = z.object({
  investment: zMoney,
  options: z.object({
    cash: z.object({ price: zMoney, methods: z.array(z.enum(['pix', 'boleto'])) }).nullable(),
    card: z.object({ maxInstallments: z.number().int(), installment: zMoney, firstInstallment: zMoney }).nullable(),
    perStep: z.array(z.object({ position: z.number().int(), amount: zMoney })).nullable(),
  }),
  status: zPlanPaymentStatus,
  option: zOption.nullable(),
  target: zMoney.nullable(),
  paid: zMoney,
  refunded: zMoney,
  canPay: z.boolean(),
  charges: z.array(zPatientPlanCharge),
});

const zPublicStatus = z.object({
  /** The link itself: pending (not signed yet), signed, cancelled (a newer version or a new link replaced it), expired, locked. */
  linkStatus: z.enum(['pending', 'signed', 'cancelled', 'expired', 'locked']),
  planStatus: zPlanStatus,
  branding: zBranding,
  patientFirstName: z.string(),
  version: z.number().int(),
  accepted: z.boolean(),
  acceptedAt: zIso().nullable(),
  /** Amounts and charges, once this link's version was signed (no clinical content). */
  pay: zPayView.nullable(),
});

async function payView(ctx: ActionContext, p: PlanRow, v: VersionRow) {
  const s = await openSnapshot(ctx.services, v);
  const money = (amountCents: number) => ({ amountCents, currency: s.currency });
  const options = offeredOptions(s.payment.methods, s.payment.allowPerStep, s.steps.length);
  const card = installments(s.investmentCents, s.payment.maxInstallments);
  const charges = await planCharges(ctx.tx, p.id);
  return {
    investment: money(s.investmentCents),
    options: {
      cash: options.includes('cash') ? { price: money(cashPrice(s.investmentCents, s.payment.cashDiscountBps)), methods: s.payment.methods.filter((m): m is 'pix' | 'boleto' => m !== 'card') } : null,
      card: options.includes('card') ? { maxInstallments: card.count, installment: money(card.eachCents), firstInstallment: money(card.firstCents) } : null,
      perStep: options.includes('per_step') ? stepShares(s.steps, s.investmentCents).map((x, i) => ({ position: i + 1, amount: money(x.amountCents) })) : null,
    },
    status: p.paymentStatus,
    option: p.paymentOption,
    target: p.targetCents === null ? null : money(p.targetCents),
    paid: money(p.paidCents),
    refunded: money(p.refundedCents),
    canPay: p.paymentStatus !== 'paid' && (p.status === 'accepted' || p.status === 'in_progress'),
    charges: charges.filter((c) => c.status !== 'canceled').map((c) => patientChargeOut(ctx, c)),
  };
}

async function publicStatus(ctx: ActionContext, token: string) {
  const { link, v, p } = await byLink(ctx, token);
  const content = await openContent(ctx.services, link.document);
  const accepted = p.acceptedVersion === v.number && !v.supersededAt;
  return {
    linkStatus: link.status,
    planStatus: p.status,
    branding: await brandingOf(ctx, p.organizationId, p.clinicId),
    patientFirstName: firstName(content.patientName),
    version: v.number,
    accepted,
    acceptedAt: accepted ? isoOrNull(p.acceptedAt) : null,
    pay: accepted && link.status === 'signed' ? await payView(ctx, p, v) : null,
  };
}

export const publicPlanStatus = defineAction({
  ...publicBase,
  id: 'public.beauty_plan.status',
  method: 'GET',
  path: '/public/beauty-plans/{token}',
  summary: S('Situação do Beauty Plan e pagamento (link do paciente)', 'Beauty Plan and payment status (patient link)', 'Estado del Beauty Plan y del pago (enlace del paciente)'),
  rateLimit: { max: 60, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken }),
  output: zPublicStatus,
  handler: async (ctx, input) => publicStatus(ctx, input.token),
});

export const publicPayPlan = defineAction({
  ...publicBase,
  id: 'public.beauty_plan.pay',
  method: 'POST',
  path: '/public/beauty-plans/{token}/pay',
  summary: S('Escolher a forma de pagamento e gerar o pagamento (link do paciente)', 'Choose how to pay and create the payment (patient link)', 'Elegir la forma de pago y generar el pago (enlace del paciente)'),
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken, option: zOption, installments: z.number().int().min(1).max(36).nullish() }),
  output: zPublicStatus,
  handler: async (ctx, input) => {
    const { link, v, p } = await byLink(ctx, input.token);
    if (link.status !== 'signed' || p.acceptedVersion !== v.number || v.supersededAt) throw new AppError('invalid_state', { details: { reason: 'not_accepted' } });
    const r = await payPlan(ctx, p.id, { option: input.option, installments: input.installments ?? null }, { type: 'patient' });
    await linkAudit(ctx, p, 'beauty_plans.public.pay', { option: input.option, installments: input.installments ?? null, charges: r.charges.map((c) => c.id) });
    return publicStatus(ctx, input.token);
  },
});

// ── The patient portal ("Meu plano") ─────────────────────────────────────────────────
const portalBase = { tags: ['portal', 'beauty_plans'], auth: 'patient', tenant: 'none', permission: PORTAL_PERMS.SELF, ai: 'never' } as const;

const zPortalPlanRow = z.object({
  planId: zId(),
  patientId: zId(),
  clinicName: z.string(),
  title: z.string(),
  status: zPlanStatus,
  version: z.number().int(),
  underRevision: z.boolean(),
  investment: zMoney,
  validUntil: z.string().nullable(),
  paymentStatus: zPlanPaymentStatus,
  awaitingAcceptance: z.boolean(),
  sentAt: zIso().nullable(),
});

async function portalPlan(ctx: ActionContext, patientId: string, planId: string) {
  const rec = await enterRecord(ctx, patientId);
  const [p] = await ctx.tx.select().from(beautyPlans).where(and(eq(beautyPlans.id, planId), eq(beautyPlans.patientId, rec.patientId), eq(beautyPlans.organizationId, rec.orgId), isNull(beautyPlans.deletedAt)));
  const v = p ? await latestVersion(ctx.tx, p.id) : null;
  if (!p || !v) throw new AppError('not_found', { details: { resource: 'beauty_plan' } });
  return { rec, p, v };
}

export const portalPlans = defineAction({
  ...portalBase,
  id: 'portal.beauty_plans.list',
  method: 'GET',
  path: '/portal/beauty-plans',
  summary: S('Meus planos (todas as clínicas)', 'My plans (every clinic)', 'Mis planes (todas las clínicas)'),
  audit: 'read',
  input: z.object({ patientId: zId().optional() }),
  output: z.object({ items: z.array(zPortalPlanRow) }),
  handler: async (ctx, input) => {
    const items: z.input<typeof zPortalPlanRow>[] = [];
    const today = ctx.services.now().toISOString().slice(0, 10);
    for (const patientId of recordsOf(ctx, input.patientId)) {
      const rec = await enterRecord(ctx, patientId);
      for (const p of (await sentPlansOf(ctx.tx, patientId)).slice(0, 50)) {
        const v = (await latestVersion(ctx.tx, p.id))!;
        const s = await openSnapshot(ctx.services, v);
        items.push({
          planId: p.id,
          patientId,
          clinicName: rec.clinicName,
          title: s.title,
          status: p.status,
          version: v.number,
          underRevision: !!v.supersededAt,
          investment: { amountCents: s.investmentCents, currency: s.currency },
          validUntil: s.validUntil,
          paymentStatus: p.paymentStatus,
          awaitingAcceptance: !v.supersededAt && (p.status === 'sent' || p.status === 'viewed') && !(s.validUntil && s.validUntil < today),
          sentAt: iso(v.sentAt),
        });
      }
    }
    items.sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''));
    return { items };
  },
});

export const portalGetPlan = defineAction({
  ...portalBase,
  id: 'portal.beauty_plans.get',
  method: 'GET',
  path: '/portal/patients/{patientId}/beauty-plans/{planId}',
  summary: S('Meu plano', 'My plan', 'Mi plan'),
  audit: 'read',
  input: z.object({ patientId: zId(), planId: zId() }),
  output: zPatientPlan,
  handler: async (ctx, input) => {
    const { p, v } = await portalPlan(ctx, input.patientId, input.planId);
    if (!v.supersededAt) await markViewed(ctx.tx, ctx.services, p.id);
    const [fresh] = await ctx.tx.select().from(beautyPlans).where(eq(beautyPlans.id, p.id));
    const [pt] = await ctx.tx.select().from(patients).where(eq(patients.id, p.patientId));
    return patientPlanView(ctx, fresh!, { number: v.number, supersededAt: v.supersededAt, snapshot: await openSnapshot(ctx.services, v) }, { locale: requirePatient(ctx).locale, patientFirstName: firstName(await patientName(ctx.services, pt!)) });
  },
});

/** How long a signing link opened in the portal works (never past the plan's validity). */
export const PORTAL_PLAN_SIGNING_TTL_MS = 60 * 60_000;

export const portalSignPlan = defineAction({
  ...portalBase,
  id: 'portal.beauty_plans.sign_start',
  method: 'POST',
  path: '/portal/patients/{patientId}/beauty-plans/{planId}/sign',
  summary: S('Aprovar e assinar meu plano (abre a assinatura com código)', 'Approve and sign my plan (opens signing with a code)', 'Aprobar y firmar mi plan (abre la firma con código)'),
  audit: 'mutation',
  successStatus: 201,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ patientId: zId(), planId: zId() }),
  output: z.object({ token: z.string(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const { p } = await portalPlan(ctx, input.patientId, input.planId);
    const v = await liveVersion(ctx.tx, p.id);
    const now = ctx.services.now();
    if (!v || (p.status !== 'sent' && p.status !== 'viewed')) throw new AppError('invalid_state', { details: { status: p.status } });
    const end = p.validUntil ? Date.parse(`${p.validUntil}T23:59:59.999Z`) : Number.POSITIVE_INFINITY;
    if (end <= now.getTime()) throw new AppError('invalid_state', { details: { reason: 'plan_expired' } });
    const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, v.documentId)).for('update');
    const r = await openSigningRequest(ctx, doc!, { channel: 'portal', deliveryChannel: 'portal', sentBy: null, expiresAt: new Date(Math.min(now.getTime() + PORTAL_PLAN_SIGNING_TTL_MS, end)) });
    await ctx.audit({ action: 'portal.beauty_plans.sign_start', targetType: 'beauty_plan', targetId: p.id, metadata: { patientId: p.patientId, version: v.number, signingRequestId: r.id } });
    return { token: r.token, expiresAt: iso(r.expiresAt) };
  },
});

export const portalPayPlan = defineAction({
  ...portalBase,
  id: 'portal.beauty_plans.pay',
  method: 'POST',
  path: '/portal/patients/{patientId}/beauty-plans/{planId}/pay',
  summary: S('Pagar meu plano (escolher a forma de pagamento)', 'Pay my plan (choose how to pay)', 'Pagar mi plan (elegir la forma de pago)'),
  audit: 'mutation',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ patientId: zId(), planId: zId(), option: zOption, installments: z.number().int().min(1).max(36).nullish() }),
  output: z.object({ charges: z.array(zPatientPlanCharge) }),
  handler: async (ctx, input) => {
    const { p } = await portalPlan(ctx, input.patientId, input.planId);
    const r = await payPlan(ctx, p.id, { option: input.option, installments: input.installments ?? null }, { type: 'patient' });
    await ctx.audit({ action: 'portal.beauty_plans.pay', targetType: 'beauty_plan', targetId: p.id, metadata: { patientId: p.patientId, option: input.option, installments: input.installments ?? null, charges: r.charges.map((c) => c.id) } });
    return { charges: r.charges.map((c) => patientChargeOut(ctx, c)) };
  },
});

export const patientPlanActions = [publicReadPlan, publicPlanStatus, publicPayPlan, portalPlans, portalGetPlan, portalSignPlan, portalPayPlan];
