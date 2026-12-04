import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import {
  commissionEntries,
  commissionRules,
  memberships,
  newId,
  organizations,
  partnerAttributions,
  partnerLinks,
  partners,
  paymentPayouts,
  settings,
  users,
  withContext,
  type Tx,
} from '@af/db';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { emailAad } from '../auth/users';
import { L } from '../i18n/index';
import { billingHooks, type InvoiceEvent, type InvoiceRefundEvent, type SubscriptionStartedEvent } from '../billing/hooks';
import { notifyNetwork } from '../network/notify';
import { formatMoney } from '../money/index';
import { sendPayout } from '../payments/service';
import { commissionFor, reversalFor, sameCompanyDomain, type Rule } from './commission';
import { payoutDestinationAad, payoutRouteOf, type PayoutDestination } from './route';
import { agentPayoutPaid, agentPayoutReturned } from '../growth/agent-payouts';

type PartnerRow = typeof partners.$inferSelect;
type RuleRow = typeof commissionRules.$inferSelect;

// ── Program settings (the Founder's) ──────────────────────────────────────────────
export interface ProgramSettings {
  /** first_touch: the first partner keeps the clinic; last_touch: the newest code takes it (before any paid invoice). */
  readonly attributionModel: 'first_touch' | 'last_touch';
  /** An unpaid attribution older than this can be taken over by another partner's code (first touch). */
  readonly attributionWindowDays: number;
  /** Days a commission waits before it can be paid out (refunds and chargebacks reverse it meanwhile). */
  readonly holdDays: number;
  /** Minimum payout per currency, in minor units. */
  readonly minPayoutCents: Readonly<Record<string, number>>;
  readonly defaultMinPayoutCents: number;
}

export const DEFAULT_PROGRAM: ProgramSettings = { attributionModel: 'first_touch', attributionWindowDays: 90, holdDays: 30, minPayoutCents: { BRL: 5_000 }, defaultMinPayoutCents: 5_000 };
export const PROGRAM_KEY = 'partners.program';

export async function loadProgram(tx: Tx): Promise<ProgramSettings> {
  const [row] = await tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.scopeType, 'platform'), eq(settings.key, PROGRAM_KEY), isNull(settings.deletedAt)));
  return { ...DEFAULT_PROGRAM, ...((row?.value as Partial<ProgramSettings> | undefined) ?? {}) };
}

export async function saveProgram(tx: Tx, value: ProgramSettings): Promise<void> {
  const [row] = await tx
    .select({ id: settings.id })
    .from(settings)
    .where(and(eq(settings.scopeType, 'platform'), eq(settings.key, PROGRAM_KEY), isNull(settings.deletedAt)));
  if (row) await tx.update(settings).set({ value }).where(eq(settings.id, row.id));
  else await tx.insert(settings).values({ id: newId(), scopeType: 'platform', key: PROGRAM_KEY, value });
}

export const minPayout = (p: ProgramSettings, currency: string) => p.minPayoutCents[currency] ?? p.defaultMinPayoutCents;

// ── Rules ─────────────────────────────────────────────────────────────────────────
export const toRule = (r: RuleRow): Rule => ({
  kind: r.kind,
  percentBp: r.percentBp,
  amountCents: r.amountCents,
  currency: r.currency,
  duration: r.duration,
  recurringMonths: r.recurringMonths,
  tiers: r.tiers,
});

/** The partner's own rule, else the default rule for its kind, else the default for everyone. */
export async function ruleForPartner(tx: Tx, partner: PartnerRow): Promise<RuleRow | null> {
  if (partner.commissionRuleId) {
    const [own] = await tx.select().from(commissionRules).where(and(eq(commissionRules.id, partner.commissionRuleId), isNull(commissionRules.deletedAt)));
    if (own && own.status === 'active') return own;
  }
  const defaults = await tx
    .select()
    .from(commissionRules)
    .where(and(eq(commissionRules.isDefault, true), eq(commissionRules.status, 'active'), isNull(commissionRules.deletedAt), inArray(commissionRules.appliesTo, [partner.kind, 'any'])));
  return defaults.find((d) => d.appliesTo === partner.kind) ?? defaults[0] ?? null;
}

