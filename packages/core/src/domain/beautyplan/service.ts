import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  beautyPlanItemSessions,
  beautyPlanVersions,
  beautyPlans,
  clinics,
  documents,
  newId,
  organizations,
  patientDocuments,
  patients,
  treatmentSessions,
  withContext,
  type paymentCharges,
  type Tx,
} from '@af/db';
import type { ActionContext, Services } from '../../actions/types';
import { writeAudit } from '../../audit/writer';
import { taxIdType } from '../../countries/index';
import { requireEntitlement } from '../../entitlements/resolve';
import { AppError } from '../../errors';
import { L, type Locale } from '../../i18n/index';
import { formatMoney } from '../../money/index';
import { onChargeStatus } from '../../payments/service';
import { defineNotificationCategory, notify } from '../../platform/notifications';
import { patientMessenger } from '../../platform/patient-messenger';
import { patientNotifier } from '../../platform/patient-notifier';
import { openText } from '../clinical/crypto';
import { documentTypeOf } from '../clinical/identity';
import { onSessionStatusChanged } from '../clinical/sessions';
import { planItems, planSettings, registerPlanLifecycle, type PlanRow } from '../clinical/plans';
import { createDocument, firstName, partyOf, patientIdDocument, patientName, type DocumentContent } from '../documents/model';
import { closePendingRequests, onPatientDocumentSigned, openSigningRequest } from '../documents/signing';
import { fmt, formatDate, formatDateTime, TX } from '../documents/texts';
import { patientEmail } from '../messaging/store';
import { cancelOpenCharge, openPatientCharge } from '../payments';
import { REGIONS } from '../voice/regions';
import { creditBefore, latestVersion, liveVersion, logEvent, openSnapshot, OPEN_CHARGE_STATUSES, planCharges, sealSnapshot, snapshotOf, collected, type PlanSnapshot } from './model';
import { applyCredit, cashPrice, chargeKey, installments, offeredOptions, parseChargeKey, paymentStatusOf, stepShares, type PayOption } from './money';
import { BT } from './texts';

/**
 * The Beauty Plan's lifecycle: sending freezes a version and issues its acceptance document (the
 * patient signs it with the documents module's one-time code), a revision supersedes what the
 * patient could still act on, the signature accepts the plan, payment charges are opened on the
 * clinic's receiving account (Build 4) and their status flows back here, and sessions linked to
 * the steps move the plan to "in progress" and "completed".
 */
