import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, paymentAccounts, paymentPayouts, salesAgents, salesPayoutItems, users, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { L } from '../i18n/index';
import { formatMoney } from '../money/index';
import { checkTaxId, formatTaxId, loadCountrySettings, zCountryCode } from '../countries/index';
import { taxIdBlindIndex } from '../countries/fields';
import { emailAad } from '../auth/users';
import { gatewayOf } from '../payments/service';
import { notifyNetwork } from '../network/notify';
import { normalizePixKey, payoutDestinationAad, pixKeyHintOf } from '../partners/route';
import { agentPayoutCountry, agentPayoutLink, agentPayoutMethod, agentPayoutRoute, agentPixAad, agentTaxAad } from '../growth/agent-payouts';
import { commissionBalances } from './growth-sales';
import { S, iso, isoOrNull, requireActor, zId, zIso, zReason } from './shared';

/**
 * Build 4 — sales-agent payouts (screen 17): the agent registers where they are paid (tax data and
 * a Pix key, or a Stripe connected account abroad), the Founder's team can manage those details,
 * and the agent's available commissions become a payout that follows the same approval and
 * sending path as partners' payouts (`platform.payout.approve`).
 */
type AgentRow = typeof salesAgents.$inferSelect;
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'sales'] };
const PIX_TYPES = ['cpf', 'cnpj', 'email', 'phone', 'random'] as const;

const zAgentPayout = z.object({
  id: zId(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.enum(['pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled']),
  method: z.string(),
  destinationHint: z.string().nullable(),
  failureReason: z.string().nullable(),
  commissions: z.number().int(),
  requestedAt: zIso(),
  approvedAt: zIso().nullable(),
  paidAt: zIso().nullable(),
});

const zPayoutDetails = z.object({
  agentId: zId(),
  userId: zId(),
  name: z.string(),
  countryCode: z.string(),
  legalName: z.string().nullable(),
  taxIdType: z.string().nullable(),
  taxId: z.string().nullable(),
  pixKeyType: z.enum(PIX_TYPES).nullable(),
  pixKeyHint: z.string().nullable(),
  method: z.enum(['pix', 'stripe', 'none']),
  payoutAccount: z.object({ status: z.string(), payoutsEnabled: z.boolean() }).nullable(),
  updatedAt: zIso().nullable(),
  balances: z.array(z.object({ currency: z.string(), accruedCents: z.number().int(), availableCents: z.number().int() })),
  payouts: z.array(zAgentPayout),
});

async function agentById(tx: Tx, agentId: string, lock = false): Promise<AgentRow> {
  const q = tx.select().from(salesAgents).where(and(eq(salesAgents.id, agentId), isNull(salesAgents.deletedAt)));
  const [a] = lock ? await q.for('update') : await q;
  if (!a) throw new AppError('not_found', { details: { resource: 'sales_agent' } });
  return a;
}

async function myAgent(ctx: ActionContext, lock = false): Promise<AgentRow> {
  const q = ctx.tx.select().from(salesAgents).where(and(eq(salesAgents.userId, requireActor(ctx).userId), isNull(salesAgents.deletedAt)));
  const [a] = lock ? await q.for('update') : await q;
  if (!a) throw new AppError('not_found', { details: { resource: 'sales_agent' } });
  return a;
}

async function agentPayouts(tx: Tx, agent: AgentRow) {
  const rows = await tx
    .select()
    .from(paymentPayouts)
    .where(and(eq(paymentPayouts.beneficiaryType, 'sales_agent'), eq(paymentPayouts.beneficiaryUserId, agent.userId), isNull(paymentPayouts.deletedAt)))
    .orderBy(desc(paymentPayouts.createdAt), desc(paymentPayouts.id))
    .limit(50);
  const counts = new Map<string, number>(rows.map((r) => [r.id, 0]));
  if (rows.length) {
    const items = await tx
      .select({ payoutId: salesPayoutItems.payoutId, n: sql<number>`count(*)::int` })
      .from(salesPayoutItems)
      .where(inArray(salesPayoutItems.payoutId, rows.map((r) => r.id)))
      .groupBy(salesPayoutItems.payoutId);
    for (const i of items) counts.set(i.payoutId, Number(i.n));
  }
  return rows.map((p) => ({
    id: p.id,
    amountCents: p.amountCents,
    currency: p.currency,
    status: p.status,
    method: p.method,
    destinationHint: p.destinationHint,
    failureReason: p.failureReason,
    commissions: counts.get(p.id)!,
    requestedAt: iso(p.createdAt),
    approvedAt: isoOrNull(p.approvedAt),
    paidAt: isoOrNull(p.paidAt),
  }));
}

async function detailsOut(ctx: ActionContext, a: AgentRow): Promise<z.input<typeof zPayoutDetails>> {
  const [u] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, a.userId));
  const [account] = a.payoutAccountId ? await ctx.tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, a.payoutAccountId)) : [];
  const taxId = a.taxIdCiphertext && a.taxIdType ? formatTaxId(a.taxIdType, await ctx.services.crypto.decrypt(a.taxIdCiphertext, agentTaxAad(a.id))) : null;
  const balances = await commissionBalances(ctx.tx, [a.id]);
  return {
    agentId: a.id,
    userId: a.userId,
    name: u!.name,
    countryCode: agentPayoutCountry(a),
    legalName: a.legalName,
    taxIdType: a.taxIdType,
    taxId,
    pixKeyType: a.pixKeyType,
    pixKeyHint: a.pixKeyHint,
    method: agentPayoutMethod(a),
    payoutAccount: account ? { status: account.status, payoutsEnabled: account.payoutsEnabled } : null,
    updatedAt: isoOrNull(a.payoutUpdatedAt),
    balances: balances.map((b) => ({ currency: b.currency, accruedCents: b.accrued, availableCents: b.available })),
    payouts: await agentPayouts(ctx.tx, a),
  };
}

