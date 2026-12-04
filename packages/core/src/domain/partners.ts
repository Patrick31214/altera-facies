import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  commissionEntries,
  commissionRules,
  encodeCursor,
  invitations,
  newId,
  organizations,
  partnerAttributions,
  partnerLinkClicks,
  partnerLinks,
  partners,
  paymentAccounts,
  paymentPayouts,
  salesAgents,
  users,
  type Tx,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { hmacSha256 } from '../crypto/primitives';
import { newOpaqueToken } from '../auth/tokens';
import { t, type MessageKey } from '../i18n/index';
import { normalizeEmail, slugify } from '../validators/index';
import { checkTaxId, formatTaxId, loadCountrySettings, zCountryCode } from '../countries/index';
import { taxIdBlindIndex } from '../countries/fields';
import { zCurrency } from '../countries/catalog';
import { gatewayOf } from '../payments/service';
import { validateTiers, deviceOf } from '../partners/commission';
import {
  DEFAULT_PROGRAM,
  balances,
  loadProgram,
  minPayout,
  registerPartnerHooks,
  requestPayout,
  returnPayout,
  ruleForPartner,
  saveProgram,
  sendPartnerPayout,
  NETWORK_BENEFICIARIES,
} from '../partners/program';
import { agentPayoutReturned } from '../growth/agent-payouts';
import { commissionBalances } from './growth-sales';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';
import '../partners/messages';

registerPartnerHooks();

type PartnerRow = typeof partners.$inferSelect;
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'partners'] };
const portal = { auth: 'session' as const, tenant: 'none' as const, tags: ['partner-portal'], permission: 'partner.portal.use' };

const emailAadOf = (id: string) => aadFor('partners', 'email', id);
const taxAad = (id: string) => aadFor('partners', 'tax_id', id);
const pixAad = (id: string) => aadFor('partners', 'pix_key', id);

// ── Shapes ──────────────────────────────────────────────────────────────────────────
const zBalance = z.object({ currency: z.string(), pendingCents: z.number().int(), availableCents: z.number().int(), earnedCents: z.number().int(), paidOutCents: z.number().int() });
const zTier = z.object({ minSales: z.number().int().min(1).max(1_000_000), percentBp: z.number().int().min(1).max(10_000).optional(), amountCents: z.number().int().min(1).max(100_000_000).optional() });
const zRule = z.object({
  id: zId(),
  name: z.string(),
  kind: z.enum(['percent', 'fixed']),
  percentBp: z.number().int().nullable(),
  amountCents: z.number().int().nullable(),
  currency: z.string().nullable(),
  duration: z.enum(['one_off', 'recurring']),
  recurringMonths: z.number().int().nullable(),
  tiers: z.array(zTier),
  appliesTo: z.enum(['affiliate', 'partner', 'any']),
  isDefault: z.boolean(),
  status: z.enum(['active', 'archived']),
  description: z.string().nullable(),
  partners: z.number().int(),
});
const zLink = z.object({
  id: zId(),
  code: z.string(),
  slug: z.string(),
  label: z.string().nullable(),
  landingPath: z.string(),
  url: z.string(),
  status: z.enum(['active', 'paused']),
  clicks: z.number().int(),
  signups: z.number().int(),
  conversions: z.number().int(),
  createdAt: zIso(),
});
const zPartnerRow = z.object({
  id: zId(),
  kind: z.enum(['affiliate', 'partner']),
  displayName: z.string(),
  origin: z.string().nullable(),
  countryCode: z.string(),
  currency: z.string(),
  status: z.enum(['pending', 'active', 'suspended']),
  dealLabel: z.string().nullable(),
  hasAccount: z.boolean(),
  clicks: z.number().int(),
  signups: z.number().int(),
  sales: z.number().int(),
  commissionCents: z.number().int(),
  deleted: z.boolean(),
  createdAt: zIso(),
});
const zPayout = z.object({
  id: zId(),
  /** partner (partners and affiliates) or sales_agent. */
  beneficiaryType: z.enum(['partner', 'sales_agent']),
  partnerId: zId().nullable(),
  partnerName: z.string().nullable(),
  agentId: zId().nullable(),
  agentUserId: zId().nullable(),
  agentName: z.string().nullable(),
  provider: z.string(),
  method: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.enum(['pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled']),
  destinationHint: z.string().nullable(),
  failureReason: z.string().nullable(),
  requestedAt: zIso(),
  approvedAt: zIso().nullable(),
  paidAt: zIso().nullable(),
});
const zEntry = z.object({
  id: zId(),
  kind: z.enum(['accrual', 'reversal', 'adjustment', 'payout', 'payout_return']),
  amountCents: z.number().int(),
  currency: z.string(),
  baseCents: z.number().int().nullable(),
  rateBp: z.number().int().nullable(),
  organizationName: z.string().nullable(),
  invoiceSequence: z.number().int().nullable(),
  availableAt: zIso(),
  available: z.boolean(),
  reason: z.string().nullable(),
  createdAt: zIso(),
});
const zAttribution = z.object({
  id: zId(),
  organizationName: z.string(),
  code: z.string(),
  status: z.enum(['active', 'rejected', 'replaced']),
  rejectionReason: z.string().nullable(),
  attributedAt: zIso(),
  firstPaidAt: zIso().nullable(),
  paidInvoices: z.number().int(),
});
const zProgram = z.object({
  attributionModel: z.enum(['first_touch', 'last_touch']),
  attributionWindowDays: z.number().int().min(1).max(730),
  holdDays: z.number().int().min(0).max(180),
  minPayoutCents: z.record(z.string(), z.number().int().min(0).max(1_000_000_000)),
  defaultMinPayoutCents: z.number().int().min(0).max(1_000_000_000),
});

const ruleOut = (r: typeof commissionRules.$inferSelect, partnersCount = 0): z.input<typeof zRule> => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  percentBp: r.percentBp,
  amountCents: r.amountCents,
  currency: r.currency,
  duration: r.duration,
  recurringMonths: r.recurringMonths,
  tiers: r.tiers.map((x) => ({ ...x })),
  appliesTo: r.appliesTo,
  isDefault: r.isDefault,
  status: r.status,
  description: r.description,
  partners: partnersCount,
});

function linkOut(ctx: Pick<ActionContext, 'services'>, l: typeof partnerLinks.$inferSelect): z.input<typeof zLink> {
  const base = ctx.services.config.appUrl.replace(/\/+$/, '');
  return {
    id: l.id,
    code: l.code,
    slug: l.slug,
    label: l.label,
    landingPath: l.landingPath,
    url: `${base}/r/${l.slug}`,
    status: l.status,
    clicks: l.clicksCount,
    signups: l.signupsCount,
    conversions: l.conversionsCount,
    createdAt: iso(l.createdAt),
  };
}

async function entriesOut(tx: Tx, rows: (typeof commissionEntries.$inferSelect)[], now: Date) {
  const orgIds = [...new Set(rows.map((r) => r.referredOrganizationId).filter((x): x is string => !!x))];
  const names = orgIds.length ? await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(inArray(organizations.id, orgIds)) : [];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  return rows.map((e) => ({
    id: e.id,
    kind: e.kind,
    amountCents: e.amountCents,
    currency: e.currency,
    baseCents: e.baseCents,
    rateBp: e.rateBp,
    organizationName: e.referredOrganizationId ? (nameOf.get(e.referredOrganizationId) ?? null) : null,
    invoiceSequence: e.invoiceSequence,
    availableAt: iso(e.availableAt),
    available: e.availableAt <= now,
    reason: e.reason,
    createdAt: iso(e.createdAt),
  }));
}