// ── Balances ──────────────────────────────────────────────────────────────────────
export interface Balance {
  readonly currency: string;
  /** Waiting for the hold period. */
  readonly pendingCents: number;
  /** Can be paid out now. */
  readonly availableCents: number;
  /** Earned in total (accruals minus reversals, adjustments included). */
  readonly earnedCents: number;
  /** Paid out or reserved for payouts in progress. */
  readonly paidOutCents: number;
}

export async function balances(tx: Tx, partnerId: string, now: Date): Promise<Balance[]> {
  const r = await tx.execute<{ currency: string; pending: number; available: number; earned: number; paid: number }>(sql`
    select currency,
      coalesce(sum(amount_cents) filter (where available_at > ${now}), 0)::bigint as pending,
      coalesce(sum(amount_cents) filter (where available_at <= ${now}), 0)::bigint as available,
      coalesce(sum(amount_cents) filter (where kind in ('accrual', 'reversal', 'adjustment')), 0)::bigint as earned,
      coalesce(-sum(amount_cents) filter (where kind in ('payout', 'payout_return')), 0)::bigint as paid
    from commission_entries where partner_id = ${partnerId} group by currency order by currency`);
  return r.rows.map((b) => ({ currency: b.currency, pendingCents: Number(b.pending), availableCents: Number(b.available), earnedCents: Number(b.earned), paidOutCents: Number(b.paid) }));
}

// ── Notifications ─────────────────────────────────────────────────────────────────
async function notifyPartner(tx: Tx, services: Services, partner: PartnerRow, n: { kind: string; title: ReturnType<typeof L>; body: ReturnType<typeof L>; link: string; dedupeKey: string }) {
  if (!partner.userId) return;
  await notifyNetwork(tx, services, { userIds: [partner.userId], category: 'partners', ...n });
}

async function notifyFounder(tx: Tx, services: Services, n: { kind: string; title: ReturnType<typeof L>; body: ReturnType<typeof L>; link: string; dedupeKey: string }) {
  const founder = await services.permissions.founderId();
  if (founder) await notifyNetwork(tx, services, { userIds: [founder], category: 'partners', ...n });
}

const money = (cents: number, currency: string) => ({ pt: formatMoney(cents, currency, 'pt-BR'), en: formatMoney(cents, currency, 'en'), es: formatMoney(cents, currency, 'es') });

// ── Attribution (billingHooks.onSubscriptionStarted) ──────────────────────────────
export async function findLinkByCode(tx: Tx, code: string) {
  const c = code.trim();
  if (!c || c.length > 80) return null;
  const [row] = await tx
    .select({ link: partnerLinks, partner: partners })
    .from(partnerLinks)
    .innerJoin(partners, eq(partners.id, partnerLinks.partnerId))
    .where(and(isNull(partnerLinks.deletedAt), isNull(partners.deletedAt), or(eq(partnerLinks.code, c.toUpperCase()), eq(partnerLinks.slug, c.toLowerCase()))));
  return row ?? null;
}

async function userEmail(tx: Tx, services: Services, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [u] = await tx.select({ c: users.emailCiphertext }).from(users).where(eq(users.id, userId));
  return u ? services.crypto.decrypt(u.c, emailAad(userId)) : null;
}