const zDetailsInput = {
  countryCode: zCountryCode(),
  legalName: z.string().trim().min(2).max(200),
  taxId: z.object({ type: z.string().max(40), value: z.string().max(40) }),
  /** Omitted: the key stays as it is; null: removed. */
  pixKey: z.object({ type: z.enum(PIX_TYPES), key: z.string().trim().min(3).max(140) }).nullable().optional(),
};
type DetailsInput = { countryCode: string; legalName: string; taxId: { type: string; value: string }; pixKey?: { type: (typeof PIX_TYPES)[number]; key: string } | null };

/** Validates and writes the details (encrypted), audits them and tells the agent their payout details changed. */
async function saveDetails(ctx: ActionContext, a: AgentRow, input: DetailsInput, action: string, reason?: string) {
  const tax = checkTaxId(input.countryCode, input.taxId);
  if (!tax.ok) throw new AppError('validation_failed', { details: { fields: { [`taxId.${tax.field}`]: tax.message } } });
  const actor = requireActor(ctx);
  const countryChanged = agentPayoutCountry(a) !== input.countryCode;
  const patch: Partial<typeof salesAgents.$inferInsert> = {
    payoutCountryCode: input.countryCode,
    legalName: input.legalName,
    taxIdType: tax.type.id,
    taxIdCiphertext: ctx.services.crypto.encrypt(tax.value, agentTaxAad(a.id)),
    taxIdBidx: taxIdBlindIndex(ctx.services.crypto, tax.type.id, tax.value),
    payoutUpdatedAt: ctx.services.now(),
    payoutUpdatedBy: actor.userId,
  };
  // A Stripe account belongs to one country: a new country needs a new account.
  if (countryChanged) patch.payoutAccountId = null;
  if (input.pixKey !== undefined) {
    if (input.pixKey === null) Object.assign(patch, { pixKeyType: null, pixKeyCiphertext: null, pixKeyHint: null });
    else {
      const key = normalizePixKey(input.pixKey.type, input.pixKey.key);
      if (!key) throw new AppError('validation_failed', { details: { fields: { 'pixKey.key': 'validation.pix_key' } } });
      Object.assign(patch, { pixKeyType: input.pixKey.type, pixKeyCiphertext: ctx.services.crypto.encrypt(key, agentPixAad(a.id)), pixKeyHint: pixKeyHintOf(input.pixKey.type, key) });
    }
  }
  await ctx.tx.update(salesAgents).set(patch).where(eq(salesAgents.id, a.id));
  const next = { ...a, ...patch };
  // Identifiers never go to the audit log: only their kind and the visible hint.
  await ctx.audit({
    action,
    targetType: 'sales_agent',
    targetId: a.id,
    ...(reason ? { reason } : {}),
    before: { countryCode: agentPayoutCountry(a), legalName: a.legalName, taxIdType: a.taxIdType, pixKeyType: a.pixKeyType, pixKeyHint: a.pixKeyHint, method: agentPayoutMethod(a) },
    after: { countryCode: input.countryCode, legalName: input.legalName, taxIdType: tax.type.id, pixKeyType: next.pixKeyType, pixKeyHint: next.pixKeyHint, method: agentPayoutMethod(next) },
  });
  // Where money goes changed: the agent always hears about it (security notice).
  await notifyNetwork(ctx.tx, ctx.services, {
    userIds: [a.userId],
    category: 'sales',
    kind: 'agent_payout.details_changed',
    title: L('Dados de repasse alterados', 'Payout details changed', 'Datos de pago modificados'),
    body: L('Seus dados de repasse foram atualizados. Se não foi você, avise a equipe agora.', 'Your payout details were updated. If this was not you, tell the team now.', 'Sus datos de pago fueron actualizados. Si no fue usted, avise al equipo ahora.'),
    link: '/founder/agentes/meus-ganhos',
    dedupeKey: `agent-payout-details:${a.id}:${ctx.services.now().toISOString()}`,
    afterCommit: (fn) => ctx.afterCommit(fn),
  });
  return next;
}