async function ledgerPage(tx: Tx, partnerId: string, input: { limit?: number; cursor?: string }, now: Date) {
  const limit = pageLimit(input.limit);
  const cursor = readCursor(input.cursor, 2);
  const rows = await tx
    .select()
    .from(commissionEntries)
    .where(and(eq(commissionEntries.partnerId, partnerId), cursor ? sql`(${commissionEntries.createdAt}, ${commissionEntries.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
    .orderBy(desc(commissionEntries.createdAt), desc(commissionEntries.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await entriesOut(tx, page, now), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
}

async function payoutsOut(tx: Tx, rows: (typeof paymentPayouts.$inferSelect)[]): Promise<z.input<typeof zPayout>[]> {
  const userIds = [...new Set(rows.map((r) => r.beneficiaryUserId).filter((x): x is string => !!x))];
  const ps = userIds.length ? await tx.select({ id: partners.id, userId: partners.userId, name: partners.displayName }).from(partners).where(inArray(partners.userId, userIds)) : [];
  const byUser = new Map(ps.map((p) => [p.userId, p]));
  const agentUsers = [...new Set(rows.filter((r) => r.beneficiaryType === 'sales_agent' && r.beneficiaryUserId).map((r) => r.beneficiaryUserId as string))];
  const as = agentUsers.length
    ? await tx.select({ id: salesAgents.id, userId: salesAgents.userId, name: users.displayName }).from(salesAgents).innerJoin(users, eq(users.id, salesAgents.userId)).where(and(inArray(salesAgents.userId, agentUsers), isNull(salesAgents.deletedAt)))
    : [];
  const agentByUser = new Map(as.map((a) => [a.userId, a]));
  return rows.map((p) => {
    const agent = p.beneficiaryType === 'sales_agent' ? agentByUser.get(p.beneficiaryUserId as string) : undefined;
    const partner = p.beneficiaryType === 'partner' ? byUser.get(p.beneficiaryUserId) : undefined;
    return {
    id: p.id,
    beneficiaryType: p.beneficiaryType === 'sales_agent' ? ('sales_agent' as const) : ('partner' as const),
    partnerId: partner?.id ?? null,
    partnerName: partner?.name ?? null,
    agentId: agent?.id ?? null,
    agentUserId: agent?.userId ?? null,
    agentName: agent?.name ?? null,
    provider: p.provider,
    method: p.method,
    amountCents: p.amountCents,
    currency: p.currency,
    status: p.status,
    destinationHint: p.destinationHint,
    failureReason: p.failureReason,
    requestedAt: iso(p.createdAt),
    approvedAt: isoOrNull(p.approvedAt),
    paidAt: isoOrNull(p.paidAt),
    };
  });
}

async function partnerById(tx: Tx, id: string, opts: { includeDeleted?: boolean; lock?: boolean } = {}): Promise<PartnerRow> {
  const q = tx
    .select()
    .from(partners)
    .where(and(eq(partners.id, id), opts.includeDeleted ? undefined : isNull(partners.deletedAt)));
  const [p] = opts.lock ? await q.for('update') : await q;
  if (!p) throw new AppError('not_found', { details: { resource: 'partner' } });
  return p;
}

/** Unique code and slug for a new link ("ANALOPES", "ana-lopes"), with a numeric suffix when taken. */
async function newLinkIdentity(tx: Tx, wanted: string | undefined, name: string): Promise<{ code: string; slug: string }> {
  const base = (wanted ?? slugify(name, 30).replace(/-/g, '')).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 36) || 'PARCEIRO';
  for (let i = 0; i < 50; i++) {
    const code = i === 0 ? (base.length >= 3 ? base : `${base}REF`) : `${base}${i + 1}`;
    const slug = slugify(code.toLowerCase(), 60) || `ref-${i}`;
    const [taken] = await tx
      .select({ id: partnerLinks.id })
      .from(partnerLinks)
      .where(and(isNull(partnerLinks.deletedAt), sql`(${partnerLinks.code} = ${code} or ${partnerLinks.slug} = ${slug})`));
    if (!taken) return { code, slug };
    if (wanted) throw new AppError('already_exists', { details: { reason: 'code_taken' } });
  }
  throw new AppError('conflict', { details: { reason: 'code_taken' } });
}

const zLinkInput = {
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{2,39}$/).optional(),
  label: z.string().trim().max(120).optional(),
  landingPath: z.string().regex(/^\/[A-Za-z0-9/_-]*$/).max(200).default('/'),
  utmSource: z.string().trim().max(100).optional(),
  utmMedium: z.string().trim().max(100).optional(),
  utmCampaign: z.string().trim().max(100).optional(),
};

async function createLink(tx: Tx, partner: PartnerRow, input: { code?: string; label?: string; landingPath: string; utmSource?: string; utmMedium?: string; utmCampaign?: string }) {
  const { code, slug } = await newLinkIdentity(tx, input.code, partner.displayName);
  const [row] = await tx
    .insert(partnerLinks)
    .values({ id: newId(), partnerId: partner.id, code, slug, label: input.label ?? null, landingPath: input.landingPath, utmSource: input.utmSource ?? null, utmMedium: input.utmMedium ?? null, utmCampaign: input.utmCampaign ?? null })
    .returning();
  return row!;
}

/** Sends the partner-program invitation (an account through the foundation's invitation flow). */
async function invitePartner(ctx: ActionContext, partner: PartnerRow, email: string): Promise<string> {
  const actor = requireActor(ctx);
  const id = newId();
  const { token, hash } = newOpaqueToken();
  const expiresAt = new Date(ctx.services.now().getTime() + 14 * 86_400_000);
  await ctx.tx.insert(invitations).values({
    id,
    organizationId: null,
    emailCiphertext: ctx.services.crypto.encrypt(email, aadFor('invitations', 'email', id)),
    emailBidx: ctx.services.crypto.blindIndex('email', email),
    displayName: partner.displayName,
    title: t(ctx.locale, (partner.kind === 'partner' ? 'partners.invitation.title.partner' : 'partners.invitation.title.affiliate') as MessageKey),
    tokenHash: hash,
    expiresAt,
    invitedBy: actor.userId,
  });
  await ctx.tx.update(partners).set({ invitationId: id }).where(eq(partners.id, partner.id));
  const link = `${ctx.services.config.appUrl}/convite/${token}`;
  const locale = ctx.locale;
  const mail = {
    kind: 'invitation' as const,
    to: email,
    subject: t(locale, 'email.partner_invitation.subject' as MessageKey),
    text: t(locale, 'email.partner_invitation.body' as MessageKey, {
      name: partner.displayName,
      link,
      portal: `${ctx.services.config.appUrl}/parceiro`,
      expires: expiresAt.toLocaleDateString(locale, { timeZone: 'America/Sao_Paulo' }),
    }),
  };
  ctx.afterCommit(() => ctx.services.mailer.send(mail));
  return link;
}

// ── Founder: overview and lists (screen 16) ───────────────────────────────────────
export const partnersOverview = defineAction({
  ...platform,
  id: 'platform.partner.overview',
  method: 'GET',
  path: '/founder/partners/overview',
  summary: S('Afiliados e parceiros: números, regra de comissão e repasses', 'Affiliates and partners: figures, commission rule and payouts', 'Afiliados y socios: cifras, regla de comisión y pagos'),
  permission: 'platform.partner.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ kind: z.enum(['affiliate', 'partner']).optional() }),
  output: z.object({
    partners: z.number().int(),
    signups: z.number().int(),
    subscriptions: z.number().int(),
    commissions: z.array(z.object({ currency: z.string(), earnedCents: z.number().int() })),
    payoutsDue: z.array(z.object({ currency: z.string(), amountCents: z.number().int(), count: z.number().int() })),
    defaultRule: zRule.nullable(),
    program: zProgram,
  }),
  handler: async (ctx, input) => {
    const kindFilter = input.kind ? sql`and p.kind = ${input.kind}` : sql``;
    const counts = await ctx.tx.execute<{ partners: number; signups: number; subs: number }>(sql`
      select
        (select count(*)::int from partners p where p.deleted_at is null ${kindFilter}) as partners,
        (select count(*)::int from partner_attributions a join partners p on p.id = a.partner_id where a.status = 'active' and a.deleted_at is null ${kindFilter}) as signups,
        (select count(*)::int from partner_attributions a join partners p on p.id = a.partner_id
           join subscriptions s on s.id = a.subscription_id
           where a.status = 'active' and a.deleted_at is null and a.first_paid_at is not null and s.status in ('active', 'past_due') ${kindFilter}) as subs`);
    const earned = await ctx.tx.execute<{ currency: string; n: number }>(sql`
      select e.currency, sum(e.amount_cents)::bigint as n from commission_entries e join partners p on p.id = e.partner_id
      where e.kind in ('accrual', 'reversal', 'adjustment') ${kindFilter} group by e.currency order by e.currency`);
    const due = await ctx.tx.execute<{ currency: string; n: number; c: number }>(sql`
      select currency, sum(amount_cents)::bigint as n, count(*)::int as c from payment_payouts
      where beneficiary_type = 'partner' and status in ('pending_approval', 'approved') and deleted_at is null group by currency order by currency`);
    const rules = await ctx.tx
      .select()
      .from(commissionRules)
      .where(and(eq(commissionRules.isDefault, true), eq(commissionRules.status, 'active'), isNull(commissionRules.deletedAt), inArray(commissionRules.appliesTo, [input.kind ?? 'affiliate', 'any'])));
    const def = rules.find((r) => r.appliesTo === (input.kind ?? 'affiliate')) ?? rules[0] ?? null;
    const c = counts.rows[0];
    return {
      partners: Number(c?.partners ?? 0),
      signups: Number(c?.signups ?? 0),
      subscriptions: Number(c?.subs ?? 0),
      commissions: earned.rows.map((r) => ({ currency: r.currency, earnedCents: Number(r.n) })),
      payoutsDue: due.rows.map((r) => ({ currency: r.currency, amountCents: Number(r.n), count: Number(r.c) })),
      defaultRule: def ? ruleOut(def) : null,
      program: { ...(await loadProgram(ctx.tx)) },
    };
  },
});

export const listPartners = defineAction({
  ...platform,
  id: 'platform.partner.list',
  method: 'GET',
  path: '/founder/partners',
  summary: S('Listar afiliados e parceiros', 'List affiliates and partners', 'Listar afiliados y socios'),
  permission: 'platform.partner.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, kind: z.enum(['affiliate', 'partner']).optional(), status: z.enum(['pending', 'active', 'suspended', 'deleted']).optional(), q: z.string().trim().min(2).max(100).optional() }),
  output: pageOutput(zPartnerRow),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const r = await ctx.tx.execute<{
      id: string; kind: 'affiliate' | 'partner'; display_name: string; origin: string | null; country_code: string; currency: string; status: 'pending' | 'active' | 'suspended';
      deal_label: string | null; user_id: string | null; created_at: Date; deleted: boolean; clicks: number; signups: number; sales: number; commission: number;
    }>(sql`
      select p.id, p.kind, p.display_name, p.origin, p.country_code, p.currency, p.status, p.deal_label, p.user_id, p.created_at,
        (p.deleted_at is not null) as deleted,
        coalesce((select sum(clicks_count) from partner_links l where l.partner_id = p.id and l.deleted_at is null), 0)::bigint as clicks,
        coalesce((select sum(signups_count) from partner_links l where l.partner_id = p.id and l.deleted_at is null), 0)::bigint as signups,
        coalesce((select sum(conversions_count) from partner_links l where l.partner_id = p.id and l.deleted_at is null), 0)::bigint as sales,
        coalesce((select sum(amount_cents) from commission_entries e where e.partner_id = p.id and e.currency = p.currency
                  and e.kind in ('accrual', 'reversal', 'adjustment')), 0)::bigint as commission
      from partners p
      where ${input.status === 'deleted' ? sql`p.deleted_at is not null` : sql`p.deleted_at is null`}
        ${input.kind ? sql`and p.kind = ${input.kind}` : sql``}
        ${input.status && input.status !== 'deleted' ? sql`and p.status = ${input.status}` : sql``}
        ${input.q ? sql`and (p.display_name ilike ${'%' + input.q.replace(/[%_\\]/g, '\\$&') + '%'} or p.origin ilike ${'%' + input.q.replace(/[%_\\]/g, '\\$&') + '%'})` : sql``}
        ${cursor ? sql`and (p.created_at, p.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
      order by p.created_at desc, p.id desc
      limit ${limit + 1}`);
    const page = r.rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((p) => ({
        id: p.id,
        kind: p.kind,
        displayName: p.display_name,
        origin: p.origin,
        countryCode: p.country_code,
        currency: p.currency,
        status: p.status,
        dealLabel: p.deal_label,
        hasAccount: p.user_id !== null,
        clicks: Number(p.clicks),
        signups: Number(p.signups),
        sales: Number(p.sales),
        commissionCents: Number(p.commission),
        deleted: p.deleted,
        createdAt: iso(new Date(p.created_at)),
      })),
      nextCursor: r.rows.length > limit && last ? encodeCursor([iso(new Date(last.created_at)), last.id]) : null,
    };
  },
});