export const PLAN_CATEGORY = defineNotificationCategory({
  key: 'beauty_plans.updates',
  label: L('Beauty Plans', 'Beauty Plans', 'Beauty Plans'),
  description: L(
    'Quando um paciente aprova um Beauty Plan e quando os pagamentos do plano são recebidos, recusados ou estornados.',
    'When a patient approves a Beauty Plan and when the plan’s payments are received, declined or refunded.',
    'Cuando un paciente aprueba un Beauty Plan y cuando los pagos del plan se reciben, rechazan o reembolsan.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

type Actor = { type: 'user' | 'patient' | 'system'; userId?: string | null };
type ChargeRow = typeof paymentCharges.$inferSelect;

export const planLink = (p: Pick<PlanRow, 'id' | 'patientId'>) => `/pacientes/${p.patientId}/planos/${p.id}`;
export const portalPlanLink = (planId: string) => `/plano?plano=${planId}`;
export const publicPlanUrl = (appUrl: string, token: string) => new URL(`/plano/${token}`, appUrl).toString();

const later = (fn: () => Promise<void>) => void setTimeout(() => void fn().catch(() => undefined), 1_500);

async function lockPlan(tx: Tx, planId: string): Promise<PlanRow | null> {
  const [p] = await tx.select().from(beautyPlans).where(eq(beautyPlans.id, planId)).for('update');
  return p ?? null;
}

async function clinicTz(tx: Tx, clinicId: string): Promise<string> {
  const [c] = await tx.select({ tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, clinicId));
  return c?.tz ?? 'UTC';
}

const localToday = (now: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ── The acceptance document ────────────────────────────────────────────────────────────
export function documentContent(s: PlanSnapshot, o: { locale: Locale; party: Awaited<ReturnType<typeof partyOf>>; patientName: string; patientDocument: string | null; issuedAt: Date }): DocumentContent {
  const { locale, party } = o;
  const m = (cents: number) => formatMoney(cents, s.currency, locale);
  const card = installments(s.investmentCents, s.payment.maxInstallments);
  const options = offeredOptions(s.payment.methods, s.payment.allowPerStep, s.steps.length);
  const cashMethods = s.payment.methods.filter((x) => x !== 'card').map((x) => (x === 'pix' ? BT.methodPix[locale] : BT.methodBoleto[locale]));
  const terms = [
    ...(options.includes('cash') ? [fmt(BT.payCash, locale, { methods: cashMethods.join(BT.or[locale]), amount: m(cashPrice(s.investmentCents, s.payment.cashDiscountBps)) })] : []),
    ...(options.includes('card') ? [fmt(BT.payCard, locale, { n: card.count, each: m(card.eachCents) })] : []),
    ...(options.includes('per_step') ? [fmt(BT.payPerStep, locale)] : []),
  ];
  const stepItems = s.steps.map((x, i) => {
    const parts = [
      fmt(BT.stepLine, locale, { n: i + 1, title: x.title }),
      ...(x.plannedFor ? [formatDate(x.plannedFor, locale, party.timeZone)] : []),
      ...(x.regionIds.length ? [fmt(BT.regions, locale, { list: x.regionIds.map((r) => REGIONS.find((g) => g.id === r)?.label[locale] ?? r).join(', ') })] : []),
      fmt(BT.sessions, locale, { n: x.sessions }),
      m(x.priceCents),
    ];
    return `${parts.join(' · ')}${x.description ? ` — ${x.description}` : ''}`;
  });
  return {
    v: 1,
    header: { name: party.clinicName, lines: [...party.address, ...(party.taxId ? [party.taxId] : [])] },
    title: fmt(BT.docTitle, locale, { title: s.title }),
    facts: [
      { label: TX.patient[locale], value: o.patientName },
      ...(o.patientDocument ? [{ label: TX.patientDocument[locale], value: o.patientDocument }] : []),
      ...(s.professionalName ? [{ label: TX.professional[locale], value: s.professionalName }] : []),
      { label: TX.issuedAt[locale], value: formatDate(o.issuedAt, locale, party.timeZone) },
      ...(s.validUntil ? [{ label: BT.validUntil[locale], value: formatDate(s.validUntil, locale, party.timeZone) }] : []),
      { label: BT.version[locale], value: String(s.number) },
    ],
    blocks: [
      ...(s.intro ? [{ kind: 'paragraph' as const, text: s.intro }] : []),
      ...(s.goals.length ? [{ kind: 'heading' as const, text: BT.goals[locale] }, { kind: 'bullets' as const, items: s.goals.map((g) => (g.description ? `${g.title} — ${g.description}` : g.title)) }] : []),
      { kind: 'heading' as const, text: BT.steps[locale] },
      { kind: 'bullets' as const, items: stepItems },
      { kind: 'heading' as const, text: BT.investment[locale] },
      { kind: 'paragraph' as const, text: fmt(BT.investmentLine, locale, { total: m(s.totalCents), discount: m(s.discountCents), investment: m(s.investmentCents) }) },
      ...(terms.length ? [{ kind: 'heading' as const, text: BT.paymentTerms[locale] }, { kind: 'bullets' as const, items: terms }] : []),
      ...(s.considerations ? [{ kind: 'heading' as const, text: BT.considerations[locale] }, { kind: 'paragraph' as const, text: s.considerations }] : []),
      ...(s.closingNote ? [{ kind: 'paragraph' as const, text: s.closingNote }] : []),
      { kind: 'heading' as const, text: BT.important[locale] },
      { kind: 'paragraph' as const, text: BT.disclaimer[locale] },
    ],
    closing: BT.closing[locale],
    signers: [{ role: TX.patient[locale], name: o.patientName, method: TX.signerPatientMethod[locale] }],
    timeZone: party.timeZone,
    patientName: o.patientName,
    patientDocument: o.patientDocument,
  };
}

/** Freezes the plan as version `plan.version` and issues its acceptance document. */
async function issueVersion(ctx: ActionContext, p: PlanRow, sentBy: string | null) {
  const [patient] = await ctx.tx.select().from(patients).where(eq(patients.id, p.patientId));
  if (!patient || patient.deletedAt) throw new AppError('invalid_state', { details: { reason: 'patient_archived' } });
  const snapshot = await snapshotOf(ctx, p);
  const party = await partyOf(ctx.tx, ctx.services, p.organizationId, p.clinicId);
  const name = await patientName(ctx.services, patient);
  const idDoc = await patientIdDocument(ctx.tx, ctx.services, patient);
  const now = ctx.services.now();
  const docId = newId();
  const content = documentContent(snapshot, { locale: patient.preferredLocale, party, patientName: name, patientDocument: idDoc, issuedAt: now });
  const doc = await createDocument(ctx, docId, {
    orgId: p.organizationId,
    clinicId: p.clinicId,
    patientId: p.patientId,
    templateId: null,
    templateVersionId: null,
    procedureId: null,
    sessionId: null,
    recordId: null,
    recordContentHash: null,
    kind: 'contract',
    locale: patient.preferredLocale,
    consentPurposes: [],
    requiresPatientSignature: true,
    requiresProfessionalSignature: false,
    professionalId: p.professionalId,
    content,
    party,
  });
  const versionId = newId();
  const sealed = sealSnapshot(ctx.services, versionId, snapshot);
  const [v] = await ctx.tx
    .insert(beautyPlanVersions)
    .values({ id: versionId, organizationId: p.organizationId, planId: p.id, number: p.version, contentCiphertext: sealed.ciphertext, contentSha256: sealed.sha256, investmentCents: snapshot.investmentCents, currency: snapshot.currency, documentId: doc.id, sentAt: now, sentBy })
    .returning();
  return { version: v!, document: doc, patient, firstName: firstName(name), party };
}

/**
 * Sends the plan (a draft becomes a frozen version) or sends the current version again by
 * another channel (a new link; the previous one stops working). WhatsApp and e-mail carry a
 * personal link to the public page; the portal announces it in the patient's inbox and devices.
 */
export async function sendPlan(ctx: ActionContext, planId: string, channel: 'whatsapp' | 'email' | 'portal', actorUserId: string) {
  const p = (await lockPlan(ctx.tx, planId))!;
  await requireEntitlement(ctx.tx, p.organizationId, 'module.beauty_plan');
  const resend = p.status === 'sent' || p.status === 'viewed';
  if (!resend && p.status !== 'draft') throw new AppError('invalid_state', { details: { status: p.status } });
  const now = ctx.services.now();
  const tz = await clinicTz(ctx.tx, p.clinicId);
  const today = localToday(now, tz);
  let plan = p;
  let issued: Awaited<ReturnType<typeof issueVersion>> | null = null;
  if (!resend) {
    const items = await planItems(ctx, p.id);
    if (items.length === 0) throw new AppError('validation_failed', { details: { fields: { items: 'plan_without_steps' } } });
    if (p.validUntil && p.validUntil < today) throw new AppError('validation_failed', { details: { fields: { validUntil: 'in_the_past' } } });
    if (!p.validUntil) {
      const s = await planSettings(ctx, p.organizationId, p.clinicId);
      [plan] = (await ctx.tx.update(beautyPlans).set({ validUntil: addDays(today, s?.defaultValidityDays ?? 30) }).where(eq(beautyPlans.id, p.id)).returning()) as [PlanRow];
    }
    issued = await issueVersion(ctx, plan, actorUserId);
  }
  const version = issued?.version ?? (await liveVersion(ctx.tx, p.id));
  if (!version) throw new AppError('invalid_state', { details: { reason: 'no_version' } });
  const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, version.documentId));
  const [patient] = issued ? [issued.patient] : await ctx.tx.select().from(patients).where(eq(patients.id, p.patientId));
  const party = issued?.party ?? (await partyOf(ctx.tx, ctx.services, p.organizationId, p.clinicId));
  const first = issued?.firstName ?? firstName(await patientName(ctx.services, patient!));
  const locale = patient!.preferredLocale;
  const expiresAt = new Date(Math.max(Date.parse(`${plan.validUntil ?? addDays(today, 30)}T23:59:59.999Z`), now.getTime() + 3_600_000));
  let delivery: 'whatsapp' | 'email' | 'portal';
  let requestId: string | null = null;
  if (channel === 'portal') {
    await closePendingRequests(ctx, doc!.id, { reason: 'replaced', by: actorUserId });
    const sent = await patientMessenger().send(ctx, {
      orgId: p.organizationId,
      clinicId: p.clinicId,
      patientId: p.patientId,
      purpose: 'beauty_plan',
      text: fmt(BT.portalMessage, locale, { firstName: first, clinic: party.clinicName }),
      portalLink: portalPlanLink(p.id),
      preferredChannel: 'portal',
      source: { type: 'beauty_plan', id: version.id },
      actorUserId,
    });
    delivery = sent.channel;
  } else {
    const r = await openSigningRequest(ctx, doc!, { channel, expiresAt, sentBy: actorUserId, cancelledBy: actorUserId });
    requestId = r.id;
    const url = publicPlanUrl(ctx.services.config.appUrl, r.token);
    const params = { firstName: first, clinic: party.clinicName, url, expires: formatDateTime(expiresAt, locale, party.timeZone) };
    const sent = await patientMessenger().send(ctx, {
      orgId: p.organizationId,
      clinicId: p.clinicId,
      patientId: p.patientId,
      purpose: 'beauty_plan',
      text: fmt(BT.linkMessage, locale, params),
      template: { key: 'beauty_plan_link', params: [first, party.clinicName, url] },
      portalLink: portalPlanLink(p.id),
      preferredChannel: channel,
      source: { type: 'beauty_plan', id: r.id },
      actorUserId,
    });
    delivery = sent.channel;
  }
  const [row] = await ctx.tx
    .update(beautyPlans)
    .set(resend ? { sentChannel: channel } : { status: 'sent', sentAt: now, sentChannel: channel, viewedAt: null, decidedAt: null })
    .where(eq(beautyPlans.id, p.id))
    .returning();
  await logEvent(ctx.tx, row!, resend ? 'resent' : 'sent', { type: 'user', userId: actorUserId }, { channel, delivery, versionId: version.id, signingRequestId: requestId });
  await ctx.audit({ action: resend ? 'beauty_plans.resend' : 'beauty_plans.send', targetType: 'beauty_plan', targetId: p.id, before: { status: p.status }, after: { status: row!.status, version: version.number, channel, delivery, documentId: version.documentId } });
  return { plan: row!, version, delivery };
}

/** Everything the patient could still act on for the plan stops working (links, unpaid charges). */
async function withdraw(ctx: ActionContext, p: PlanRow, reason: 'revised' | 'cancelled') {
  const by = ctx.actor?.userId ?? null;
  const now = ctx.services.now();
  const v = await liveVersion(ctx.tx, p.id);
  if (v) {
    await closePendingRequests(ctx, v.documentId, { reason, by });
    await ctx.tx.update(beautyPlanVersions).set({ supersededAt: now, supersededReason: reason }).where(eq(beautyPlanVersions.id, v.id));
    await ctx.tx
      .update(documents)
      .set({ deletedAt: now, deletedBy: by, deletionReason: reason === 'revised' ? 'beauty_plan_revised' : 'beauty_plan_cancelled' })
      .where(and(eq(documents.id, v.documentId), isNull(documents.patientSignedAt), isNull(documents.deletedAt)));
  }
  for (const c of await planCharges(ctx.tx, p.id)) {
    if (c.status === 'pending' || c.status === 'requires_action' || c.status === 'failed') await cancelOpenCharge(ctx, c);
  }
  return v;
}

async function recomputePayment(tx: Tx, planId: string, target: number | null | undefined): Promise<PlanRow> {
  const charges = await planCharges(tx, planId);
  const c = collected(charges);
  const [cur] = await tx.select().from(beautyPlans).where(eq(beautyPlans.id, planId));
  const targetCents = target === undefined ? cur!.targetCents : target;
  const [row] = await tx
    .update(beautyPlans)
    .set({ paidCents: c.paidCents, refundedCents: c.refundedCents, paymentStatus: paymentStatusOf({ targetCents, paidCents: c.paidCents, refundedCents: c.refundedCents }) })
    .where(eq(beautyPlans.id, planId))
    .returning();
  return row!;
}

registerPlanLifecycle({
  async revise(ctx, p) {
    const v = await withdraw(ctx, p, 'revised');
    await ctx.tx.update(beautyPlans).set({ status: 'draft', paymentOption: null, targetCents: null }).where(eq(beautyPlans.id, p.id));
    await recomputePayment(ctx.tx, p.id, null);
    await logEvent(ctx.tx, p, 'revised', { type: 'user', userId: ctx.actor?.userId }, { fromStatus: p.status, supersededVersion: v?.number ?? null });
  },
  async cancelled(ctx, p, reason) {
    await withdraw(ctx, p, 'cancelled');
    await recomputePayment(ctx.tx, p.id, undefined);
    await logEvent(ctx.tx, p, 'cancelled', { type: 'user', userId: ctx.actor?.userId }, { reason });
  },
  async saved(ctx, p, created) {
    if (created) await logEvent(ctx.tx, p, 'created', { type: 'user', userId: ctx.actor?.userId }, { aiProposalId: p.aiProposalId });
  },
});

/** The patient opened the plan (public link or portal): sent → viewed. */
export async function markViewed(tx: Tx, services: Pick<Services, 'now'>, planId: string): Promise<void> {
  const p = await lockPlan(tx, planId);
  if (!p || p.status !== 'sent') return;
  const [row] = await tx.update(beautyPlans).set({ status: 'viewed', viewedAt: services.now() }).where(eq(beautyPlans.id, p.id)).returning();
  await logEvent(tx, row!, 'viewed', { type: 'patient' });
}

async function teamOf(tx: Tx, p: PlanRow): Promise<string[]> {
  const v = await latestVersion(tx, p.id);
  return [...new Set([p.professionalId, ...(v?.sentBy ? [v.sentBy] : [])])];
}

async function patientLabel(tx: Tx, services: Pick<Services, 'crypto'>, patientId: string): Promise<string> {
  const [pt] = await tx.select().from(patients).where(eq(patients.id, patientId));
  return pt ? patientName(services, pt) : '';
}

// ── Acceptance: the patient signed the version's document ──────────────────────────────
onPatientDocumentSigned(async (ctx, e) => {
  const [v] = await ctx.tx.select().from(beautyPlanVersions).where(and(eq(beautyPlanVersions.documentId, e.document.id), isNull(beautyPlanVersions.deletedAt)));
  if (!v || v.supersededAt) return;
  const p = await lockPlan(ctx.tx, v.planId);
  if (!p || (p.status !== 'sent' && p.status !== 'viewed')) return;
  await ctx.tx.update(beautyPlanVersions).set({ acceptedAt: e.signedAt }).where(eq(beautyPlanVersions.id, v.id));
  const [row] = await ctx.tx
    .update(beautyPlans)
    .set({ status: 'accepted', acceptedAt: e.signedAt, acceptedVersion: v.number, decidedAt: e.signedAt, viewedAt: p.viewedAt ?? e.signedAt })
    .where(eq(beautyPlans.id, p.id))
    .returning();
  const snapshot = await openSnapshot(ctx.services, v);
  const charges = await planCharges(ctx.tx, p.id);
  // Nothing left to pay (a free plan, or earlier versions already collected it all).
  const target = snapshot.investmentCents <= creditBefore(charges, v.number) ? snapshot.investmentCents : null;
  const updated = await recomputePayment(ctx.tx, p.id, target);
  if (target !== null) await ctx.tx.update(beautyPlans).set({ targetCents: target }).where(eq(beautyPlans.id, p.id));
  await logEvent(ctx.tx, row!, 'accepted', { type: 'patient' }, { documentId: e.document.id, signingRequestId: e.requestId, sha256: e.sha256, paymentStatus: updated.paymentStatus });
  await writeAudit(ctx.tx, { action: 'beauty_plans.accepted', outcome: 'success', actorType: 'patient', organizationId: p.organizationId, clinicId: p.clinicId, targetType: 'beauty_plan', targetId: p.id, ip: ctx.request.ip, userAgent: ctx.request.userAgent, requestId: ctx.request.requestId, before: { status: p.status }, after: { status: 'accepted', version: v.number, documentId: e.document.id } });
  await notify(ctx, {
    userIds: await teamOf(ctx.tx, p),
    category: PLAN_CATEGORY.key,
    orgId: p.organizationId,
    clinicId: p.clinicId,
    title: BT.acceptedTitle,
    body: BT.acceptedBody,
    params: { patient: await patientLabel(ctx.tx, ctx.services, p.patientId), title: p.title },
    link: planLink(p),
    source: { type: 'beauty_plan_accepted', id: v.id },
  });
});

// ── Payments: a charge of the plan changed ──────────────────────────────────────────────
const EVENT_OF: Partial<Record<ChargeRow['status'], 'payment_paid' | 'payment_failed' | 'payment_refunded' | 'payment_expired' | 'charge_canceled'>> = {
  paid: 'payment_paid',
  failed: 'payment_failed',
  refunded: 'payment_refunded',
  partially_refunded: 'payment_refunded',
  expired: 'payment_expired',
  canceled: 'charge_canceled',
};

onChargeStatus('beauty_plan', async (tx, services, { charge, previousStatus }) => {
  if (!charge.sourceId) return;
  const p = await lockPlan(tx, charge.sourceId);
  if (!p) return;
  const row = await recomputePayment(tx, p.id, undefined);
  const kind = charge.status === 'paid' && previousStatus === 'disputed' ? null : EVENT_OF[charge.status];
  if (!kind) return;
  const amount = charge.status === 'refunded' || charge.status === 'partially_refunded' ? charge.refundedCents : charge.amountCents;
  await logEvent(tx, row, kind, { type: 'system' }, { chargeId: charge.id, amountCents: amount, currency: charge.currency, paymentStatus: row.paymentStatus });
  if (kind === 'payment_expired' || kind === 'charge_canceled') return;
  const ctx = { tx, services, afterCommit: later };
  const money = { pt: formatMoney(amount, charge.currency, 'pt-BR'), en: formatMoney(amount, charge.currency, 'en'), es: formatMoney(amount, charge.currency, 'es') };
  const title = kind === 'payment_paid' ? BT.paidTitle : kind === 'payment_failed' ? BT.failedTitle : BT.refundedTitle;
  await notify(ctx, {
    userIds: await teamOf(tx, p),
    category: PLAN_CATEGORY.key,
    orgId: p.organizationId,
    clinicId: p.clinicId,
    title: L(fmt(title, 'pt-BR', { amount: money.pt }), fmt(title, 'en', { amount: money.en }), fmt(title, 'es', { amount: money.es })),
    body: BT.paymentBody,
    params: { patient: await patientLabel(tx, services, p.patientId), title: p.title },
    link: planLink(p),
    source: { type: `beauty_plan_${kind}`, id: `${charge.id}:${charge.status}:${charge.refundedCents}` },
  });
  await patientNotifier()?.notify(ctx, { orgId: p.organizationId, clinicId: p.clinicId, patientId: p.patientId, purpose: 'beauty_plan', link: portalPlanLink(p.id), source: { type: `beauty_plan.${charge.status}`, id: `${charge.id}:${charge.refundedCents}` } });
});

// ── Progress: sessions linked to the steps ───────────────────────────────────────────────
/** accepted → in progress when a linked session starts; → completed when every step has its sessions done. */
export async function advanceProgress(tx: Tx, services: Pick<Services, 'now'>, planId: string, actor: Actor): Promise<PlanRow | null> {
  const p = await lockPlan(tx, planId);
  if (!p || p.deletedAt || (p.status !== 'accepted' && p.status !== 'in_progress')) return p;
  const rows = await tx
    .select({ itemId: beautyPlanItemSessions.itemId, status: treatmentSessions.status })
    .from(beautyPlanItemSessions)
    .innerJoin(treatmentSessions, eq(treatmentSessions.id, beautyPlanItemSessions.sessionId))
    .where(and(eq(beautyPlanItemSessions.planId, p.id), isNull(beautyPlanItemSessions.deletedAt), isNull(treatmentSessions.deletedAt)));
  const now = services.now();
  let cur = p;
  if (cur.status === 'accepted' && rows.some((r) => r.status === 'in_progress' || r.status === 'completed')) {
    [cur] = (await tx.update(beautyPlans).set({ status: 'in_progress', startedAt: now }).where(eq(beautyPlans.id, p.id)).returning()) as [PlanRow];
    await logEvent(tx, cur, 'started', actor);
  }
  const items = await planItems({ tx }, p.id);
  const done = (id: string) => rows.filter((r) => r.itemId === id && r.status === 'completed').length;
  if (cur.status === 'in_progress' && items.length > 0 && items.every((i) => done(i.id) >= i.sessions)) {
    [cur] = (await tx.update(beautyPlans).set({ status: 'completed', completedAt: now }).where(eq(beautyPlans.id, p.id)).returning()) as [PlanRow];
    await logEvent(tx, cur, 'completed', actor);
  }
  return cur;
}

onSessionStatusChanged(async (ctx, session) => {
  if (session.status !== 'in_progress' && session.status !== 'completed') return;
  const links = await ctx.tx.select({ planId: beautyPlanItemSessions.planId }).from(beautyPlanItemSessions).where(and(eq(beautyPlanItemSessions.sessionId, session.id), isNull(beautyPlanItemSessions.deletedAt)));
  for (const planId of new Set(links.map((l) => l.planId))) await advanceProgress(ctx.tx, ctx.services, planId, { type: 'user', userId: ctx.actor?.userId });
});

// ── Paying: the patient (or the clinic for them) opens the charges of the chosen option ────
async function payerOf(ctx: Pick<ActionContext, 'tx' | 'services'>, patientId: string, countryCode: string) {
  const [pt] = await ctx.tx.select().from(patients).where(eq(patients.id, patientId));
  if (!pt) throw new AppError('not_found', { details: { resource: 'patient' } });
  const name = await patientName(ctx.services, pt);
  const email = await patientEmail(ctx, patientId);
  const docs = await ctx.tx.select().from(patientDocuments).where(and(eq(patientDocuments.patientId, patientId), isNull(patientDocuments.deletedAt)));
  let taxId: { type: string; value: string } | undefined;
  for (const d of docs) {
    const type = documentTypeOf(d.type);
    if (taxIdType(type) && type.startsWith(`${countryCode.toLowerCase()}.`)) {
      taxId = { type, value: await openText(ctx.services.crypto, 'patient_documents', 'value', d.id, d.valueCiphertext) };
      break;
    }
  }
  return { partyType: 'patient' as const, partyId: patientId, name: name.slice(0, 200), ...(email ? { email } : {}), ...(taxId ? { taxId } : {}) };
}

const optionOf = (c: ChargeRow): PayOption | null => {
  const k = parseChargeKey(c.idempotencyKey);
  return k ? (k.part.startsWith('step-') ? 'per_step' : (k.part as PayOption)) : null;
};

/**
 * Opens (or returns, idempotently) the charges for the accepted version with `option`: one
 * Pix/boleto charge at the cash price, one card charge with up to the plan's instalments, or one
 * charge per step. What earlier versions collected is credited first; switching option cancels
 * the unpaid charges of the other option (refused once something was paid with it).
 */
export async function payPlan(ctx: ActionContext, planId: string, input: { option: PayOption; installments?: number | null }, actor: Actor): Promise<{ plan: PlanRow; charges: ChargeRow[] }> {
  const p = await lockPlan(ctx.tx, planId);
  if (!p || p.deletedAt) throw new AppError('not_found', { details: { resource: 'beauty_plan' } });
  if (p.status !== 'accepted' && p.status !== 'in_progress' && p.status !== 'completed') throw new AppError('invalid_state', { details: { status: p.status } });
  const v = await liveVersion(ctx.tx, p.id);
  if (!v || p.acceptedVersion !== v.number) throw new AppError('invalid_state', { details: { reason: 'not_accepted' } });
  const s = await openSnapshot(ctx.services, v);
  if (!offeredOptions(s.payment.methods, s.payment.allowPerStep, s.steps.length).includes(input.option)) throw new AppError('validation_failed', { details: { fields: { option: 'not_offered' } } });
  if (input.installments && (input.option !== 'card' || input.installments > s.payment.maxInstallments)) throw new AppError('validation_failed', { details: { fields: { installments: 'not_offered' } } });
  const all = await planCharges(ctx.tx, p.id);
  const mine = all.filter((c) => parseChargeKey(c.idempotencyKey)?.version === v.number);
  if (mine.some((c) => c.paidAt !== null && optionOf(c) !== input.option)) throw new AppError('conflict', { details: { reason: 'option_locked' } });
  for (const c of mine) if (optionOf(c) !== input.option && (c.status === 'pending' || c.status === 'requires_action' || c.status === 'failed')) await cancelOpenCharge(ctx, c);
  const target = input.option === 'cash' ? cashPrice(s.investmentCents, s.payment.cashDiscountBps) : s.investmentCents;
  const parts =
    input.option === 'per_step'
      ? stepShares(s.steps, s.investmentCents).map((x, i) => ({ part: `step-${x.id}`, amountCents: x.amountCents, n: i + 1 }))
      : [{ part: input.option as string, amountCents: target, n: 0 }];
  const due = applyCredit(parts, creditBefore(all, v.number));
  const [org] = await ctx.tx.select({ country: organizations.countryCode }).from(organizations).where(eq(organizations.id, p.organizationId));
  const payer = await payerOf(ctx, p.patientId, org!.country);
  const [clinic] = await ctx.tx.select({ name: clinics.name }).from(clinics).where(eq(clinics.id, p.clinicId));
  const now = ctx.services.now();
  const sub = { tx: ctx.tx, services: ctx.services, tenant: { orgId: p.organizationId, clinicId: p.clinicId } };
  const out: ChargeRow[] = [];
  for (const part of due) {
    const ofPart = mine.filter((c) => parseChargeKey(c.idempotencyKey)?.part === part.part);
    const paid = ofPart.find((c) => c.paidAt !== null);
    if (paid) {
      out.push(paid);
      continue;
    }
    const open = ofPart.find((c) => OPEN_CHARGE_STATUSES.includes(c.status) && c.expiresAt > now && (input.option !== 'card' || !input.installments || c.maxInstallments === input.installments));
    if (open) {
      out.push(open);
      continue;
    }
    for (const c of ofPart) if (c.status === 'pending' || c.status === 'requires_action' || c.status === 'failed') await cancelOpenCharge(ctx, c);
    const description =
      input.option === 'per_step' ? fmt(BT.chargeStep, 'pt-BR', { clinic: clinic?.name ?? '', n: part.n, total: s.steps.length }) : fmt(BT.chargeWhole, 'pt-BR', { clinic: clinic?.name ?? '' });
    const r = await openPatientCharge(sub, {
      amountCents: part.amountCents,
      description: description.slice(0, 500),
      payer,
      methods: input.option === 'cash' ? s.payment.methods.filter((m) => m !== 'card') : input.option === 'card' ? ['card'] : s.payment.methods,
      maxInstallments: input.option === 'cash' ? 1 : input.option === 'card' ? (input.installments ?? s.payment.maxInstallments) : s.payment.maxInstallments,
      expiresInDays: 7,
      sourceType: 'beauty_plan',
      sourceId: p.id,
      idempotencyKey: chargeKey(p.id, v.number, part.part, ofPart.length),
    });
    out.push(r.row);
    if (r.created) await logEvent(ctx.tx, p, 'charge_created', actor, { chargeId: r.row.id, option: input.option, amountCents: part.amountCents, currency: r.row.currency, part: part.part });
  }
  await ctx.tx.update(beautyPlans).set({ paymentOption: input.option, targetCents: target }).where(eq(beautyPlans.id, p.id));
  const plan = await recomputePayment(ctx.tx, p.id, target);
  return { plan, charges: out };
}

// ── Validity: plans not accepted in time expire (repeating job) ──────────────────────────
export async function expireBeautyPlans(services: Services): Promise<number> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const rows = await tx
      .select({ plan: beautyPlans })
      .from(beautyPlans)
      .innerJoin(clinics, eq(clinics.id, beautyPlans.clinicId))
      .where(and(inArray(beautyPlans.status, ['sent', 'viewed']), isNull(beautyPlans.deletedAt), sql`${beautyPlans.validUntil} < (${services.now()}::timestamptz at time zone ${clinics.timeZone})::date`))
      .limit(1000);
    let n = 0;
    for (const { plan } of rows) {
      const p = await lockPlan(tx, plan.id);
      if (!p || (p.status !== 'sent' && p.status !== 'viewed')) continue;
      const v = await liveVersion(tx, p.id);
      if (v) await closePendingRequests({ tx, services }, v.documentId, { reason: 'plan_expired', by: null });
      const [row] = await tx.update(beautyPlans).set({ status: 'expired', decidedAt: services.now() }).where(eq(beautyPlans.id, p.id)).returning();
      await logEvent(tx, row!, 'expired', { type: 'system' }, { validUntil: p.validUntil });
      await writeAudit(tx, { action: 'beauty_plans.expired', outcome: 'success', actorType: 'system', organizationId: p.organizationId, clinicId: p.clinicId, targetType: 'beauty_plan', targetId: p.id, before: { status: p.status }, after: { status: 'expired' } });
      n += 1;
    }
    return n;
  });
}