// ── The agent's own earnings and payout details ───────────────────────────────────
export const myPayoutDetails = defineAction({
  ...platform,
  id: 'sales.agent.payout_details_me',
  method: 'GET',
  path: '/founder/agents/me/payouts',
  summary: S('Meus ganhos, repasses e dados de repasse', 'My earnings, payouts and payout details', 'Mis ganancias, pagos y datos de pago'),
  permission: 'sales.payout.manage_own',
  // Reading one's own details does not need a fresh re-authentication; changing them does.
  stepUp: false,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zPayoutDetails,
  handler: async (ctx) => detailsOut(ctx, await myAgent(ctx)),
});

export const setMyPayoutDetails = defineAction({
  ...platform,
  id: 'sales.agent.payout_details_set_own',
  method: 'PUT',
  path: '/founder/agents/me/payout-details',
  summary: S('Cadastrar meus dados fiscais e minha chave Pix para repasses', 'Register my tax data and Pix key for payouts', 'Registrar mis datos fiscales y mi clave Pix para pagos'),
  permission: 'sales.payout.manage_own',
  audit: 'mutation',
  ai: 'never',
  stepUp: true,
  input: z.object(zDetailsInput),
  output: zPayoutDetails,
  handler: async (ctx, input) => detailsOut(ctx, await saveDetails(ctx, await myAgent(ctx, true), input, 'sales.agent.payout_details_set_own')),
});