const zPartnerDetail = z.object({
  id: zId(),
  kind: z.enum(['affiliate', 'partner']),
  displayName: z.string(),
  email: z.string(),
  origin: z.string().nullable(),
  countryCode: z.string(),
  currency: z.string(),
  status: z.enum(['pending', 'active', 'suspended']),
  suspendedReason: z.string().nullable(),
  dealLabel: z.string().nullable(),
  dealTerms: z.string().nullable(),
  notes: z.string().nullable(),
  hasAccount: z.boolean(),
  invitationPending: z.boolean(),
  rule: zRule.nullable(),
  ruleIsOwn: z.boolean(),
  taxIdType: z.string().nullable(),
  taxIdHint: z.string().nullable(),
  pixKeyHint: z.string().nullable(),
  payoutMethod: z.enum(['pix', 'stripe', 'none']),
  links: z.array(zLink),
  attributions: z.array(zAttribution),
  balances: z.array(zBalance),
  recentEntries: z.array(zEntry),
  payouts: z.array(zPayout),
  deleted: z.boolean(),
  createdAt: zIso(),
});

async function partnerDetail(ctx: ActionContext, id: string, includeDeleted = false): Promise<z.input<typeof zPartnerDetail>> {
  const p = await partnerById(ctx.tx, id, { includeDeleted });
  const now = ctx.services.now();
  const links = await ctx.tx.select().from(partnerLinks).where(and(eq(partnerLinks.partnerId, p.id), isNull(partnerLinks.deletedAt))).orderBy(desc(partnerLinks.createdAt));
  const attrs = await ctx.tx
    .select({ a: partnerAttributions, name: organizations.name })
    .from(partnerAttributions)
    .innerJoin(organizations, eq(organizations.id, partnerAttributions.referredOrganizationId))
    .where(and(eq(partnerAttributions.partnerId, p.id), isNull(partnerAttributions.deletedAt)))
    .orderBy(desc(partnerAttributions.attributedAt))
    .limit(50);
  const entries = await ctx.tx.select().from(commissionEntries).where(eq(commissionEntries.partnerId, p.id)).orderBy(desc(commissionEntries.createdAt), desc(commissionEntries.id)).limit(20);
  const payouts = p.userId
    ? await ctx.tx.select().from(paymentPayouts).where(and(eq(paymentPayouts.beneficiaryUserId, p.userId), eq(paymentPayouts.beneficiaryType, 'partner'))).orderBy(desc(paymentPayouts.createdAt)).limit(20)
    : [];
  const rule = await ruleForPartner(ctx.tx, p);
  const [inv] = p.invitationId ? await ctx.tx.select().from(invitations).where(eq(invitations.id, p.invitationId)) : [];
  const taxId = p.taxIdCiphertext && p.taxIdType ? formatTaxId(p.taxIdType, await ctx.services.crypto.decrypt(p.taxIdCiphertext, taxAad(p.id))) : null;
  let payoutMethod: 'pix' | 'stripe' | 'none' = 'none';
  if (p.pixKeyCiphertext) payoutMethod = 'pix';
  else if (p.payoutAccountId) payoutMethod = 'stripe';
  return {
    id: p.id,
    kind: p.kind,
    displayName: p.displayName,
    email: await ctx.services.crypto.decrypt(p.emailCiphertext, emailAadOf(p.id)),
    origin: p.origin,
    countryCode: p.countryCode,
    currency: p.currency,
    status: p.status,
    suspendedReason: p.suspendedReason,
    dealLabel: p.dealLabel,
    dealTerms: p.dealTerms,
    notes: p.notes,
    hasAccount: p.userId !== null,
    invitationPending: !!inv && !inv.acceptedAt && !inv.revokedAt && inv.expiresAt > now,
    rule: rule ? ruleOut(rule) : null,
    ruleIsOwn: !!p.commissionRuleId && rule?.id === p.commissionRuleId,
    taxIdType: p.taxIdType,
    // Founder sees only the last digits (law 17: least privilege); the partner sees the full value.
    taxIdHint: taxId ? `•••${taxId.slice(-4)}` : null,
    pixKeyHint: p.pixKeyHint,
    payoutMethod,
    links: links.map((l) => linkOut(ctx, l)),
    attributions: attrs.map(({ a, name }) => ({
      id: a.id,
      organizationName: name,
      code: a.codeUsed,
      status: a.status,
      rejectionReason: a.rejectionReason,
      attributedAt: iso(a.attributedAt),
      firstPaidAt: isoOrNull(a.firstPaidAt),
      paidInvoices: a.paidInvoices,
    })),
    balances: [...(await balances(ctx.tx, p.id, now))],
    recentEntries: await entriesOut(ctx.tx, entries, now),
    payouts: await payoutsOut(ctx.tx, payouts),
    deleted: p.deletedAt !== null,
    createdAt: iso(p.createdAt),
  };
}

export const getPartner = defineAction({
  ...platform,
  id: 'platform.partner.get',
  method: 'GET',
  path: '/founder/partners/{partnerId}',
  summary: S('Um afiliado ou parceiro: links, indicações, comissões e repasses', 'An affiliate or partner: links, referrals, commissions and payouts', 'Un afiliado o socio: enlaces, referidos, comisiones y pagos'),
  permission: 'platform.partner.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ partnerId: zId() }),
  output: zPartnerDetail,
  handler: async (ctx, input) => partnerDetail(ctx, input.partnerId, true),
});