/** Self-referral and fraud checks; the first reason found, or null when the referral is clean. */
export async function referralProblem(tx: Tx, services: Services, partner: PartnerRow, e: SubscriptionStartedEvent): Promise<'self_referral' | 'same_tax_id' | 'same_email_domain' | 'same_ip' | 'partner_inactive' | null> {
  if (partner.status !== 'active') return 'partner_inactive';
  if (partner.userId) {
    if (partner.userId === e.userId) return 'self_referral';
    const [member] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.organizationId, e.organizationId), eq(memberships.userId, partner.userId), isNull(memberships.deletedAt)));
    if (member) return 'self_referral';
  }
  const [org] = await tx.select({ bidx: organizations.taxIdBidx }).from(organizations).where(eq(organizations.id, e.organizationId));
  if (org?.bidx && partner.taxIdBidx && Buffer.from(org.bidx).equals(Buffer.from(partner.taxIdBidx))) return 'same_tax_id';
  const partnerEmail = await services.crypto.decrypt(partner.emailCiphertext, aadFor('partners', 'email', partner.id));
  const subscriberEmail = await userEmail(tx, services, e.userId);
  if (subscriberEmail && sameCompanyDomain(partnerEmail, subscriberEmail)) return 'same_email_domain';
  if (partner.userId && e.userId) {
    const shared = await tx.execute(sql`
      select 1 from sessions a join sessions b on a.ip = b.ip
      where a.user_id = ${partner.userId} and b.user_id = ${e.userId} and a.ip is not null
        and a.created_at > now() - interval '30 days' and b.created_at > now() - interval '30 days'
      limit 1`);
    if (shared.rows.length) return 'same_ip';
  }
  return null;
}

export async function attributeSubscription(tx: Tx, services: Services, e: SubscriptionStartedEvent): Promise<{ status: 'active' | 'rejected'; reason: string | null } | null> {
  if (!e.referralCode) return null;
  const found = await findLinkByCode(tx, e.referralCode);
  if (!found) return null;
  const { link, partner } = found;
  const program = await loadProgram(tx);
  const base = { id: newId(), partnerId: partner.id, linkId: link.id, referredOrganizationId: e.organizationId, subscriptionId: e.subscriptionId, codeUsed: e.referralCode.trim(), attributedAt: e.at };
  const problem = await referralProblem(tx, services, partner, e);
  if (problem) {
    await tx.insert(partnerAttributions).values({ ...base, status: 'rejected', rejectionReason: problem });
    return { status: 'rejected', reason: problem };
  }
  const [existing] = await tx
    .select()
    .from(partnerAttributions)
    .where(and(eq(partnerAttributions.referredOrganizationId, e.organizationId), eq(partnerAttributions.status, 'active'), isNull(partnerAttributions.deletedAt)))
    .for('update');
  if (existing) {
    const windowOver = e.at.getTime() - existing.attributedAt.getTime() > program.attributionWindowDays * 86_400_000;
    const same = existing.partnerId === partner.id;
    const replace = !same && existing.paidInvoices === 0 && (program.attributionModel === 'last_touch' || windowOver);
    if (same) {
      await tx.update(partnerAttributions).set({ subscriptionId: e.subscriptionId }).where(eq(partnerAttributions.id, existing.id));
      return { status: 'active', reason: null };
    }
    if (!replace) {
      await tx.insert(partnerAttributions).values({ ...base, status: 'rejected', rejectionReason: 'already_attributed' });
      return { status: 'rejected', reason: 'already_attributed' };
    }
    await tx.update(partnerAttributions).set({ status: 'replaced' }).where(eq(partnerAttributions.id, existing.id));
  }
  await tx.insert(partnerAttributions).values({ ...base, status: 'active' });
  await tx.update(partnerLinks).set({ signupsCount: sql`${partnerLinks.signupsCount} + 1` }).where(eq(partnerLinks.id, link.id));
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, e.organizationId));
  const who = org ? { pt: org.name, en: org.name, es: org.name } : { pt: 'Uma clínica', en: 'A clinic', es: 'Una clínica' };
  await notifyPartner(tx, services, partner, {
    kind: 'referral.signup',
    title: L('Nova clínica indicada por você', 'A new clinic referred by you', 'Nueva clínica referida por usted'),
    body: L(`${who.pt} entrou com o seu código ${link.code}.`, `${who.en} joined with your code ${link.code}.`, `${who.es} entró con su código ${link.code}.`),
    link: `/parceiro?aba=indicacoes`,
    dedupeKey: `referral:${base.id}`,
  });
  return { status: 'active', reason: null };
}