export const connectMyPayoutAccount = defineAction({
  ...platform,
  id: 'sales.agent.payout_account_connect_own',
  method: 'POST',
  path: '/founder/agents/me/payout-account',
  summary: S('Conectar minha conta Stripe para receber repasses no exterior', 'Connect my Stripe account to receive payouts abroad', 'Conectar mi cuenta Stripe para recibir pagos en el exterior'),
  permission: 'sales.payout.manage_own',
  audit: 'mutation',
  ai: 'never',
  stepUp: true,
  // Payment accounts of people have no organization: the handler only acts on the caller's own agent record.
  dbScope: 'system',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ url: z.string() }),
  handler: async (ctx) => {
    const a = await myAgent(ctx, true);
    const countryCode = agentPayoutCountry(a);
    const country = await loadCountrySettings(ctx.tx, countryCode);
    if (!country.payoutProviders.includes('stripe')) throw new AppError('provider_unavailable', { details: { provider: 'stripe', country: countryCode } });
    const gateway = gatewayOf(ctx.services, 'stripe');
    const urls = { returnUrl: `${ctx.services.config.appUrl}/founder/agentes/meus-ganhos?conta=1`, refreshUrl: `${ctx.services.config.appUrl}/founder/agentes/meus-ganhos?conta=1&renovar=1` };
    // An account already started: back to Stripe's onboarding for it.
    const [started] = a.payoutAccountId ? await ctx.tx.select().from(paymentAccounts).where(and(eq(paymentAccounts.id, a.payoutAccountId), sql`${paymentAccounts.providerAccountRef} is not null`)) : [];
    if (started) return gateway.onboardingLink!({ kind: 'connected', accountRef: started.providerAccountRef! }, urls);
    const [u] = await ctx.tx.select({ name: users.displayName, emailCt: users.emailCiphertext }).from(users).where(eq(users.id, a.userId));
    const email = await ctx.services.crypto.decrypt(u!.emailCt, emailAad(a.userId));
    const id = newId();
    const r = await gateway.createConnectedAccount!({
      countryCode,
      business: { name: a.legalName ?? u!.name, legalName: a.legalName, email, countryCode },
      urls,
      idempotencyKey: `agent-account:${id}`,
      reference: id,
    });
    await ctx.tx.insert(paymentAccounts).values({ id, ownerType: 'sales_agent', ownerUserId: a.userId, provider: 'stripe', countryCode, currency: country.currency, providerAccountRef: r.accountRef, status: r.status });
    await ctx.tx.update(salesAgents).set({ payoutAccountId: id, payoutCountryCode: countryCode, payoutUpdatedAt: ctx.services.now(), payoutUpdatedBy: requireActor(ctx).userId }).where(eq(salesAgents.id, a.id));
    await ctx.audit({ action: 'sales.agent.payout_account_connect_own', targetType: 'payment_account', targetId: id, after: { agentId: a.id, provider: 'stripe', countryCode } });
    return { url: r.onboardingUrl ?? urls.returnUrl };
  },
});

// ── The Founder's side ────────────────────────────────────────────────────────────
export const getAgentPayoutDetails = defineAction({
  ...platform,
  id: 'sales.agent.payout_details_get',
  method: 'GET',
  path: '/founder/agents/{agentId}/payout-details',
  summary: S('Dados de repasse, saldos e repasses de um agente', 'An agent’s payout details, balances and payouts', 'Datos de pago, saldos y pagos de un agente'),
  permission: 'platform.agent_payout.manage',
  stepUp: false,
  audit: 'read',
  ai: 'read',
  input: z.object({ agentId: zId() }),
  output: zPayoutDetails,
  handler: async (ctx, input) => detailsOut(ctx, await agentById(ctx.tx, input.agentId)),
});

export const setAgentPayoutDetails = defineAction({
  ...platform,
  id: 'sales.agent.payout_details_set',
  method: 'PUT',
  path: '/founder/agents/{agentId}/payout-details',
  summary: S('Cadastrar os dados fiscais e a chave Pix de um agente', 'Register an agent’s tax data and Pix key', 'Registrar los datos fiscales y la clave Pix de un agente'),
  permission: 'platform.agent_payout.manage',
  audit: 'mutation',
  ai: 'never',
  stepUp: true,
  input: z.object({ agentId: zId(), ...zDetailsInput, reason: zReason() }),
  output: zPayoutDetails,
  handler: async (ctx, input) => {
    const a = await agentById(ctx.tx, input.agentId, true);
    return detailsOut(ctx, await saveDetails(ctx, a, input, 'sales.agent.payout_details_set', input.reason));
  },
});