export const createPartner = defineAction({
  ...platform,
  id: 'platform.partner.create',
  method: 'POST',
  path: '/founder/partners',
  summary: S('Cadastrar um afiliado ou parceiro, com link e convite', 'Register an affiliate or partner, with a link and an invitation', 'Registrar un afiliado o socio, con enlace e invitación'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    kind: z.enum(['affiliate', 'partner']),
    displayName: z.string().trim().min(2).max(200),
    email: z.string().max(254),
    origin: z.string().trim().max(120).optional(),
    countryCode: zCountryCode().default('BR'),
    commissionRuleId: zId().nullable().optional(),
    dealLabel: z.string().trim().max(120).optional(),
    dealTerms: z.string().trim().max(2000).optional(),
    notes: z.string().trim().max(2000).optional(),
    link: z.object(zLinkInput).optional(),
    invite: z.boolean().default(true),
  }),
  output: zPartnerDetail.extend({ invitationLink: z.string().nullable() }),
  handler: async (ctx, input) => {
    const email = normalizeEmail(input.email);
    if (!email) throw new AppError('validation_failed', { details: { fields: { email: 'validation.email' } } });
    const bidx = ctx.services.crypto.blindIndex('email', email);
    const [dup] = await ctx.tx.select({ id: partners.id }).from(partners).where(and(eq(partners.emailBidx, bidx), isNull(partners.deletedAt)));
    if (dup) throw new AppError('already_exists', { details: { reason: 'partner_email', partnerId: dup.id } });
    if (input.commissionRuleId) await activeRule(ctx.tx, input.commissionRuleId);
    const country = await loadCountrySettings(ctx.tx, input.countryCode);
    const id = newId();
    const [row] = await ctx.tx
      .insert(partners)
      .values({
        id,
        kind: input.kind,
        displayName: input.displayName,
        emailCiphertext: ctx.services.crypto.encrypt(email, emailAadOf(id)),
        emailBidx: bidx,
        origin: input.origin ?? null,
        countryCode: input.countryCode,
        currency: country.currency,
        commissionRuleId: input.commissionRuleId ?? null,
        dealLabel: input.dealLabel ?? null,
        dealTerms: input.dealTerms ?? null,
        notes: input.notes ?? null,
      })
      .returning();
    // An existing account with this e-mail becomes the partner's portal account right away.
    const existingUser = await ctx.tx.execute<{ id: string }>(sql`select id from users where email_bidx = ${bidx} and deleted_at is null limit 1`);
    if (existingUser.rows[0]) await ctx.tx.update(partners).set({ userId: existingUser.rows[0].id, status: 'active' }).where(eq(partners.id, id));
    await createLink(ctx.tx, row!, input.link ?? { landingPath: '/' });
    const invitationLink = input.invite && !existingUser.rows[0] ? await invitePartner(ctx, row!, email) : null;
    const after = await partnerDetail(ctx, id);
    await ctx.audit({ action: 'platform.partner.create', targetType: 'partner', targetId: id, after: { ...after, email: undefined } });
    return { ...after, invitationLink };
  },
});

export const updatePartner = defineAction({
  ...platform,
  id: 'platform.partner.update',
  method: 'PATCH',
  path: '/founder/partners/{partnerId}',
  summary: S('Editar um afiliado ou parceiro', 'Edit an affiliate or partner', 'Editar un afiliado o socio'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    partnerId: zId(),
    displayName: z.string().trim().min(2).max(200).optional(),
    origin: z.string().trim().max(120).nullable().optional(),
    commissionRuleId: zId().nullable().optional(),
    dealLabel: z.string().trim().max(120).nullable().optional(),
    dealTerms: z.string().trim().max(2000).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  }),
  output: zPartnerDetail,
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId, { lock: true });
    if (input.commissionRuleId) await activeRule(ctx.tx, input.commissionRuleId);
    const before = await partnerDetail(ctx, p.id);
    const patch: Partial<typeof partners.$inferInsert> = {};
    for (const k of ['displayName', 'origin', 'commissionRuleId', 'dealLabel', 'dealTerms', 'notes'] as const) {
      if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
    }
    if (Object.keys(patch).length) await ctx.tx.update(partners).set(patch).where(eq(partners.id, p.id));
    const after = await partnerDetail(ctx, p.id);
    await ctx.audit({ action: 'platform.partner.update', targetType: 'partner', targetId: p.id, before: { ...before, email: undefined }, after: { ...after, email: undefined } });
    return after;
  },
});

export const setPartnerStatus = defineAction({
  ...platform,
  id: 'platform.partner.set_status',
  method: 'POST',
  path: '/founder/partners/{partnerId}/status',
  summary: S('Ativar ou suspender um afiliado ou parceiro', 'Activate or suspend an affiliate or partner', 'Activar o suspender un afiliado o socio'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ partnerId: zId(), status: z.enum(['active', 'suspended']), reason: zReason() }),
  output: zPartnerDetail,
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId, { lock: true });
    if (input.status === 'active' && !p.userId) throw new AppError('invalid_state', { details: { reason: 'partner_without_account' } });
    await ctx.tx.update(partners).set({ status: input.status, suspendedReason: input.status === 'suspended' ? input.reason : null }).where(eq(partners.id, p.id));
    if (input.status === 'suspended') await ctx.tx.update(partnerLinks).set({ status: 'paused' }).where(and(eq(partnerLinks.partnerId, p.id), isNull(partnerLinks.deletedAt)));
    await ctx.audit({ action: 'platform.partner.set_status', targetType: 'partner', targetId: p.id, reason: input.reason, before: { status: p.status }, after: { status: input.status } });
    return partnerDetail(ctx, p.id);
  },
});

export const reinvitePartner = defineAction({
  ...platform,
  id: 'platform.partner.invite',
  method: 'POST',
  path: '/founder/partners/{partnerId}/invite',
  summary: S('Enviar de novo o convite do portal do parceiro', 'Send the partner-portal invitation again', 'Enviar de nuevo la invitación al portal del socio'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ partnerId: zId() }),
  output: z.object({ invitationLink: z.string() }),
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId, { lock: true });
    if (p.userId) throw new AppError('invalid_state', { details: { reason: 'partner_has_account' } });
    if (p.invitationId) await ctx.tx.update(invitations).set({ revokedAt: ctx.services.now(), revokedBy: requireActor(ctx).userId }).where(and(eq(invitations.id, p.invitationId), isNull(invitations.acceptedAt)));
    const email = await ctx.services.crypto.decrypt(p.emailCiphertext, emailAadOf(p.id));
    return { invitationLink: await invitePartner(ctx, p, email) };
  },
});

export const deletePartner = defineAction({
  ...platform,
  id: 'platform.partner.delete',
  method: 'POST',
  path: '/founder/partners/{partnerId}/delete',
  summary: S('Excluir um afiliado ou parceiro (recuperável)', 'Delete an affiliate or partner (restorable)', 'Eliminar un afiliado o socio (recuperable)'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ partnerId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId, { lock: true });
    const now = ctx.services.now();
    const open = p.userId
      ? await ctx.tx.select({ id: paymentPayouts.id }).from(paymentPayouts).where(and(eq(paymentPayouts.beneficiaryUserId, p.userId), inArray(paymentPayouts.status, ['pending_approval', 'approved', 'processing']))).limit(1)
      : [];
    if (open.length) throw new AppError('conflict', { details: { reason: 'open_payouts' } });
    await ctx.tx.update(partners).set({ deletedAt: now, deletionReason: input.reason }).where(eq(partners.id, p.id));
    await ctx.tx.update(partnerLinks).set({ status: 'paused' }).where(and(eq(partnerLinks.partnerId, p.id), isNull(partnerLinks.deletedAt)));
    await ctx.audit({ action: 'platform.partner.delete', targetType: 'partner', targetId: p.id, reason: input.reason });
    return OK;
  },
});

export const restorePartner = defineAction({
  ...platform,
  id: 'platform.partner.restore',
  method: 'POST',
  path: '/founder/partners/{partnerId}/restore',
  summary: S('Restaurar um afiliado ou parceiro', 'Restore an affiliate or partner', 'Restaurar un afiliado o socio'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ partnerId: zId() }),
  output: zPartnerDetail,
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId, { includeDeleted: true, lock: true });
    if (!p.deletedAt) throw new AppError('conflict', { details: { reason: 'not_deleted' } });
    const [taken] = await ctx.tx.select({ id: partners.id }).from(partners).where(and(eq(partners.emailBidx, p.emailBidx), isNull(partners.deletedAt)));
    if (taken) throw new AppError('already_exists', { details: { reason: 'partner_email' } });
    await ctx.tx.update(partners).set({ deletedAt: null }).where(eq(partners.id, p.id));
    await ctx.audit({ action: 'platform.partner.restore', targetType: 'partner', targetId: p.id });
    return partnerDetail(ctx, p.id);
  },
});

export const createPartnerLink = defineAction({
  ...platform,
  id: 'platform.partner.link_create',
  method: 'POST',
  path: '/founder/partners/{partnerId}/links',
  summary: S('Criar um link ou código de indicação', 'Create a referral link or code', 'Crear un enlace o código de referido'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ partnerId: zId(), ...zLinkInput }),
  output: zLink,
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId);
    const l = await createLink(ctx.tx, p, input);
    const out = linkOut(ctx, l);
    await ctx.audit({ action: 'platform.partner.link_create', targetType: 'partner_link', targetId: l.id, after: out });
    return out;
  },
});