// ── Accrual and reversal (billingHooks.onInvoicePaid / onInvoiceRefunded) ─────────
export async function accrueInvoice(tx: Tx, services: Services, e: InvoiceEvent): Promise<{ partnerId: string; amountCents: number } | null> {
  const [attr] = await tx
    .select()
    .from(partnerAttributions)
    .where(and(eq(partnerAttributions.referredOrganizationId, e.organizationId), eq(partnerAttributions.status, 'active'), isNull(partnerAttributions.deletedAt)))
    .for('update');
  if (!attr) return null;
  const [partner] = await tx.select().from(partners).where(eq(partners.id, attr.partnerId));
  if (!partner || partner.deletedAt) return null;
  // Idempotent: the same invoice never accrues twice.
  const [done] = await tx.select({ id: commissionEntries.id }).from(commissionEntries).where(and(eq(commissionEntries.partnerId, partner.id), eq(commissionEntries.sourceKey, `accrual:${e.invoiceId}`)));
  if (done) return null;
  const firstPaid = attr.firstPaidAt ?? e.paidAt;
  await tx
    .update(partnerAttributions)
    .set({ firstPaidAt: firstPaid, paidInvoices: sql`${partnerAttributions.paidInvoices} + 1`, subscriptionId: e.subscriptionId })
    .where(eq(partnerAttributions.id, attr.id));
  if (!attr.firstPaidAt && attr.linkId) await tx.update(partnerLinks).set({ conversionsCount: sql`${partnerLinks.conversionsCount} + 1` }).where(eq(partnerLinks.id, attr.linkId));
  // Suspended partners keep their history but earn nothing new.
  if (partner.status !== 'active') return null;
  const rule = await ruleForPartner(tx, partner);
  if (!rule) return null;
  const sales = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from partner_attributions where partner_id = ${partner.id} and status = 'active' and first_paid_at is not null and deleted_at is null`);
  const result = commissionFor(toRule(rule), { amountCents: e.amountCents, currency: e.currency, periodStart: e.periodStart, sequence: e.sequence }, { sales: Number(sales.rows[0]!.n), firstPaidAt: firstPaid });
  if (!result) return null;
  const program = await loadProgram(tx);
  const entryId = newId();
  await tx.insert(commissionEntries).values({
    id: entryId,
    partnerId: partner.id,
    attributionId: attr.id,
    referredOrganizationId: e.organizationId,
    invoiceId: e.invoiceId,
    kind: 'accrual',
    amountCents: result.amountCents,
    currency: e.currency,
    baseCents: e.amountCents,
    rateBp: result.rateBp,
    ruleId: rule.id,
    tierIndex: result.tierIndex,
    invoiceSequence: e.sequence,
    availableAt: new Date(e.paidAt.getTime() + program.holdDays * 86_400_000),
    sourceKey: `accrual:${e.invoiceId}`,
  });
  const m = money(result.amountCents, e.currency);
  await notifyPartner(tx, services, partner, {
    kind: 'commission.created',
    title: L('Nova comissão', 'New commission', 'Nueva comisión'),
    body: L(`Você ganhou ${m.pt}. Fica disponível em ${program.holdDays} dias.`, `You earned ${m.en}. It becomes available in ${program.holdDays} days.`, `Usted ganó ${m.es}. Estará disponible en ${program.holdDays} días.`),
    link: `/parceiro/ganhos?lancamento=${entryId}`,
    dedupeKey: `commission:${entryId}`,
  });
  return { partnerId: partner.id, amountCents: result.amountCents };
}

export async function reverseInvoice(tx: Tx, _services: Services, e: InvoiceRefundEvent): Promise<number> {
  const accruals = await tx.select().from(commissionEntries).where(and(eq(commissionEntries.invoiceId, e.invoiceId), eq(commissionEntries.kind, 'accrual')));
  let total = 0;
  for (const a of accruals) {
    const reversed = await tx.execute<{ n: number }>(sql`
      select coalesce(-sum(amount_cents), 0)::bigint as n from commission_entries where partner_id = ${a.partnerId} and invoice_id = ${e.invoiceId} and kind = 'reversal'`);
    const amount = reversalFor(a.amountCents, a.baseCents ?? 0, e.refundedCents, Number(reversed.rows[0]!.n));
    if (amount <= 0) continue;
    const inserted = await tx
      .insert(commissionEntries)
      .values({
        id: newId(),
        partnerId: a.partnerId,
        attributionId: a.attributionId,
        referredOrganizationId: a.referredOrganizationId,
        invoiceId: e.invoiceId,
        kind: 'reversal',
        amountCents: -amount,
        currency: a.currency,
        baseCents: e.refundedCents,
        ruleId: a.ruleId,
        // A reversal lands when the accrual does (it never takes money that was not available yet).
        availableAt: a.availableAt > e.at ? a.availableAt : e.at,
        sourceKey: `reversal:${e.invoiceId}:${e.at.toISOString()}:${e.refundedCents}`,
        reason: 'invoice refunded',
      })
      .onConflictDoNothing()
      .returning({ id: commissionEntries.id });
    if (inserted.length) total += amount;
  }
  return total;
}

let registered = false;

/** Wires the partner program to subscription billing (idempotent; called when the registry loads). */
export function registerPartnerHooks(): void {
  if (registered) return;
  registered = true;
  billingHooks.onSubscriptionStarted(async (tx, services, e) => void (await attributeSubscription(tx, services, e)));
  billingHooks.onInvoicePaid(async (tx, services, e) => void (await accrueInvoice(tx, services, e)));
  billingHooks.onInvoiceRefunded(async (tx, services, e) => void (await reverseInvoice(tx, services, e)));
}

// ── Payouts ───────────────────────────────────────────────────────────────────────
export type { PayoutDestination } from './route';

const destAad = payoutDestinationAad;

/** How a partner is paid: Pix (Asaas) when the country pays out by Pix, else their Stripe connected account. */
export function payoutRoute(tx: Tx, services: Services, partner: PartnerRow) {
  return payoutRouteOf(tx, services, {
    countryCode: partner.countryCode,
    pixKeyType: partner.pixKeyType,
    pixKeyCiphertext: partner.pixKeyCiphertext,
    pixKeyHint: partner.pixKeyHint,
    payoutAccountId: partner.payoutAccountId,
    pixAad: aadFor('partners', 'pix_key', partner.id),
  });
}

/**
 * Reserves the partner's available balance for a payout waiting for approval (a negative ledger
 * entry, so the same money can never be requested twice).
 */
export async function requestPayout(tx: Tx, services: Services, partner: PartnerRow, input: { currency: string; amountCents?: number; actorUserId: string }): Promise<string> {
  if (partner.status !== 'active') throw new AppError('invalid_state', { details: { reason: 'partner_not_active' } });
  if (!partner.userId) throw new AppError('invalid_state', { details: { reason: 'partner_without_account' } });
  // Serializes concurrent requests of the same partner.
  await tx.execute(sql`select id from partners where id = ${partner.id} for update`);
  const now = services.now();
  const program = await loadProgram(tx);
  const bal = (await balances(tx, partner.id, now)).find((b) => b.currency === input.currency);
  const available = bal?.availableCents ?? 0;
  const amount = input.amountCents ?? available;
  const min = minPayout(program, input.currency);
  if (amount < min || amount > available) throw new AppError('invalid_state', { details: { reason: 'payout_amount', availableCents: available, minimumCents: min } });
  const route = await payoutRoute(tx, services, partner);
  const id = newId();
  await tx.insert(paymentPayouts).values({
    id,
    direction: 'outgoing',
    beneficiaryType: 'partner',
    beneficiaryUserId: partner.userId,
    accountId: route.accountId,
    provider: route.provider,
    amountCents: amount,
    currency: input.currency,
    method: route.destination.kind === 'pix' ? 'pix' : 'connected_account',
    destinationCiphertext: services.crypto.encrypt(JSON.stringify(route.destination), destAad(id)),
    destinationHint: route.hint.slice(0, 40),
    status: 'pending_approval',
    description: `${partner.displayName} · comissões`.slice(0, 140),
    requestedBy: input.actorUserId,
    idempotencyKey: `partner-payout:${id}`,
  });
  await tx.insert(commissionEntries).values({ id: newId(), partnerId: partner.id, payoutId: id, kind: 'payout', amountCents: -amount, currency: input.currency, availableAt: now, sourceKey: `payout:${id}`, actorUserId: input.actorUserId });
  const m = money(amount, input.currency);
  await notifyFounder(tx, services, {
    kind: 'payout.requested',
    title: L('Repasse aguardando aprovação', 'Payout waiting for approval', 'Pago esperando aprobación'),
    body: L(`${partner.displayName} · ${m.pt}`, `${partner.displayName} · ${m.en}`, `${partner.displayName} · ${m.es}`),
    link: `/founder/afiliados/repasses/${id}`,
    dedupeKey: `payout-requested:${id}`,
  });
  return id;
}

async function partnerOfPayout(tx: Tx, payout: typeof paymentPayouts.$inferSelect): Promise<PartnerRow | null> {
  // Agent payouts never touch the partner ledger, even when the person is also a partner.
  // Network payouts always carry the beneficiary (payment_payouts_beneficiary constraint).
  if (payout.beneficiaryType !== 'partner') return null;
  const [p] = await tx.select().from(partners).where(eq(partners.userId, payout.beneficiaryUserId!));
  return p ?? null;
}

/** Returns the reserved money to the partner's balance (payout rejected, failed or canceled). Idempotent. */
export async function returnPayout(tx: Tx, services: Services, payout: typeof paymentPayouts.$inferSelect, reason: string): Promise<boolean> {
  const partner = await partnerOfPayout(tx, payout);
  if (!partner) return false;
  const inserted = await tx
    .insert(commissionEntries)
    .values({ id: newId(), partnerId: partner.id, payoutId: payout.id, kind: 'payout_return', amountCents: payout.amountCents, currency: payout.currency, availableAt: services.now(), sourceKey: `payout_return:${payout.id}`, reason: reason.slice(0, 500) })
    .onConflictDoNothing()
    .returning({ id: commissionEntries.id });
  if (!inserted.length) return false;
  const m = money(payout.amountCents, payout.currency);
  await notifyPartner(tx, services, partner, {
    kind: 'payout.failed',
    title: L('Repasse não realizado', 'Payout not made', 'Pago no realizado'),
    body: L(`${m.pt} voltaram para o seu saldo disponível.`, `${m.en} went back to your available balance.`, `${m.es} volvieron a su saldo disponible.`),
    link: `/parceiro/repasses?repasse=${payout.id}`,
    dedupeKey: `payout-failed:${payout.id}`,
  });
  return true;
}

/** Payouts the platform sends to people of its network (partners and affiliates, sales agents). */
export const NETWORK_BENEFICIARIES = ['partner', 'sales_agent'] as const;
const isNetworkPayout = (p: typeof paymentPayouts.$inferSelect) => p.direction === 'outgoing' && (NETWORK_BENEFICIARIES as readonly string[]).includes(p.beneficiaryType);

/** Sends an approved partner or agent payout through the payments layer (approval action, worker job). */
export async function sendPartnerPayout(services: Services, payoutId: string): Promise<'processing' | 'paid' | 'failed' | 'skipped'> {
  const destination = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [p] = await tx.select().from(paymentPayouts).where(eq(paymentPayouts.id, payoutId));
    if (!p || p.status !== 'approved' || !isNetworkPayout(p) || !p.destinationCiphertext) return null;
    return JSON.parse(await services.crypto.decrypt(p.destinationCiphertext, destAad(p.id))) as PayoutDestination;
  });
  if (!destination) return 'skipped';
  const result = await sendPayout(services, payoutId, destination);
  await settlePartnerPayouts(services, [payoutId]);
  return result;
}

/**
 * Follows partner and agent payouts after the provider answers: paid → notify; failed/canceled →
 * the money returns to the balance (partners: a payout_return ledger entry; agents: the payout's
 * commissions count as available again). Runs after sending and from the maintenance job.
 */
export async function settlePartnerPayouts(services: Services, ids?: string[]): Promise<{ paid: number; returned: number }> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const rows = await tx
      .select()
      .from(paymentPayouts)
      .where(
        and(
          inArray(paymentPayouts.beneficiaryType, [...NETWORK_BENEFICIARIES]),
          eq(paymentPayouts.direction, 'outgoing'),
          inArray(paymentPayouts.status, ['paid', 'failed', 'canceled']),
          ids ? inArray(paymentPayouts.id, ids) : sql`${paymentPayouts.updatedAt} > now() - interval '3 days'`,
        ),
      )
      .limit(500);
    let paid = 0;
    let returned = 0;
    for (const p of rows) {
      if (p.beneficiaryType === 'sales_agent') {
        if (p.status === 'paid') paid += Number(await agentPayoutPaid(tx, services, p));
        else returned += Number(await agentPayoutReturned(tx, services, p, p.failureReason ?? p.status));
        continue;
      }
      if (p.status === 'paid') {
        const partner = await partnerOfPayout(tx, p);
        if (partner) {
          const m = money(p.amountCents, p.currency);
          await notifyPartner(tx, services, partner, {
            kind: 'payout.paid',
            title: L('Repasse enviado', 'Payout sent', 'Pago enviado'),
            body: L(`${m.pt} foram enviados para ${p.destinationHint ?? 'sua conta'}.`, `${m.en} were sent to ${p.destinationHint ?? 'your account'}.`, `${m.es} fueron enviados a ${p.destinationHint ?? 'su cuenta'}.`),
            link: `/parceiro/repasses?repasse=${p.id}`,
            dedupeKey: `payout-paid:${p.id}`,
          });
          paid++;
        }
      } else if (await returnPayout(tx, services, p, p.failureReason ?? p.status)) returned++;
    }
    return { paid, returned };
  });
}

/**
 * The program's maintenance (worker job): sends approved payouts that were not sent (retry),
 * settles finished ones, and tells partners when commissions mature.
 */
export async function partnersMaintenance(services: Services): Promise<{ sent: number; paid: number; returned: number; matured: number }> {
  const now = services.now();
  const stuck = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: paymentPayouts.id })
      .from(paymentPayouts)
      .where(and(inArray(paymentPayouts.beneficiaryType, [...NETWORK_BENEFICIARIES]), eq(paymentPayouts.direction, 'outgoing'), eq(paymentPayouts.status, 'approved'), lt(paymentPayouts.updatedAt, new Date(now.getTime() - 2 * 60_000))))
      .orderBy(asc(paymentPayouts.updatedAt))
      .limit(100),
  );
  let sent = 0;
  for (const s of stuck) if ((await sendPartnerPayout(services, s.id)) !== 'skipped') sent++;
  const settled = await settlePartnerPayouts(services);
  const matured = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const rows = await tx
      .select({ e: commissionEntries, p: partners })
      .from(commissionEntries)
      .innerJoin(partners, eq(partners.id, commissionEntries.partnerId))
      .where(and(eq(commissionEntries.kind, 'accrual'), sql`${commissionEntries.availableAt} <= ${now}`, sql`${commissionEntries.availableAt} > ${new Date(now.getTime() - 2 * 86_400_000)}`))
      .orderBy(desc(commissionEntries.availableAt))
      .limit(1000);
    for (const { e, p } of rows) {
      const m = money(e.amountCents, e.currency);
      await notifyPartner(tx, services, p, {
        kind: 'commission.available',
        title: L('Comissão disponível', 'Commission available', 'Comisión disponible'),
        body: L(`${m.pt} já podem ser repassados.`, `${m.en} can now be paid out.`, `${m.es} ya pueden pagarse.`),
        link: `/parceiro/repasses`,
        dedupeKey: `commission-available:${e.id}`,
      });
    }
    return rows.length;
  });
  return { sent, ...settled, matured };
}

export { type PartnerRow };