/** Pays an agent's available commissions through the payments layer (approval follows). */
export const createAgentPayout = defineAction({
  ...platform,
  id: 'sales.agent.payout_create',
  method: 'POST',
  path: '/founder/agents/{agentId}/payouts',
  summary: S('Gerar o repasse das comissões disponíveis de um agente (para aprovação)', 'Create a payout of an agent’s available commissions (for approval)', 'Generar el pago de las comisiones disponibles de un agente (para aprobación)'),
  permission: 'platform.agent.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ agentId: zId(), currency: z.string().length(3), reason: zReason() }),
  output: z.object({ payoutId: zId(), amountCents: z.number().int(), currency: z.string(), commissions: z.number().int() }),
  handler: async (ctx, input) => {
    const currency = input.currency.toUpperCase();
    // Serializes payouts of the same agent: the same commission is never reserved twice.
    const a = await agentById(ctx.tx, input.agentId, true);
    const open = await ctx.tx.execute<{ id: string; amount_cents: number }>(sql`
      select c.id, c.amount_cents from sales_commissions c
      where c.agent_id = ${a.id} and c.currency = ${currency}
        and not exists (select 1 from sales_payout_items i join payment_payouts p on p.id = i.payout_id
                        where i.commission_id = c.id and p.status not in ('failed', 'canceled'))`);
    const amount = open.rows.reduce((n, r) => n + Number(r.amount_cents), 0);
    if (amount <= 0) throw new AppError('invalid_state', { details: { reason: 'nothing_available' } });
    // Where the money goes is fixed now (encrypted on the payout), like partners' payouts.
    const route = await agentPayoutRoute(ctx.tx, ctx.services, a);
    const payoutId = newId();
    await ctx.tx.insert(paymentPayouts).values({
      id: payoutId,
      direction: 'outgoing',
      beneficiaryType: 'sales_agent',
      beneficiaryUserId: a.userId,
      accountId: route.accountId,
      provider: route.provider,
      amountCents: amount,
      currency,
      method: route.destination.kind === 'pix' ? 'pix' : 'connected_account',
      destinationCiphertext: ctx.services.crypto.encrypt(JSON.stringify(route.destination), payoutDestinationAad(payoutId)),
      destinationHint: route.hint.slice(0, 40),
      status: 'pending_approval',
      description: `Comissões de vendas · ${input.reason}`.slice(0, 300),
      requestedBy: requireActor(ctx).userId,
      idempotencyKey: `agent-payout:${payoutId}`,
    });
    for (const r of open.rows) await ctx.tx.insert(salesPayoutItems).values({ id: newId(), payoutId, commissionId: r.id });
    await ctx.audit({ action: 'sales.agent.payout_create', targetType: 'payment_payout', targetId: payoutId, reason: input.reason, after: { agentId: a.id, amountCents: amount, currency, commissions: open.rows.length, provider: route.provider, destinationHint: route.hint } });
    const [u] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, a.userId));
    const who = u!.name;
    const m = { pt: formatMoney(amount, currency, 'pt-BR'), en: formatMoney(amount, currency, 'en'), es: formatMoney(amount, currency, 'es') };
    // The Founder always hears about money waiting for approval.
    const founder = await ctx.services.permissions.founderId();
    await notifyNetwork(ctx.tx, ctx.services, {
        userIds: founder ? [founder] : [],
        category: 'partners',
        kind: 'payout.requested',
        title: L('Repasse aguardando aprovação', 'Payout waiting for approval', 'Pago esperando aprobación'),
        body: L(`${who} · ${m.pt}`, `${who} · ${m.en}`, `${who} · ${m.es}`),
        link: `/founder/afiliados/repasses/${payoutId}`,
        dedupeKey: `payout-requested:${payoutId}`,
        afterCommit: (fn) => ctx.afterCommit(fn),
      });
    await notifyNetwork(ctx.tx, ctx.services, {
      userIds: [a.userId],
      category: 'sales',
      kind: 'agent_payout.requested',
      title: L('Repasse em aprovação', 'Payout in approval', 'Pago en aprobación'),
      body: L(`${m.pt} das suas comissões aguardam aprovação.`, `${m.en} of your commissions are waiting for approval.`, `${m.es} de sus comisiones esperan aprobación.`),
      link: agentPayoutLink(payoutId),
      dedupeKey: `agent-payout-requested:${payoutId}`,
      afterCommit: (fn) => ctx.afterCommit(fn),
    });
    return { payoutId, amountCents: amount, currency, commissions: open.rows.length };
  },
});

export const agentPayoutActions = [myPayoutDetails, setMyPayoutDetails, connectMyPayoutAccount, getAgentPayoutDetails, setAgentPayoutDetails, createAgentPayout];