export const updatePartnerLink = defineAction({
  ...platform,
  id: 'platform.partner.link_update',
  method: 'PATCH',
  path: '/founder/partner-links/{linkId}',
  summary: S('Pausar, reativar ou renomear um link de indicação', 'Pause, resume or rename a referral link', 'Pausar, reactivar o renombrar un enlace de referido'),
  permission: 'platform.partner.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ linkId: zId(), status: z.enum(['active', 'paused']).optional(), label: z.string().trim().max(120).nullable().optional() }),
  output: zLink,
  handler: async (ctx, input) => {
    const [l] = await ctx.tx.select().from(partnerLinks).where(and(eq(partnerLinks.id, input.linkId), isNull(partnerLinks.deletedAt)));
    if (!l) throw new AppError('not_found', { details: { resource: 'partner_link' } });
    const patch = { ...(input.status ? { status: input.status } : {}), ...(input.label !== undefined ? { label: input.label } : {}) };
    // An empty edit changes nothing (and must not reach the database as an empty UPDATE).
    const [row] = Object.keys(patch).length ? await ctx.tx.update(partnerLinks).set(patch).where(eq(partnerLinks.id, l.id)).returning() : [l];
    const out = linkOut(ctx, row!);
    await ctx.audit({ action: 'platform.partner.link_update', targetType: 'partner_link', targetId: l.id, before: linkOut(ctx, l), after: out });
    return out;
  },
});

// ── Commission rules and the program ──────────────────────────────────────────────
async function activeRule(tx: Tx, id: string) {
  const [r] = await tx.select().from(commissionRules).where(and(eq(commissionRules.id, id), isNull(commissionRules.deletedAt), eq(commissionRules.status, 'active')));
  if (!r) throw new AppError('not_found', { details: { resource: 'commission_rule' } });
  return r;
}

const zRuleInput = {
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['percent', 'fixed']),
  percentBp: z.number().int().min(1).max(10_000).nullable().optional(),
  amountCents: z.number().int().min(1).max(100_000_000).nullable().optional(),
  currency: zCurrency().nullable().optional(),
  duration: z.enum(['one_off', 'recurring']),
  recurringMonths: z.number().int().min(1).max(120).nullable().optional(),
  tiers: z.array(zTier).max(10).default([]),
  appliesTo: z.enum(['affiliate', 'partner', 'any']).default('any'),
  isDefault: z.boolean().default(false),
  description: z.string().trim().max(500).nullable().optional(),
};

function checkRule(input: { kind: 'percent' | 'fixed'; percentBp?: number | null; amountCents?: number | null; currency?: string | null; duration: string; recurringMonths?: number | null; tiers: z.infer<typeof zTier>[] }) {
  const fields: Record<string, string> = {};
  if (input.kind === 'percent' && !input.percentBp) fields.percentBp = 'validation.required';
  if (input.kind === 'fixed' && !input.amountCents) fields.amountCents = 'validation.required';
  if (input.kind === 'fixed' && !input.currency) fields.currency = 'validation.required';
  if (input.duration === 'one_off' && input.recurringMonths) fields.recurringMonths = 'validation.commission_duration';
  const tierProblem = validateTiers(input.tiers, input.kind);
  if (tierProblem) fields.tiers = `validation.${tierProblem}`;
  if (Object.keys(fields).length) throw new AppError('validation_failed', { details: { fields } });
}

async function clearOtherDefaults(tx: Tx, appliesTo: string, keepId: string) {
  await tx.update(commissionRules).set({ isDefault: false }).where(and(eq(commissionRules.appliesTo, appliesTo as 'any'), eq(commissionRules.isDefault, true), sql`${commissionRules.id} <> ${keepId}`));
}

export const listRules = defineAction({
  ...platform,
  id: 'platform.commission.rule_list',
  method: 'GET',
  path: '/founder/commission-rules',
  summary: S('Regras de comissão', 'Commission rules', 'Reglas de comisión'),
  permission: 'platform.commission.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ view: z.enum(['active', 'archived']).default('active') }),
  output: z.object({ items: z.array(zRule) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx.select().from(commissionRules).where(and(isNull(commissionRules.deletedAt), eq(commissionRules.status, input.view))).orderBy(desc(commissionRules.isDefault), commissionRules.name);
    const counts = await ctx.tx.execute<{ rule: string; n: number }>(sql`
      select commission_rule_id as rule, count(*)::int as n from partners where deleted_at is null and commission_rule_id is not null group by commission_rule_id`);
    const by = new Map(counts.rows.map((c) => [c.rule, Number(c.n)]));
    return { items: rows.map((r) => ruleOut(r, by.get(r.id) ?? 0)) };
  },
});

export const createRule = defineAction({
  ...platform,
  id: 'platform.commission.rule_create',
  method: 'POST',
  path: '/founder/commission-rules',
  summary: S('Criar uma regra de comissão', 'Create a commission rule', 'Crear una regla de comisión'),
  permission: 'platform.commission.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zRuleInput),
  output: zRule,
  handler: async (ctx, input) => {
    checkRule(input);
    const id = newId();
    if (input.isDefault) await clearOtherDefaults(ctx.tx, input.appliesTo, id);
    const [row] = await ctx.tx
      .insert(commissionRules)
      .values({
        id,
        name: input.name,
        kind: input.kind,
        percentBp: input.kind === 'percent' ? (input.percentBp ?? null) : null,
        amountCents: input.kind === 'fixed' ? (input.amountCents ?? null) : null,
        currency: input.kind === 'fixed' ? (input.currency ?? null) : null,
        duration: input.duration,
        recurringMonths: input.duration === 'recurring' ? (input.recurringMonths ?? null) : null,
        tiers: input.tiers,
        appliesTo: input.appliesTo,
        isDefault: input.isDefault,
        description: input.description ?? null,
      })
      .returning();
    const out = ruleOut(row!);
    await ctx.audit({ action: 'platform.commission.rule_create', targetType: 'commission_rule', targetId: id, after: out });
    return out;
  },
});

export const updateRule = defineAction({
  ...platform,
  id: 'platform.commission.rule_update',
  method: 'PATCH',
  path: '/founder/commission-rules/{ruleId}',
  summary: S('Editar uma regra de comissão (vale para comissões futuras)', 'Edit a commission rule (applies to future commissions)', 'Editar una regla de comisión (vale para comisiones futuras)'),
  permission: 'platform.commission.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ ruleId: zId(), ...zRuleInput }),
  output: zRule,
  handler: async (ctx, input) => {
    const before = await activeRule(ctx.tx, input.ruleId);
    checkRule(input);
    if (input.isDefault) await clearOtherDefaults(ctx.tx, input.appliesTo, before.id);
    const [row] = await ctx.tx
      .update(commissionRules)
      .set({
        name: input.name,
        kind: input.kind,
        percentBp: input.kind === 'percent' ? (input.percentBp ?? null) : null,
        amountCents: input.kind === 'fixed' ? (input.amountCents ?? null) : null,
        currency: input.kind === 'fixed' ? (input.currency ?? null) : null,
        duration: input.duration,
        recurringMonths: input.duration === 'recurring' ? (input.recurringMonths ?? null) : null,
        tiers: input.tiers,
        appliesTo: input.appliesTo,
        isDefault: input.isDefault,
        description: input.description ?? null,
      })
      .where(eq(commissionRules.id, before.id))
      .returning();
    const out = ruleOut(row!);
    await ctx.audit({ action: 'platform.commission.rule_update', targetType: 'commission_rule', targetId: before.id, before: ruleOut(before), after: out });
    return out;
  },
});

export const archiveRule = defineAction({
  ...platform,
  id: 'platform.commission.rule_archive',
  method: 'POST',
  path: '/founder/commission-rules/{ruleId}/archive',
  summary: S('Arquivar ou reativar uma regra de comissão', 'Archive or reactivate a commission rule', 'Archivar o reactivar una regla de comisión'),
  permission: 'platform.commission.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ruleId: zId(), archived: z.boolean() }),
  output: zRule,
  handler: async (ctx, input) => {
    const [r] = await ctx.tx.select().from(commissionRules).where(and(eq(commissionRules.id, input.ruleId), isNull(commissionRules.deletedAt)));
    if (!r) throw new AppError('not_found', { details: { resource: 'commission_rule' } });
    if (input.archived) {
      const [used] = await ctx.tx.select({ id: partners.id }).from(partners).where(and(eq(partners.commissionRuleId, r.id), isNull(partners.deletedAt))).limit(1);
      if (used) throw new AppError('conflict', { details: { reason: 'rule_in_use' } });
    }
    const [row] = await ctx.tx.update(commissionRules).set({ status: input.archived ? 'archived' : 'active', isDefault: input.archived ? false : r.isDefault }).where(eq(commissionRules.id, r.id)).returning();
    await ctx.audit({ action: 'platform.commission.rule_archive', targetType: 'commission_rule', targetId: r.id, before: { status: r.status }, after: { status: row!.status } });
    return ruleOut(row!);
  },
});

export const getProgram = defineAction({
  ...platform,
  id: 'platform.commission.program_get',
  method: 'GET',
  path: '/founder/partners/program',
  summary: S('Regras do programa (atribuição, carência, repasse mínimo)', 'Program rules (attribution, hold period, minimum payout)', 'Reglas del programa (atribución, carencia, pago mínimo)'),
  permission: 'platform.commission.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zProgram,
  handler: async (ctx) => ({ ...(await loadProgram(ctx.tx)) }),
});

export const updateProgram = defineAction({
  ...platform,
  id: 'platform.commission.program_update',
  method: 'PUT',
  path: '/founder/partners/program',
  summary: S('Definir as regras do programa de parceiros', 'Set the partner program’s rules', 'Definir las reglas del programa de socios'),
  permission: 'platform.commission.manage',
  audit: 'mutation',
  ai: 'propose',
  input: zProgram.partial(),
  output: zProgram,
  handler: async (ctx, input) => {
    const before = await loadProgram(ctx.tx);
    const after = { ...DEFAULT_PROGRAM, ...before, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
    await saveProgram(ctx.tx, after);
    await ctx.audit({ action: 'platform.commission.program_update', targetType: 'partner_program', targetId: 'partners.program', before, after });
    return { ...after };
  },
});

export const adjustCommission = defineAction({
  ...platform,
  id: 'platform.commission.adjust',
  method: 'POST',
  path: '/founder/partners/{partnerId}/adjustments',
  summary: S('Lançar um ajuste de comissão (crédito ou débito, com motivo)', 'Post a commission adjustment (credit or debit, with a reason)', 'Registrar un ajuste de comisión (crédito o débito, con motivo)'),
  permission: 'platform.commission.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ partnerId: zId(), amountCents: z.number().int().min(-100_000_000).max(100_000_000).refine((v) => v !== 0, 'validation.required'), currency: zCurrency(), reason: zReason(), idempotencyKey: z.string().max(100).optional() }),
  output: z.object({ balances: z.array(zBalance) }),
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId, { lock: true });
    const id = newId();
    await ctx.tx
      .insert(commissionEntries)
      .values({ id, partnerId: p.id, kind: 'adjustment', amountCents: input.amountCents, currency: input.currency, availableAt: ctx.services.now(), sourceKey: `adjustment:${input.idempotencyKey ?? id}`, reason: input.reason, actorUserId: requireActor(ctx).userId })
      .onConflictDoNothing();
    await ctx.audit({ action: 'platform.commission.adjust', targetType: 'partner', targetId: p.id, reason: input.reason, after: { amountCents: input.amountCents, currency: input.currency } });
    return { balances: [...(await balances(ctx.tx, p.id, ctx.services.now()))] };
  },
});

export const partnerLedger = defineAction({
  ...platform,
  id: 'platform.commission.ledger',
  method: 'GET',
  path: '/founder/partners/{partnerId}/ledger',
  summary: S('Livro de comissões de um afiliado ou parceiro', 'An affiliate’s or partner’s commission ledger', 'Libro de comisiones de un afiliado o socio'),
  permission: 'platform.commission.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ partnerId: zId(), ...zPageInput }),
  output: pageOutput(zEntry),
  handler: async (ctx, input) => {
    await partnerById(ctx.tx, input.partnerId, { includeDeleted: true });
    return ledgerPage(ctx.tx, input.partnerId, input, ctx.services.now());
  },
});

// ── Payouts (approval) ────────────────────────────────────────────────────────────
export const listPayouts = defineAction({
  ...platform,
  id: 'platform.payout.list',
  method: 'GET',
  path: '/founder/payouts',
  summary: S('Repasses a afiliados, parceiros e agentes', 'Payouts to affiliates, partners and agents', 'Pagos a afiliados, socios y agentes'),
  permission: 'platform.payout.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, status: z.enum(['pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled']).optional() }),
  output: pageOutput(zPayout),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(paymentPayouts)
      .where(
        and(
          inArray(paymentPayouts.beneficiaryType, [...NETWORK_BENEFICIARIES]),
          eq(paymentPayouts.direction, 'outgoing'),
          isNull(paymentPayouts.deletedAt),
          input.status ? eq(paymentPayouts.status, input.status) : undefined,
          cursor ? sql`(${paymentPayouts.createdAt}, ${paymentPayouts.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(paymentPayouts.createdAt), desc(paymentPayouts.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: await payoutsOut(ctx.tx, page), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

export const getPayout = defineAction({
  ...platform,
  id: 'platform.payout.get',
  method: 'GET',
  path: '/founder/payouts/{payoutId}',
  summary: S('Um repasse a afiliado, parceiro ou agente', 'A payout to an affiliate, partner or agent', 'Un pago a afiliado, socio o agente'),
  permission: 'platform.payout.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ payoutId: zId() }),
  output: zPayout.extend({ balances: z.array(zBalance), recentEntries: z.array(zEntry) }),
  handler: async (ctx, input) => {
    const [p] = await ctx.tx.select().from(paymentPayouts).where(and(eq(paymentPayouts.id, input.payoutId), inArray(paymentPayouts.beneficiaryType, [...NETWORK_BENEFICIARIES]), eq(paymentPayouts.direction, 'outgoing')));
    if (!p) throw new AppError('not_found', { details: { resource: 'payout' } });
    const [out] = await payoutsOut(ctx.tx, [p]);
    const now = ctx.services.now();
    if (out!.agentId) {
      // An agent's balance: accrued commissions and what is still available (nothing is held for agents).
      const agentBalances = await commissionBalances(ctx.tx, [out!.agentId]);
      return { ...out!, balances: agentBalances.map((b) => ({ currency: b.currency, pendingCents: 0, availableCents: b.available, earnedCents: b.accrued, paidOutCents: b.accrued - b.available })), recentEntries: [] };
    }
    if (!out!.partnerId) return { ...out!, balances: [], recentEntries: [] };
    const entries = await ctx.tx.select().from(commissionEntries).where(eq(commissionEntries.partnerId, out!.partnerId)).orderBy(desc(commissionEntries.createdAt)).limit(20);
    return { ...out!, balances: [...(await balances(ctx.tx, out!.partnerId, now))], recentEntries: await entriesOut(ctx.tx, entries, now) };
  },
});

export const createPayoutForPartner = defineAction({
  ...platform,
  id: 'platform.payout.create',
  method: 'POST',
  path: '/founder/partners/{partnerId}/payouts',
  summary: S('Preparar um repasse do saldo disponível', 'Prepare a payout of the available balance', 'Preparar un pago del saldo disponible'),
  permission: 'platform.payout.approve',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ partnerId: zId(), currency: zCurrency(), amountCents: z.number().int().min(1).optional() }),
  output: z.object({ payoutId: zId() }),
  handler: async (ctx, input) => {
    const p = await partnerById(ctx.tx, input.partnerId);
    const payoutId = await requestPayout(ctx.tx, ctx.services, p, { currency: input.currency, amountCents: input.amountCents, actorUserId: requireActor(ctx).userId });
    await ctx.audit({ action: 'platform.payout.create', targetType: 'payout', targetId: payoutId, after: { partnerId: p.id, currency: input.currency, amountCents: input.amountCents ?? null } });
    return { payoutId };
  },
});

async function pendingPayout(ctx: ActionContext, id: string) {
  const [p] = await ctx.tx.select().from(paymentPayouts).where(and(eq(paymentPayouts.id, id), inArray(paymentPayouts.beneficiaryType, [...NETWORK_BENEFICIARIES]), eq(paymentPayouts.direction, 'outgoing'))).for('update');
  if (!p) throw new AppError('not_found', { details: { resource: 'payout' } });
  if (p.status !== 'pending_approval') throw new AppError('invalid_state', { details: { status: p.status } });
  return p;
}

export const approvePayout = defineAction({
  ...platform,
  id: 'platform.payout.approve',
  method: 'POST',
  path: '/founder/payouts/{payoutId}/approve',
  summary: S('Aprovar e enviar um repasse', 'Approve and send a payout', 'Aprobar y enviar un pago'),
  permission: 'platform.payout.approve',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ payoutId: zId() }),
  output: zPayout,
  handler: async (ctx, input) => {
    const p = await pendingPayout(ctx, input.payoutId);
    const actor = requireActor(ctx);
    // Nobody approves money for themselves.
    if (p.beneficiaryUserId === actor.userId) throw new AppError('cannot_grant_self');
    const [row] = await ctx.tx.update(paymentPayouts).set({ status: 'approved', approvedBy: actor.userId, approvedAt: ctx.services.now() }).where(eq(paymentPayouts.id, p.id)).returning();
    await ctx.audit({ action: 'platform.payout.approve', targetType: 'payout', targetId: p.id, before: { status: p.status }, after: { status: 'approved', amountCents: p.amountCents, currency: p.currency } });
    // Sent once the approval is committed; the maintenance job retries anything left approved.
    ctx.afterCommit(async () => void (await sendPartnerPayout(ctx.services, p.id)));
    const [out] = await payoutsOut(ctx.tx, [row!]);
    return out!;
  },
});

export const rejectPayout = defineAction({
  ...platform,
  id: 'platform.payout.reject',
  method: 'POST',
  path: '/founder/payouts/{payoutId}/reject',
  summary: S('Recusar um repasse (o valor volta ao saldo)', 'Reject a payout (the amount returns to the balance)', 'Rechazar un pago (el importe vuelve al saldo)'),
  permission: 'platform.payout.approve',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ payoutId: zId(), reason: zReason() }),
  output: zPayout,
  handler: async (ctx, input) => {
    const p = await pendingPayout(ctx, input.payoutId);
    const [row] = await ctx.tx.update(paymentPayouts).set({ status: 'canceled', failureReason: input.reason }).where(eq(paymentPayouts.id, p.id)).returning();
    // Partners: a payout_return ledger entry; agents: the payout's commissions are available again.
    if (row!.beneficiaryType === 'sales_agent') await agentPayoutReturned(ctx.tx, ctx.services, row!, input.reason);
    else await returnPayout(ctx.tx, ctx.services, row!, input.reason);
    await ctx.audit({ action: 'platform.payout.reject', targetType: 'payout', targetId: p.id, reason: input.reason, before: { status: p.status }, after: { status: 'canceled' } });
    const [out] = await payoutsOut(ctx.tx, [row!]);
    return out!;
  },
});

// ── The partner portal (self-service; the handler checks ownership) ───────────────
/** The signed-in person's partner record; claims it on first visit after the invitation was accepted. */
async function myPartner(ctx: ActionContext): Promise<PartnerRow> {
  const actor = requireActor(ctx);
  const [mine] = await ctx.tx.select().from(partners).where(and(eq(partners.userId, actor.userId), isNull(partners.deletedAt)));
  if (mine) return mine;
  // The partner invitation was sent to this e-mail and the account was created from it (or already used it).
  const [claim] = await ctx.tx
    .select({ p: partners })
    .from(partners)
    .innerJoin(users, eq(users.emailBidx, partners.emailBidx))
    .where(and(isNull(partners.deletedAt), isNull(partners.userId), eq(users.id, actor.userId), isNull(users.deletedAt)));
  if (!claim) throw new AppError('not_found', { details: { resource: 'partner' } });
  const [row] = await ctx.tx.update(partners).set({ userId: actor.userId, status: claim.p.status === 'pending' ? 'active' : claim.p.status }).where(eq(partners.id, claim.p.id)).returning();
  return row!;
}

const zPortal = z.object({
  id: zId(),
  kind: z.enum(['affiliate', 'partner']),
  displayName: z.string(),
  status: z.enum(['pending', 'active', 'suspended']),
  countryCode: z.string(),
  currency: z.string(),
  dealLabel: z.string().nullable(),
  rule: zRule.nullable(),
  links: z.array(zLink),
  referrals: z.array(zAttribution.omit({ rejectionReason: true })),
  balances: z.array(zBalance),
  minPayoutCents: z.number().int(),
  payouts: z.array(zPayout),
  tax: z.object({ legalName: z.string().nullable(), taxIdType: z.string().nullable(), taxId: z.string().nullable(), pixKeyType: z.string().nullable(), pixKeyHint: z.string().nullable() }),
  payoutMethod: z.enum(['pix', 'stripe', 'none']),
  payoutAccount: z.object({ status: z.string(), payoutsEnabled: z.boolean() }).nullable(),
});

async function portalOut(ctx: ActionContext, p: PartnerRow): Promise<z.input<typeof zPortal>> {
  const now = ctx.services.now();
  const links = await ctx.tx.select().from(partnerLinks).where(and(eq(partnerLinks.partnerId, p.id), isNull(partnerLinks.deletedAt))).orderBy(desc(partnerLinks.createdAt));
  const attrs = await ctx.tx
    .select({ a: partnerAttributions, name: organizations.name })
    .from(partnerAttributions)
    .innerJoin(organizations, eq(organizations.id, partnerAttributions.referredOrganizationId))
    .where(and(eq(partnerAttributions.partnerId, p.id), eq(partnerAttributions.status, 'active'), isNull(partnerAttributions.deletedAt)))
    .orderBy(desc(partnerAttributions.attributedAt))
    .limit(100);
  const payouts = p.userId ? await ctx.tx.select().from(paymentPayouts).where(and(eq(paymentPayouts.beneficiaryUserId, p.userId), eq(paymentPayouts.beneficiaryType, 'partner'))).orderBy(desc(paymentPayouts.createdAt)).limit(50) : [];
  const rule = await ruleForPartner(ctx.tx, p);
  const program = await loadProgram(ctx.tx);
  const [account] = p.payoutAccountId ? await ctx.tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, p.payoutAccountId)) : [];
  const taxId = p.taxIdCiphertext && p.taxIdType ? formatTaxId(p.taxIdType, await ctx.services.crypto.decrypt(p.taxIdCiphertext, taxAad(p.id))) : null;
  return {
    id: p.id,
    kind: p.kind,
    displayName: p.displayName,
    status: p.status,
    countryCode: p.countryCode,
    currency: p.currency,
    dealLabel: p.dealLabel,
    rule: rule ? ruleOut(rule) : null,
    links: links.map((l) => linkOut(ctx, l)),
    referrals: attrs.map(({ a, name }) => ({ id: a.id, organizationName: name, code: a.codeUsed, status: a.status, attributedAt: iso(a.attributedAt), firstPaidAt: isoOrNull(a.firstPaidAt), paidInvoices: a.paidInvoices })),
    balances: [...(await balances(ctx.tx, p.id, now))],
    minPayoutCents: minPayout(program, p.currency),
    payouts: await payoutsOut(ctx.tx, payouts),
    tax: { legalName: p.legalName, taxIdType: p.taxIdType, taxId, pixKeyType: p.pixKeyType, pixKeyHint: p.pixKeyHint },
    payoutMethod: p.pixKeyCiphertext ? 'pix' : p.payoutAccountId ? 'stripe' : 'none',
    payoutAccount: account ? { status: account.status, payoutsEnabled: account.payoutsEnabled } : null,
  };
}

export const portalGet = defineAction({
  ...portal,
  id: 'partner.portal.get',
  method: 'GET',
  path: '/partner/me',
  summary: S('Meu portal de parceiro: links, indicações, ganhos e repasses', 'My partner portal: links, referrals, earnings and payouts', 'Mi portal de socio: enlaces, referidos, ganancias y pagos'),
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zPortal,
  handler: async (ctx) => portalOut(ctx, await myPartner(ctx)),
});

export const portalLedger = defineAction({
  ...portal,
  id: 'partner.portal.ledger',
  method: 'GET',
  path: '/partner/ledger',
  summary: S('Meu extrato de comissões', 'My commission statement', 'Mi extracto de comisiones'),
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput }),
  output: pageOutput(zEntry),
  handler: async (ctx, input) => ledgerPage(ctx.tx, (await myPartner(ctx)).id, input, ctx.services.now()),
});

export const portalUpdateTax = defineAction({
  ...portal,
  id: 'partner.portal.update_tax',
  method: 'PUT',
  path: '/partner/tax',
  summary: S('Meus dados fiscais e chave Pix', 'My tax data and Pix key', 'Mis datos fiscales y clave Pix'),
  audit: 'mutation',
  ai: 'never',
  // Where the money goes: changing it requires a fresh re-authentication.
  stepUp: true,
  input: z.object({
    legalName: z.string().trim().min(2).max(200),
    taxId: z.object({ type: z.string().max(40), value: z.string().max(40) }),
    pixKey: z.object({ type: z.enum(['cpf', 'cnpj', 'email', 'phone', 'random']), key: z.string().trim().min(3).max(140) }).nullable().optional(),
  }),
  output: zPortal,
  handler: async (ctx, input) => {
    const p = await myPartner(ctx);
    const tax = checkTaxId(p.countryCode, input.taxId);
    if (!tax.ok) throw new AppError('validation_failed', { details: { fields: { [`taxId.${tax.field}`]: tax.message } } });
    const patch: Partial<typeof partners.$inferInsert> = {
      legalName: input.legalName,
      taxIdType: tax.type.id,
      taxIdCiphertext: ctx.services.crypto.encrypt(tax.value, taxAad(p.id)),
      taxIdBidx: taxIdBlindIndex(ctx.services.crypto, tax.type.id, tax.value),
    };
    if (input.pixKey !== undefined) {
      if (input.pixKey === null) Object.assign(patch, { pixKeyType: null, pixKeyCiphertext: null, pixKeyHint: null });
      else {
        const key = input.pixKey.type === 'email' ? normalizeEmail(input.pixKey.key) : input.pixKey.key.replace(/\s/g, '');
        if (!key || (input.pixKey.type === 'cpf' && !/^\d{11}$/.test(key.replace(/\D/g, ''))) || (input.pixKey.type === 'cnpj' && !/^\d{14}$/.test(key.replace(/\D/g, '')))) {
          throw new AppError('validation_failed', { details: { fields: { 'pixKey.key': 'validation.pix_key' } } });
        }
        Object.assign(patch, { pixKeyType: input.pixKey.type, pixKeyCiphertext: ctx.services.crypto.encrypt(key, pixAad(p.id)), pixKeyHint: `${input.pixKey.type} •••${key.slice(-4)}` });
      }
    }
    await ctx.tx.update(partners).set(patch).where(eq(partners.id, p.id));
    await ctx.audit({ action: 'partner.portal.update_tax', targetType: 'partner', targetId: p.id, metadata: { taxIdType: tax.type.id, pixKeyType: input.pixKey?.type ?? null } });
    return portalOut(ctx, { ...p, ...patch });
  },
});

export const portalRequestPayout = defineAction({
  ...portal,
  id: 'partner.portal.request_payout',
  method: 'POST',
  path: '/partner/payouts',
  summary: S('Pedir o repasse do meu saldo disponível', 'Request a payout of my available balance', 'Solicitar el pago de mi saldo disponible'),
  audit: 'mutation',
  ai: 'never',
  // Payout rows have no organization: the handler only ever acts on the caller's own partner record.
  dbScope: 'system',
  input: z.object({ currency: zCurrency(), amountCents: z.number().int().min(1).optional() }),
  output: z.object({ payoutId: zId() }),
  handler: async (ctx, input) => {
    const p = await myPartner(ctx);
    const payoutId = await requestPayout(ctx.tx, ctx.services, p, { currency: input.currency, amountCents: input.amountCents, actorUserId: requireActor(ctx).userId });
    await ctx.audit({ action: 'partner.portal.request_payout', targetType: 'payout', targetId: payoutId, after: { currency: input.currency, amountCents: input.amountCents ?? null } });
    return { payoutId };
  },
});

export const portalConnectStripe = defineAction({
  ...portal,
  id: 'partner.portal.connect_payout_account',
  method: 'POST',
  path: '/partner/payout-account',
  summary: S('Conectar minha conta Stripe para receber repasses no exterior', 'Connect my Stripe account to receive payouts abroad', 'Conectar mi cuenta Stripe para recibir pagos en el exterior'),
  audit: 'mutation',
  ai: 'never',
  stepUp: true,
  dbScope: 'system',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ url: z.string() }),
  handler: async (ctx) => {
    const p = await myPartner(ctx);
    const country = await loadCountrySettings(ctx.tx, p.countryCode);
    if (!country.payoutProviders.includes('stripe')) throw new AppError('provider_unavailable', { details: { provider: 'stripe', country: p.countryCode } });
    const gateway = gatewayOf(ctx.services, 'stripe');
    const urls = { returnUrl: `${ctx.services.config.appUrl}/parceiro/repasses?conta=1`, refreshUrl: `${ctx.services.config.appUrl}/parceiro/repasses?conta=1&renovar=1` };
    if (p.payoutAccountId) {
      const [acc] = await ctx.tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, p.payoutAccountId));
      if (acc?.providerAccountRef && gateway.onboardingLink) return gateway.onboardingLink({ kind: 'connected', accountRef: acc.providerAccountRef }, urls);
    }
    const id = newId();
    const email = await ctx.services.crypto.decrypt(p.emailCiphertext, emailAadOf(p.id));
    const r = await gateway.createConnectedAccount!({
      countryCode: p.countryCode,
      business: { name: p.legalName ?? p.displayName, legalName: p.legalName, email, countryCode: p.countryCode },
      urls,
      idempotencyKey: `partner-account:${id}`,
      reference: id,
    });
    await ctx.tx.insert(paymentAccounts).values({ id, ownerType: 'partner', ownerUserId: p.userId, provider: 'stripe', countryCode: p.countryCode, currency: p.currency, providerAccountRef: r.accountRef, status: r.status });
    await ctx.tx.update(partners).set({ payoutAccountId: id }).where(eq(partners.id, p.id));
    await ctx.audit({ action: 'partner.portal.connect_payout_account', targetType: 'payment_account', targetId: id });
    return { url: r.onboardingUrl ?? urls.returnUrl };
  },
});

export const portalCreateLink = defineAction({
  ...portal,
  id: 'partner.portal.link_create',
  method: 'POST',
  path: '/partner/links',
  summary: S('Criar mais um link de indicação', 'Create another referral link', 'Crear otro enlace de referido'),
  audit: 'mutation',
  ai: 'never',
  input: z.object({ label: z.string().trim().max(120).optional(), landingPath: z.string().regex(/^\/[A-Za-z0-9/_-]*$/).max(200).default('/') }),
  output: zLink,
  handler: async (ctx, input) => {
    const p = await myPartner(ctx);
    if (p.status !== 'active') throw new AppError('invalid_state', { details: { reason: 'partner_not_active' } });
    const count = await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from partner_links where partner_id = ${p.id} and deleted_at is null`);
    if (Number(count.rows[0]?.n ?? 0) >= 20) throw new AppError('conflict', { details: { reason: 'link_limit' } });
    const l = await createLink(ctx.tx, p, { label: input.label, landingPath: input.landingPath });
    await ctx.audit({ action: 'partner.portal.link_create', targetType: 'partner_link', targetId: l.id });
    return linkOut(ctx, l);
  },
});

// ── Public: referral links (privacy-friendly click tracking) ──────────────────────
const zPublicLink = z.object({ code: z.string(), partnerName: z.string(), landingPath: z.string(), utm: z.object({ source: z.string().nullable(), medium: z.string().nullable(), campaign: z.string().nullable() }) });

async function activeLink(tx: Tx, code: string) {
  const c = code.trim();
  const [row] = await tx
    .select({ l: partnerLinks, name: partners.displayName })
    .from(partnerLinks)
    .innerJoin(partners, eq(partners.id, partnerLinks.partnerId))
    .where(and(isNull(partnerLinks.deletedAt), isNull(partners.deletedAt), eq(partners.status, 'active'), eq(partnerLinks.status, 'active'), sql`(${partnerLinks.code} = ${c.toUpperCase()} or ${partnerLinks.slug} = ${c.toLowerCase()})`));
  if (!row) throw new AppError('not_found', { details: { resource: 'referral' } });
  return row;
}

const publicOut = (row: Awaited<ReturnType<typeof activeLink>>): z.input<typeof zPublicLink> => ({
  code: row.l.code,
  partnerName: row.name,
  landingPath: row.l.landingPath,
  utm: { source: row.l.utmSource ?? 'referral', medium: row.l.utmMedium ?? 'partner', campaign: row.l.utmCampaign },
});

export const resolveReferral = defineAction({
  id: 'public.referral.resolve',
  method: 'GET',
  path: '/public/r/{code}',
  summary: S('Resolver um link ou código de indicação', 'Resolve a referral link or code', 'Resolver un enlace o código de referido'),
  tags: ['public'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  rateLimit: { max: 120, windowSeconds: 60, by: 'ip' },
  input: z.object({ code: z.string().trim().min(3).max(80) }),
  output: zPublicLink,
  handler: async (ctx, input) => publicOut(await activeLink(ctx.tx, input.code)),
});

export const recordReferralClick = defineAction({
  id: 'public.referral.click',
  method: 'POST',
  path: '/public/r/{code}/click',
  summary: S('Registrar um clique num link de indicação (sem rastreadores de terceiros)', 'Record a click on a referral link (no third-party trackers)', 'Registrar un clic en un enlace de referido (sin rastreadores de terceros)'),
  tags: ['public'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ code: z.string().trim().min(3).max(80), visitorId: z.uuid().optional(), referrer: z.string().max(2000).optional() }),
  output: zPublicLink,
  handler: async (ctx, input) => {
    const row = await activeLink(ctx.tx, input.code);
    const key = ctx.services.config.secretKey;
    let referrerHost: string | null = null;
    try {
      referrerHost = input.referrer ? new URL(input.referrer).hostname.slice(0, 255) : null;
    } catch {
      referrerHost = null;
    }
    const device = deviceOf(ctx.request.userAgent);
    if (device !== 'bot') {
      // Only keyed hashes: the IP and the first-party visitor id cannot be recovered.
      await ctx.tx.insert(partnerLinkClicks).values({
        id: newId(),
        linkId: row.l.id,
        partnerId: row.l.partnerId,
        occurredAt: ctx.services.now(),
        ipHash: ctx.request.ip ? hmacSha256(key, `click-ip:${ctx.request.ip}`) : null,
        visitorHash: input.visitorId ? hmacSha256(key, `click-visitor:${input.visitorId}`) : null,
        referrerHost,
        device,
      });
      await ctx.tx.update(partnerLinks).set({ clicksCount: sql`${partnerLinks.clicksCount} + 1` }).where(eq(partnerLinks.id, row.l.id));
    }
    return publicOut(row);
  },
});

export const partnerActions = [
  partnersOverview,
  listPartners,
  getPartner,
  createPartner,
  updatePartner,
  setPartnerStatus,
  reinvitePartner,
  deletePartner,
  restorePartner,
  createPartnerLink,
  updatePartnerLink,
  listRules,
  createRule,
  updateRule,
  archiveRule,
  getProgram,
  updateProgram,
  adjustCommission,
  partnerLedger,
  listPayouts,
  getPayout,
  createPayoutForPartner,
  approvePayout,
  rejectPayout,
  portalGet,
  portalLedger,
  portalUpdateTax,
  portalRequestPayout,
  portalConnectStripe,
  portalCreateLink,
  resolveReferral,
  recordReferralClick,
];


