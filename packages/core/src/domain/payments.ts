import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, encodeCursor, newId, organizations, paymentAccounts, paymentCharges, paymentDisputes, paymentEvents, paymentPayouts, paymentReconciliationRuns, paymentRefunds, users, withContext, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { normalizeEmail } from '../validators/index';
import { addressOf, checkTaxId, decodeTaxId, loadCountrySettings, normalizePhoneFor } from '../countries/index';
import { PROVIDERS, isProviderId, methodsListed, providerDefinition, type ProviderId } from '../payments/catalog';
import {
  accountContext,
  chargeMethods,
  encryptCredentials,
  gatewayOf,
  linkToken,
  paymentsRouter,
  processPaymentEvent,
  receivingAccount,
  reconcileCharges,
  refreshCharge,
  runChargeListeners,
  snapshotAccountPatch,
} from '../payments/service';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';

const TAGS = ['payments'];
const org = { auth: 'session' as const, tenant: 'organization' as const, tags: TAGS };
const zMethod = z.enum(['card', 'pix', 'boleto', 'debit', 'bank_transfer']);
const orgScope = (ctx: { tenant: { orgId: string | null; clinicId: string | null } }) =>
  ctx.tenant.clinicId ? { kind: 'clinic' as const, orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId } : { kind: 'organization' as const, orgId: ctx.tenant.orgId as string };

async function orgRow(tx: Tx, id: string) {
  const [o] = await tx.select().from(organizations).where(and(eq(organizations.id, id), isNull(organizations.deletedAt)));
  if (!o) throw new AppError('not_found', { details: { resource: 'organization' } });
  return o;
}

// ── Receiving accounts ────────────────────────────────────────────────────────────
const zAccount = z.object({
  id: zId(),
  provider: z.string(),
  providerName: z.string(),
  countryCode: z.string(),
  currency: z.string(),
  status: z.enum(['pending', 'onboarding', 'active', 'restricted', 'rejected', 'disconnected']),
  chargesEnabled: z.boolean(),
  payoutsEnabled: z.boolean(),
  requirements: z.array(z.string()),
  isDefault: z.boolean(),
  onboarding: z.enum(['hosted_kyc', 'oauth', 'api_kyc']),
  lastSyncedAt: zIso().nullable(),
  createdAt: zIso(),
});

const accountOut = (a: typeof paymentAccounts.$inferSelect): z.input<typeof zAccount> => ({
  id: a.id,
  provider: a.provider,
  providerName: providerDefinition(a.provider).name,
  countryCode: a.countryCode,
  currency: a.currency,
  status: a.status,
  chargesEnabled: a.chargesEnabled,
  payoutsEnabled: a.payoutsEnabled,
  requirements: a.requirements,
  isDefault: a.isDefault,
  onboarding: providerDefinition(a.provider).clinicOnboarding,
  lastSyncedAt: isoOrNull(a.lastSyncedAt),
  createdAt: iso(a.createdAt),
});

async function orgAccount(ctx: ActionContext, accountId: string) {
  const [a] = await ctx.tx
    .select()
    .from(paymentAccounts)
    .where(and(eq(paymentAccounts.id, accountId), eq(paymentAccounts.organizationId, ctx.tenant.orgId as string), isNull(paymentAccounts.deletedAt)))
    .for('update');
  if (!a) throw new AppError('not_found', { details: { resource: 'payment_account' } });
  return a;
}

export const listAccounts = defineAction({
  ...org,
  id: 'payments.account.list',
  method: 'GET',
  path: '/org/payments/accounts',
  summary: S('Contas de recebimento da clínica e provedores disponíveis', 'The clinic’s receiving accounts and available providers', 'Cuentas de cobro de la clínica y proveedores disponibles'),
  permission: 'payments.account.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    countryCode: z.string(),
    currency: z.string(),
    accounts: z.array(zAccount),
    available: z.array(z.object({ provider: z.string(), name: z.string(), onboarding: z.string(), methods: z.array(z.string()), maxInstallments: z.number().int(), configured: z.boolean() })),
  }),
  handler: async (ctx) => {
    const o = await orgRow(ctx.tx, ctx.tenant.orgId as string);
    const settings = await loadCountrySettings(ctx.tx, o.countryCode);
    const rows = await ctx.tx
      .select()
      .from(paymentAccounts)
      .where(and(eq(paymentAccounts.organizationId, o.id), isNull(paymentAccounts.deletedAt)))
      .orderBy(desc(paymentAccounts.isDefault), desc(paymentAccounts.createdAt));
    const router = (() => {
      try {
        return paymentsRouter(ctx.services);
      } catch {
        return null;
      }
    })();
    return {
      countryCode: o.countryCode,
      currency: settings.currency,
      accounts: rows.map(accountOut),
      available: settings.clinicProviders.map((p) => {
        const d = providerDefinition(p);
        return { provider: p, name: d.name, onboarding: d.clinicOnboarding, methods: [...methodsListed(d, o.countryCode)], maxInstallments: d.installments[o.countryCode] ?? 1, configured: Boolean(router?.gateway(p)?.configured()) };
      }),
    };
  },
});

const zPagarmeExtra = z.object({
  bankAccount: z.object({
    holderName: z.string().trim().min(2).max(100),
    holderDocument: z.string().trim().min(11).max(18),
    bank: z.string().regex(/^\d{3}$/),
    branchNumber: z.string().regex(/^\d{1,5}$/),
    branchCheckDigit: z.string().regex(/^\d$/).nullable().optional(),
    accountNumber: z.string().regex(/^\d{1,13}$/),
    accountCheckDigit: z.string().regex(/^[0-9xX]{1,2}$/),
    type: z.enum(['checking', 'savings']),
  }),
  representative: z.object({
    name: z.string().trim().min(2).max(100),
    document: z.string().trim().min(11).max(14),
    email: z.string().max(254),
    birthdate: z.string().regex(/^\d{2}\/\d{2}\/\d{4}$/),
    monthlyIncome: z.number().int().min(0).max(1_000_000_000),
    occupation: z.string().trim().min(2).max(100),
    phone: z.string().max(30),
  }),
  annualRevenue: z.number().int().min(0).max(100_000_000_000),
});

const returnUrls = (ctx: ActionContext, accountId: string) => ({
  returnUrl: `${ctx.services.config.appUrl}/financeiro/recebimentos?conta=${accountId}`,
  refreshUrl: `${ctx.services.config.appUrl}/financeiro/recebimentos?conta=${accountId}&renovar=1`,
});

export const connectAccount = defineAction({
  ...org,
  id: 'payments.account.connect',
  method: 'POST',
  path: '/org/payments/accounts',
  summary: S('Conectar uma conta de recebimento (cadastro e verificação no provedor)', 'Connect a receiving account (sign-up and verification at the provider)', 'Conectar una cuenta de cobro (registro y verificación en el proveedor)'),
  permission: 'payments.account.manage',
  audit: 'mutation',
  ai: 'never',
  input: z.object({ provider: z.enum(['stripe', 'asaas', 'pagarme', 'mercadopago']), email: z.string().max(254).optional(), pagarme: zPagarmeExtra.optional() }),
  output: z.object({ account: zAccount, nextUrl: z.string().nullable() }),
  handler: async (ctx, input) => {
    const o = await orgRow(ctx.tx, ctx.tenant.orgId as string);
    const settings = await loadCountrySettings(ctx.tx, o.countryCode);
    if (!settings.clinicProviders.includes(input.provider)) throw new AppError('provider_unavailable', { details: { provider: input.provider, country: o.countryCode } });
    const gateway = gatewayOf(ctx.services, input.provider);
    const [existing] = await ctx.tx
      .select({ id: paymentAccounts.id })
      .from(paymentAccounts)
      .where(and(eq(paymentAccounts.organizationId, o.id), eq(paymentAccounts.provider, input.provider), isNull(paymentAccounts.deletedAt), sql`${paymentAccounts.status} <> 'disconnected'`));
    if (existing) throw new AppError('conflict', { details: { reason: 'account_exists', accountId: existing.id } });
    const id = newId();
    const others = await ctx.tx.select({ id: paymentAccounts.id }).from(paymentAccounts).where(and(eq(paymentAccounts.organizationId, o.id), isNull(paymentAccounts.deletedAt), sql`${paymentAccounts.status} <> 'disconnected'`));
    const base = { id, ownerType: 'organization' as const, organizationId: o.id, provider: input.provider, countryCode: o.countryCode, currency: settings.currency, isDefault: others.length === 0 };
    let nextUrl: string | null = null;
    if (providerDefinition(input.provider).clinicOnboarding === 'oauth') {
      // OAuth: the clinic authorizes on the provider's site; the account becomes active on the callback.
      const state = randomBytes(24).toString('base64url');
      await ctx.services.challenges.put(`pay-oauth:${state}`, JSON.stringify({ accountId: id, orgId: o.id, userId: requireActor(ctx).userId }), 15 * 60);
      nextUrl = gateway.authorizeUrl!({ countryCode: o.countryCode, state, redirectUri: `${ctx.services.config.appUrl}/financeiro/recebimentos/conectar` });
      await ctx.tx.insert(paymentAccounts).values({ ...base, status: 'pending' });
    } else {
      if (!gateway.createConnectedAccount) throw new AppError('provider_unavailable', { details: { provider: input.provider, capability: 'accounts' } });
      if (input.provider === 'pagarme' && !input.pagarme) throw new AppError('validation_failed', { details: { fields: { pagarme: 'validation.required' } } });
      const taxId = await decodeTaxId(ctx.services.crypto, 'organizations', o);
      const email = input.email ? normalizeEmail(input.email) : null;
      if (input.email && !email) throw new AppError('validation_failed', { details: { fields: { email: 'validation.email' } } });
      const r = await (gateway.createConnectedAccount as (i: unknown) => ReturnType<NonNullable<typeof gateway.createConnectedAccount>>)({
        countryCode: o.countryCode,
        business: { name: o.name, legalName: o.legalName, email, taxId: taxId?.value ?? null, taxIdType: taxId?.type ?? null, countryCode: o.countryCode, address: addressOf(o) },
        urls: returnUrls(ctx, id),
        idempotencyKey: `account:${id}`,
        reference: id,
        ...(input.pagarme ? { extra: input.pagarme } : {}),
      });
      nextUrl = r.onboardingUrl ?? null;
      await ctx.tx.insert(paymentAccounts).values({
        ...base,
        providerAccountRef: r.accountRef,
        walletRef: r.walletRef ?? null,
        credentialsCiphertext: encryptCredentials(ctx.services.crypto, id, r.credentials),
        credentialsExpiresAt: r.credentialsExpiresAt ?? null,
        status: r.status,
      });
    }
    const [row] = await ctx.tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, id));
    const out = accountOut(row!);
    await ctx.audit({ action: 'payments.account.connect', targetType: 'payment_account', targetId: id, after: out });
    return { account: out, nextUrl };
  },
});

export const completeOauth = defineAction({
  ...org,
  id: 'payments.account.oauth_complete',
  method: 'POST',
  path: '/org/payments/accounts/oauth',
  summary: S('Concluir a conexão da conta pelo provedor (OAuth)', 'Complete the account connection through the provider (OAuth)', 'Completar la conexión de la cuenta por el proveedor (OAuth)'),
  permission: 'payments.account.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ code: z.string().min(4).max(500), state: z.string().min(16).max(200) }),
  output: zAccount,
  handler: async (ctx, input) => {
    const raw = await ctx.services.challenges.take(`pay-oauth:${input.state}`);
    const st = raw ? (JSON.parse(raw) as { accountId: string; orgId: string; userId: string }) : null;
    if (!st || st.orgId !== ctx.tenant.orgId || st.userId !== requireActor(ctx).userId) throw new AppError('token_invalid');
    const a = await orgAccount(ctx, st.accountId);
    const gateway = gatewayOf(ctx.services, a.provider);
    if (!gateway.exchangeAuthorizationCode) throw new AppError('provider_unavailable');
    const r = await gateway.exchangeAuthorizationCode({ code: input.code, redirectUri: `${ctx.services.config.appUrl}/financeiro/recebimentos/conectar` });
    // Another clinic's account is invisible inside this tenant (row-level security): the check reads across tenants.
    const [dup] = await withContext(ctx.services.db, { scope: 'system' }, (tx) =>
      tx
        .select({ id: paymentAccounts.id })
        .from(paymentAccounts)
        .where(and(eq(paymentAccounts.provider, a.provider), eq(paymentAccounts.providerAccountRef, r.accountRef), isNull(paymentAccounts.deletedAt), sql`${paymentAccounts.status} <> 'disconnected'`)),
    );
    if (dup && dup.id !== a.id) throw new AppError('conflict', { details: { reason: 'provider_account_in_use' } });
    const [row] = await ctx.tx
      .update(paymentAccounts)
      .set({
        providerAccountRef: r.accountRef,
        credentialsCiphertext: encryptCredentials(ctx.services.crypto, a.id, r.credentials),
        credentialsExpiresAt: r.credentialsExpiresAt ?? null,
        status: 'active',
        chargesEnabled: true,
        payoutsEnabled: true,
        lastSyncedAt: ctx.services.now(),
      })
      .where(eq(paymentAccounts.id, a.id))
      .returning();
    const out = accountOut(row!);
    await ctx.audit({ action: 'payments.account.oauth_complete', targetType: 'payment_account', targetId: a.id, after: out });
    return out;
  },
});

export const accountOnboardingLink = defineAction({
  ...org,
  id: 'payments.account.onboarding_link',
  method: 'POST',
  path: '/org/payments/accounts/{accountId}/onboarding-link',
  summary: S('Link para continuar a verificação da conta no provedor', 'Link to continue the account’s verification at the provider', 'Enlace para continuar la verificación de la cuenta en el proveedor'),
  permission: 'payments.account.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ accountId: zId() }),
  output: z.object({ url: z.string() }),
  handler: async (ctx, input) => {
    const a = await orgAccount(ctx, input.accountId);
    const gateway = gatewayOf(ctx.services, a.provider);
    if (!gateway.onboardingLink || !a.providerAccountRef) throw new AppError('invalid_state', { details: { reason: 'no_onboarding' } });
    return gateway.onboardingLink(await accountContext(ctx.services.crypto, a), returnUrls(ctx, a.id));
  },
});

export const refreshAccount = defineAction({
  ...org,
  id: 'payments.account.refresh',
  method: 'POST',
  path: '/org/payments/accounts/{accountId}/refresh',
  summary: S('Atualizar o estado da conta de recebimento', 'Refresh the receiving account’s status', 'Actualizar el estado de la cuenta de cobro'),
  permission: 'payments.account.read',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ accountId: zId() }),
  output: zAccount,
  handler: async (ctx, input) => {
    const a = await orgAccount(ctx, input.accountId);
    const gateway = gatewayOf(ctx.services, a.provider);
    if (!a.providerAccountRef || !gateway.getConnectedAccount) return accountOut(a);
    const snap = await gateway.getConnectedAccount(await accountContext(ctx.services.crypto, a));
    const [row] = await ctx.tx.update(paymentAccounts).set(snapshotAccountPatch(snap, ctx.services.now())).where(eq(paymentAccounts.id, a.id)).returning();
    return accountOut(row!);
  },
});

export const setDefaultAccount = defineAction({
  ...org,
  id: 'payments.account.set_default',
  method: 'POST',
  path: '/org/payments/accounts/{accountId}/default',
  summary: S('Usar esta conta para novas cobranças', 'Use this account for new charges', 'Usar esta cuenta para nuevos cobros'),
  permission: 'payments.account.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ accountId: zId() }),
  output: zAccount,
  handler: async (ctx, input) => {
    const a = await orgAccount(ctx, input.accountId);
    if (a.status === 'disconnected') throw new AppError('invalid_state', { details: { reason: 'disconnected' } });
    await ctx.tx.update(paymentAccounts).set({ isDefault: false }).where(and(eq(paymentAccounts.organizationId, a.organizationId as string), eq(paymentAccounts.isDefault, true)));
    const [row] = await ctx.tx.update(paymentAccounts).set({ isDefault: true }).where(eq(paymentAccounts.id, a.id)).returning();
    return accountOut(row!);
  },
});

export const disconnectAccount = defineAction({
  ...org,
  id: 'payments.account.disconnect',
  method: 'POST',
  path: '/org/payments/accounts/{accountId}/disconnect',
  summary: S('Desconectar a conta de recebimento (o histórico fica)', 'Disconnect the receiving account (history is kept)', 'Desconectar la cuenta de cobro (el historial se conserva)'),
  permission: 'payments.account.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ accountId: zId(), reason: zReason() }),
  output: zAccount,
  handler: async (ctx, input) => {
    const a = await orgAccount(ctx, input.accountId);
    const open = await ctx.tx
      .select({ id: paymentCharges.id })
      .from(paymentCharges)
      .where(and(eq(paymentCharges.accountId, a.id), inArray(paymentCharges.status, ['pending', 'processing', 'requires_action'])))
      .limit(1);
    if (open.length) throw new AppError('conflict', { details: { reason: 'open_charges' } });
    // Credentials are security secrets: destroyed on disconnection (law 3 exception); the row stays.
    const [row] = await ctx.tx
      .update(paymentAccounts)
      .set({ status: 'disconnected', disconnectedAt: ctx.services.now(), isDefault: false, chargesEnabled: false, payoutsEnabled: false, credentialsCiphertext: null, credentialsExpiresAt: null })
      .where(eq(paymentAccounts.id, a.id))
      .returning();
    const out = accountOut(row!);
    await ctx.audit({ action: 'payments.account.disconnect', targetType: 'payment_account', targetId: a.id, reason: input.reason, before: accountOut(a), after: out });
    return out;
  },
});

// ── Charges and payment links ─────────────────────────────────────────────────────
const zRefund = z.object({ id: zId(), amountCents: z.number().int(), status: z.string(), reason: z.string(), createdAt: zIso() });
const zDispute = z.object({ id: zId(), status: z.string(), amountCents: z.number().int().nullable(), reason: z.string().nullable(), evidenceDueBy: zIso().nullable(), respondedAt: zIso().nullable(), openedAt: zIso() });

export const zCharge = z.object({
  id: zId(),
  organizationId: zId(),
  clinicId: zId().nullable(),
  purpose: z.enum(['patient', 'subscription']),
  provider: z.string(),
  status: z.enum(['pending', 'processing', 'requires_action', 'paid', 'failed', 'canceled', 'expired', 'refunded', 'partially_refunded', 'disputed']),
  amountCents: z.number().int(),
  currency: z.string(),
  refundedCents: z.number().int(),
  applicationFeeCents: z.number().int(),
  methods: z.array(z.string()),
  method: z.string().nullable(),
  maxInstallments: z.number().int(),
  installments: z.number().int().nullable(),
  description: z.string(),
  payerName: z.string().nullable(),
  payerPartyType: z.string().nullable(),
  payerPartyId: zId().nullable(),
  sourceType: z.string().nullable(),
  sourceId: zId().nullable(),
  /** The public payment page (share it with the payer): /pagar/{token}. */
  paymentUrl: z.string(),
  checkoutUrl: z.string().nullable(),
  pix: z.object({ copyPaste: z.string(), expiresAt: zIso().nullable() }).nullable(),
  boleto: z.object({ url: z.string(), barcode: z.string().nullable() }).nullable(),
  expiresAt: zIso(),
  paidAt: zIso().nullable(),
  canceledAt: zIso().nullable(),
  createdAt: zIso(),
  refunds: z.array(zRefund),
  disputes: z.array(zDispute),
});

export function chargeOut(ctx: Pick<ActionContext, 'services'>, c: typeof paymentCharges.$inferSelect, refunds: (typeof paymentRefunds.$inferSelect)[] = [], disputes: (typeof paymentDisputes.$inferSelect)[] = []): z.input<typeof zCharge> {
  return {
    id: c.id,
    organizationId: c.organizationId,
    clinicId: c.clinicId,
    purpose: c.purpose,
    provider: c.provider,
    status: c.status,
    amountCents: c.amountCents,
    currency: c.currency,
    refundedCents: c.refundedCents,
    applicationFeeCents: c.applicationFeeCents,
    methods: c.methods,
    method: c.method,
    maxInstallments: c.maxInstallments,
    installments: c.installments,
    description: c.description,
    payerName: c.payerName,
    payerPartyType: c.payerPartyType,
    payerPartyId: c.payerPartyId,
    sourceType: c.sourceType,
    sourceId: c.sourceId,
    paymentUrl: `${ctx.services.config.appUrl}/pagar/${c.linkToken}`,
    checkoutUrl: c.checkoutUrl,
    pix: c.pixCopyPaste ? { copyPaste: c.pixCopyPaste, expiresAt: isoOrNull(c.pixExpiresAt) } : null,
    boleto: c.boletoUrl ? { url: c.boletoUrl, barcode: c.boletoBarcode } : null,
    expiresAt: iso(c.expiresAt),
    paidAt: isoOrNull(c.paidAt),
    canceledAt: isoOrNull(c.canceledAt),
    createdAt: iso(c.createdAt),
    refunds: refunds.map((r) => ({ id: r.id, amountCents: r.amountCents, status: r.status, reason: r.reason, createdAt: iso(r.createdAt) })),
    disputes: disputes.map((d) => ({ id: d.id, status: d.status, amountCents: d.amountCents, reason: d.reason, evidenceDueBy: isoOrNull(d.evidenceDueBy), respondedAt: isoOrNull(d.respondedAt), openedAt: iso(d.openedAt) })),
  };
}

async function chargeDetail(ctx: Pick<ActionContext, 'tx' | 'services' | 'tenant'>, id: string) {
  const [c] = await ctx.tx.select().from(paymentCharges).where(and(eq(paymentCharges.id, id), eq(paymentCharges.organizationId, ctx.tenant.orgId as string), isNull(paymentCharges.deletedAt)));
  if (!c) throw new AppError('not_found', { details: { resource: 'charge' } });
  if (ctx.tenant.clinicId && c.clinicId && c.clinicId !== ctx.tenant.clinicId) throw new AppError('not_found', { details: { resource: 'charge' } });
  const refunds = await ctx.tx.select().from(paymentRefunds).where(eq(paymentRefunds.chargeId, c.id)).orderBy(desc(paymentRefunds.createdAt));
  const disputes = await ctx.tx.select().from(paymentDisputes).where(eq(paymentDisputes.chargeId, c.id)).orderBy(desc(paymentDisputes.openedAt));
  return { row: c, out: chargeOut(ctx, c, refunds, disputes) };
}

const zPayer = z.object({
  partyType: z.enum(['patient', 'payer', 'organization', 'partner']).default('payer'),
  partyId: zId().optional(),
  name: z.string().trim().min(2).max(200),
  email: z.string().max(254).optional(),
  taxId: z.object({ type: z.string().max(40), value: z.string().max(40) }).optional(),
  phone: z.string().max(40).optional(),
});

const zChargeInput = z.object({
  amountCents: z.number().int().min(1).max(100_000_000_000),
  description: z.string().trim().min(2).max(500),
  payer: zPayer,
  methods: z.array(zMethod).min(1).max(5).optional(),
  maxInstallments: z.number().int().min(1).max(36).optional(),
  /** Days until the link expires (default 7). */
  expiresInDays: z.number().int().min(1).max(60).default(7),
  sourceType: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40).optional(),
  sourceId: zId().optional(),
  accountId: zId().optional(),
  /** Idempotency of the logical charge (Build 2 uses the Beauty Plan step id); defaults to a new key. */
  idempotencyKey: z.string().min(1).max(200).optional(),
});
export type PatientChargeInput = z.input<typeof zChargeInput>;

/**
 * Opens a patient charge on the organization's receiving account (the body of
 * `payments.charge.create`, also used by modules whose patients pay without a staff session, e.g.
 * a Beauty Plan the patient accepted). `ctx.tenant.orgId` must be set; the caller checks its own
 * permission and writes its own audit. Idempotent by `idempotencyKey`.
 */
export async function openPatientCharge(ctx: Pick<ActionContext, 'tx' | 'services' | 'tenant'>, raw: PatientChargeInput): Promise<{ out: z.input<typeof zCharge>; created: boolean; row: typeof paymentCharges.$inferSelect }> {
  const input = zChargeInput.parse(raw);
  const orgId = ctx.tenant.orgId as string;
  const key = input.idempotencyKey ?? newId();
  const [already] = await ctx.tx.select().from(paymentCharges).where(and(eq(paymentCharges.organizationId, orgId), eq(paymentCharges.idempotencyKey, key)));
  if (already) return { ...(await chargeDetail(ctx, already.id)), created: false };
  const o = await orgRow(ctx.tx, orgId);
  const settings = await loadCountrySettings(ctx.tx, o.countryCode);
  const account = await receivingAccount(ctx.tx, orgId, settings.clinicProviders, input.accountId);
  const gateway = gatewayOf(ctx.services, account.provider);
  const { methods, maxInstallments } = chargeMethods(account.provider, o.countryCode, settings.paymentMethods, input.methods, settings.maxInstallments, input.maxInstallments);
  const email = input.payer.email ? normalizeEmail(input.payer.email) : null;
  if (input.payer.email && !email) throw new AppError('validation_failed', { details: { fields: { 'payer.email': 'validation.email' } } });
  let taxId: string | null = null;
  if (input.payer.taxId) {
    const r = checkTaxId(o.countryCode, input.payer.taxId);
    if (!r.ok) throw new AppError('validation_failed', { details: { fields: { [`payer.taxId.${r.field}`]: r.message } } });
    taxId = r.value;
  }
  const phone = input.payer.phone ? normalizePhoneFor(input.payer.phone, o.countryCode) : null;
  if (input.payer.phone && !phone) throw new AppError('validation_failed', { details: { fields: { 'payer.phone': 'validation.phone' } } });
  const id = newId();
  const now = ctx.services.now();
  const expiresAt = new Date(now.getTime() + input.expiresInDays * 86_400_000);
  const token = linkToken();
  const router = paymentsRouter(ctx.services);
  const result = await gateway.createCharge({
    account: await accountContext(ctx.services.crypto, account),
    countryCode: o.countryCode,
    amountCents: input.amountCents,
    currency: settings.currency,
    description: input.description,
    methods,
    maxInstallments,
    payer: { name: input.payer.name, email, taxId, phone, countryCode: o.countryCode },
    reference: id,
    idempotencyKey: `charge:${id}`,
    expiresAt,
    urls: { successUrl: `${ctx.services.config.appUrl}/pagar/${token}?status=concluido`, cancelUrl: `${ctx.services.config.appUrl}/pagar/${token}`, notificationUrl: router.notificationUrl(account.provider) },
  });
  await ctx.tx.insert(paymentCharges).values({
    id,
    organizationId: orgId,
    clinicId: ctx.tenant.clinicId,
    purpose: 'patient',
    accountId: account.id,
    provider: account.provider,
    providerChargeRef: result.providerChargeRef,
    providerCheckoutRef: result.providerCheckoutRef ?? null,
    amountCents: input.amountCents,
    currency: settings.currency,
    methods,
    maxInstallments,
    status: result.status,
    description: input.description,
    payerName: input.payer.name,
    payerEmailCiphertext: email ? ctx.services.crypto.encrypt(email, aadFor('payment_charges', 'payer_email', id)) : null,
    payerTaxIdCiphertext: taxId ? ctx.services.crypto.encrypt(taxId, aadFor('payment_charges', 'payer_tax_id', id)) : null,
    payerPartyType: input.payer.partyType,
    payerPartyId: input.payer.partyId ?? null,
    sourceType: input.sourceType ?? null,
    sourceId: input.sourceId ?? null,
    checkoutUrl: result.checkoutUrl ?? null,
    pixCopyPaste: result.pix?.copyPaste ?? null,
    pixExpiresAt: result.pix?.expiresAt ?? null,
    boletoUrl: result.boleto?.url ?? null,
    boletoBarcode: result.boleto?.barcode ?? null,
    linkToken: token,
    expiresAt,
    lastSyncedAt: now,
    idempotencyKey: key,
  });
  return { ...(await chargeDetail(ctx, id)), created: true };
}

/**
 * Cancels a charge not yet paid at its provider and here (the listeners of its source learn it).
 * Used by `payments.charge.cancel` and by modules that withdraw what they asked the patient to pay.
 */
export async function cancelOpenCharge(ctx: Pick<ActionContext, 'tx' | 'services'>, row: typeof paymentCharges.$inferSelect): Promise<typeof paymentCharges.$inferSelect> {
  if (!['pending', 'requires_action', 'failed'].includes(row.status)) throw new AppError('invalid_state', { details: { status: row.status } });
  const [account] = row.accountId ? await ctx.tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, row.accountId)) : [];
  if (row.providerChargeRef) await gatewayOf(ctx.services, row.provider).cancelCharge(await accountContext(ctx.services.crypto, account ?? null), row.providerChargeRef);
  const [after] = await ctx.tx.update(paymentCharges).set({ status: 'canceled', canceledAt: ctx.services.now() }).where(eq(paymentCharges.id, row.id)).returning();
  await runChargeListeners(ctx.tx, ctx.services, after!, row.status);
  return after!;
}

/**
 * Creates a charge for a patient (or any payer) on the clinic's receiving account: the patient pays
 * the clinic directly through the provider's hosted page (card data never reaches us), Pix or boleto.
 * Build 2 calls this for Beauty Plans with `sourceType: 'beauty_plan'`.
 */
export const createCharge = defineAction({
  ...org,
  id: 'payments.charge.create',
  method: 'POST',
  path: '/org/payments/charges',
  summary: S('Criar uma cobrança e link de pagamento para um paciente', 'Create a charge and payment link for a patient', 'Crear un cobro y enlace de pago para un paciente'),
  permission: 'payments.charge.create',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'propose',
  input: zChargeInput,
  output: zCharge,
  handler: async (ctx, input) => {
    const r = await openPatientCharge(ctx, input);
    if (r.created) await ctx.audit({ action: 'payments.charge.create', targetType: 'payment_charge', targetId: r.out.id, after: { ...r.out, payerName: undefined } });
    return r.out;
  },
});

export const listCharges = defineAction({
  ...org,
  id: 'payments.charge.list',
  method: 'GET',
  path: '/org/payments/charges',
  summary: S('Cobranças da clínica', 'The clinic’s charges', 'Cobros de la clínica'),
  permission: 'payments.charge.read',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    status: z.enum(['pending', 'processing', 'requires_action', 'paid', 'failed', 'canceled', 'expired', 'refunded', 'partially_refunded', 'disputed']).optional(),
    sourceType: z.string().max(40).optional(),
    sourceId: zId().optional(),
    payerPartyId: zId().optional(),
  }),
  output: pageOutput(zCharge),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(paymentCharges)
      .where(
        and(
          eq(paymentCharges.organizationId, ctx.tenant.orgId as string),
          eq(paymentCharges.purpose, 'patient'),
          isNull(paymentCharges.deletedAt),
          ctx.tenant.clinicId ? eq(paymentCharges.clinicId, ctx.tenant.clinicId) : undefined,
          input.status ? eq(paymentCharges.status, input.status) : undefined,
          input.sourceType ? eq(paymentCharges.sourceType, input.sourceType) : undefined,
          input.sourceId ? eq(paymentCharges.sourceId, input.sourceId) : undefined,
          input.payerPartyId ? eq(paymentCharges.payerPartyId, input.payerPartyId) : undefined,
          cursor ? sql`(${paymentCharges.createdAt}, ${paymentCharges.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(paymentCharges.createdAt), desc(paymentCharges.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((c) => chargeOut(ctx, c)), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

export const getCharge = defineAction({
  ...org,
  id: 'payments.charge.get',
  method: 'GET',
  path: '/org/payments/charges/{chargeId}',
  summary: S('Uma cobrança, com estornos e disputas', 'A charge, with refunds and disputes', 'Un cobro, con reembolsos y disputas'),
  permission: 'payments.charge.read',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'none',
  ai: 'read',
  input: z.object({ chargeId: zId() }),
  output: zCharge,
  handler: async (ctx, input) => (await chargeDetail(ctx, input.chargeId)).out,
});

export const cancelCharge = defineAction({
  ...org,
  id: 'payments.charge.cancel',
  method: 'POST',
  path: '/org/payments/charges/{chargeId}/cancel',
  summary: S('Cancelar uma cobrança ainda não paga', 'Cancel a charge not yet paid', 'Cancelar un cobro aún no pagado'),
  permission: 'payments.charge.cancel',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ chargeId: zId(), reason: zReason() }),
  output: zCharge,
  handler: async (ctx, input) => {
    const { row } = await chargeDetail(ctx, input.chargeId);
    await cancelOpenCharge(ctx, row);
    const after = (await chargeDetail(ctx, row.id)).out;
    await ctx.audit({ action: 'payments.charge.cancel', targetType: 'payment_charge', targetId: row.id, reason: input.reason, before: { status: row.status }, after: { status: after.status } });
    return after;
  },
});

export const refundCharge = defineAction({
  ...org,
  id: 'payments.charge.refund',
  method: 'POST',
  path: '/org/payments/charges/{chargeId}/refunds',
  summary: S('Estornar um pagamento (total ou parcial)', 'Refund a payment (in full or in part)', 'Reembolsar un pago (total o parcial)'),
  permission: 'payments.charge.refund',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ chargeId: zId(), amountCents: z.number().int().min(1).optional(), reason: zReason(), idempotencyKey: z.string().min(1).max(200).optional() }),
  output: zCharge,
  handler: async (ctx, input) => {
    const [locked] = await ctx.tx.select().from(paymentCharges).where(and(eq(paymentCharges.id, input.chargeId), eq(paymentCharges.organizationId, ctx.tenant.orgId as string))).for('update');
    if (!locked) throw new AppError('not_found', { details: { resource: 'charge' } });
    const { row } = await chargeDetail(ctx, locked.id);
    if (!['paid', 'partially_refunded'].includes(row.status)) throw new AppError('refund_not_allowed', { details: { status: row.status } });
    const key = input.idempotencyKey ?? newId();
    const [dup] = await ctx.tx.select().from(paymentRefunds).where(and(eq(paymentRefunds.chargeId, row.id), eq(paymentRefunds.idempotencyKey, key)));
    if (dup) return (await chargeDetail(ctx, row.id)).out;
    const pendingSum = await ctx.tx.execute<{ n: number }>(sql`
      select coalesce(sum(amount_cents), 0)::bigint as n from payment_refunds where charge_id = ${row.id} and status = 'pending'`);
    const available = row.amountCents - row.refundedCents - Number(pendingSum.rows[0]?.n ?? 0);
    const amount = input.amountCents ?? available;
    if (amount <= 0 || amount > available) throw new AppError('refund_not_allowed', { details: { available } });
    const [account] = row.accountId ? await ctx.tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, row.accountId)) : [];
    const refundId = newId();
    const r = await gatewayOf(ctx.services, row.provider).refund({
      account: await accountContext(ctx.services.crypto, account ?? null),
      providerChargeRef: row.providerChargeRef as string,
      amountCents: amount,
      currency: row.currency,
      reason: input.reason,
      idempotencyKey: `refund:${refundId}`,
    });
    await ctx.tx.insert(paymentRefunds).values({ id: refundId, organizationId: row.organizationId, chargeId: row.id, amountCents: amount, currency: row.currency, reason: input.reason, status: r.status, providerRefundRef: r.providerRefundRef, requestedBy: requireActor(ctx).userId, idempotencyKey: key });
    if (r.status === 'succeeded') {
      const refunded = row.refundedCents + amount;
      const [changed] = await ctx.tx.update(paymentCharges).set({ refundedCents: refunded, status: refunded >= row.amountCents ? 'refunded' : 'partially_refunded' }).where(eq(paymentCharges.id, row.id)).returning();
      await runChargeListeners(ctx.tx, ctx.services, changed!, row.status);
    }
    const after = (await chargeDetail(ctx, row.id)).out;
    await ctx.audit({ action: 'payments.charge.refund', targetType: 'payment_charge', targetId: row.id, reason: input.reason, before: { status: row.status, refundedCents: row.refundedCents }, after: { status: after.status, refundedCents: after.refundedCents, refund: amount } });
    return after;
  },
});

export const refreshChargeAction = defineAction({
  ...org,
  id: 'payments.charge.refresh',
  method: 'POST',
  path: '/org/payments/charges/{chargeId}/refresh',
  summary: S('Consultar o provedor e atualizar a cobrança', 'Ask the provider and update the charge', 'Consultar al proveedor y actualizar el cobro'),
  permission: 'payments.charge.read',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ chargeId: zId() }),
  output: zCharge,
  handler: async (ctx, input) => {
    const { row } = await chargeDetail(ctx, input.chargeId);
    await refreshCharge(ctx.tx, ctx.services, row);
    return (await chargeDetail(ctx, row.id)).out;
  },
});

export const listDisputes = defineAction({
  ...org,
  id: 'payments.dispute.list',
  method: 'GET',
  path: '/org/payments/disputes',
  summary: S('Disputas e chargebacks da clínica', 'The clinic’s disputes and chargebacks', 'Disputas y contracargos de la clínica'),
  permission: 'payments.dispute.read',
  audit: 'none',
  ai: 'read',
  // A boolean, or in a query string only the words true/false (z.coerce.boolean would read "false" as true).
  input: z.object({ open: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional() }),
  output: z.object({ items: z.array(zDispute.extend({ chargeId: zId(), description: z.string(), currency: z.string().nullable() })) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select({ d: paymentDisputes, description: paymentCharges.description })
      .from(paymentDisputes)
      .innerJoin(paymentCharges, eq(paymentCharges.id, paymentDisputes.chargeId))
      .where(and(eq(paymentDisputes.organizationId, ctx.tenant.orgId as string), input.open ? inArray(paymentDisputes.status, ['needs_response', 'under_review']) : undefined))
      .orderBy(desc(paymentDisputes.openedAt))
      .limit(200);
    return {
      items: rows.map(({ d, description }) => ({ id: d.id, chargeId: d.chargeId, description, currency: d.currency, status: d.status, amountCents: d.amountCents, reason: d.reason, evidenceDueBy: isoOrNull(d.evidenceDueBy), respondedAt: isoOrNull(d.respondedAt), openedAt: iso(d.openedAt) })),
    };
  },
});

export const getDispute = defineAction({
  ...org,
  id: 'payments.dispute.get',
  method: 'GET',
  path: '/org/payments/disputes/{disputeId}',
  summary: S('Uma disputa da clínica, com a cobrança e a resposta enviada', 'One of the clinic’s disputes, with its charge and the response sent', 'Una disputa de la clínica, con su cobro y la respuesta enviada'),
  permission: 'payments.dispute.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ disputeId: zId() }),
  output: zDispute.extend({
    chargeId: zId(),
    description: z.string(),
    currency: z.string().nullable(),
    provider: z.string(),
    chargeAmountCents: z.number().int(),
    chargeCurrency: z.string(),
    evidenceNote: z.string().nullable(),
    respondedByName: z.string().nullable(),
    closedAt: zIso().nullable(),
  }),
  handler: async (ctx, input) => {
    const [row] = await ctx.tx
      .select({ d: paymentDisputes, description: paymentCharges.description, chargeAmountCents: paymentCharges.amountCents, chargeCurrency: paymentCharges.currency, respondedByName: users.displayName })
      .from(paymentDisputes)
      .innerJoin(paymentCharges, eq(paymentCharges.id, paymentDisputes.chargeId))
      .leftJoin(users, eq(users.id, paymentDisputes.respondedBy))
      .where(and(eq(paymentDisputes.id, input.disputeId), eq(paymentDisputes.organizationId, ctx.tenant.orgId as string), isNull(paymentDisputes.deletedAt)));
    if (!row) throw new AppError('not_found', { details: { resource: 'dispute' } });
    const { d } = row;
    return {
      id: d.id,
      chargeId: d.chargeId,
      description: row.description,
      currency: d.currency,
      provider: d.provider,
      status: d.status,
      amountCents: d.amountCents,
      reason: d.reason,
      evidenceDueBy: isoOrNull(d.evidenceDueBy),
      respondedAt: isoOrNull(d.respondedAt),
      openedAt: iso(d.openedAt),
      closedAt: isoOrNull(d.closedAt),
      chargeAmountCents: row.chargeAmountCents,
      chargeCurrency: row.chargeCurrency,
      evidenceNote: d.evidenceNote,
      respondedByName: row.respondedByName,
    };
  },
});

export const respondDispute = defineAction({
  ...org,
  id: 'payments.dispute.respond',
  method: 'POST',
  path: '/org/payments/disputes/{disputeId}/respond',
  summary: S('Responder a uma disputa (evidências enviadas ao provedor)', 'Respond to a dispute (evidence sent to the provider)', 'Responder a una disputa (evidencias enviadas al proveedor)'),
  permission: 'payments.dispute.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ disputeId: zId(), evidence: z.string().trim().min(20).max(20_000) }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [d] = await ctx.tx.select().from(paymentDisputes).where(and(eq(paymentDisputes.id, input.disputeId), eq(paymentDisputes.organizationId, ctx.tenant.orgId as string))).for('update');
    if (!d) throw new AppError('not_found', { details: { resource: 'dispute' } });
    if (d.status !== 'needs_response') throw new AppError('invalid_state', { details: { status: d.status } });
    const gateway = gatewayOf(ctx.services, d.provider);
    const [charge] = await ctx.tx.select().from(paymentCharges).where(eq(paymentCharges.id, d.chargeId));
    const [account] = charge?.accountId ? await ctx.tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, charge.accountId)) : [];
    if (gateway.submitDisputeEvidence) await gateway.submitDisputeEvidence(await accountContext(ctx.services.crypto, account ?? null), d.providerDisputeRef, input.evidence);
    await ctx.tx.update(paymentDisputes).set({ status: 'under_review', evidenceNote: input.evidence, respondedBy: requireActor(ctx).userId, respondedAt: ctx.services.now() }).where(eq(paymentDisputes.id, d.id));
    await ctx.audit({ action: 'payments.dispute.respond', targetType: 'payment_dispute', targetId: d.id, before: { status: d.status }, after: { status: 'under_review' } });
    return OK;
  },
});

const zOrgPayout = z.object({
  id: zId(),
  provider: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.string(),
  description: z.string(),
  failureReason: z.string().nullable(),
  paidAt: zIso().nullable(),
  createdAt: zIso(),
  updatedAt: zIso(),
});
const orgPayoutOut = (p: typeof paymentPayouts.$inferSelect) => ({
  id: p.id,
  provider: p.provider,
  amountCents: p.amountCents,
  currency: p.currency,
  status: p.status,
  description: p.description,
  failureReason: p.failureReason,
  paidAt: isoOrNull(p.paidAt),
  createdAt: iso(p.createdAt),
  updatedAt: iso(p.updatedAt),
});

export const getOrgPayout = defineAction({
  ...org,
  id: 'payments.payout.get',
  method: 'GET',
  path: '/org/payments/payouts/{payoutId}',
  summary: S('Um repasse recebido pela clínica', 'One payout received by the clinic', 'Una liquidación recibida por la clínica'),
  permission: 'payments.payout.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ payoutId: zId() }),
  output: zOrgPayout,
  handler: async (ctx, input) => {
    const [p] = await ctx.tx
      .select()
      .from(paymentPayouts)
      .where(and(eq(paymentPayouts.id, input.payoutId), eq(paymentPayouts.organizationId, ctx.tenant.orgId as string), eq(paymentPayouts.direction, 'incoming'), isNull(paymentPayouts.deletedAt)));
    if (!p) throw new AppError('not_found', { details: { resource: 'payout' } });
    return orgPayoutOut(p);
  },
});

export const listOrgPayouts = defineAction({
  ...org,
  id: 'payments.payout.list',
  method: 'GET',
  path: '/org/payments/payouts',
  summary: S('Repasses recebidos pela clínica', 'Payouts received by the clinic', 'Liquidaciones recibidas por la clínica'),
  permission: 'payments.payout.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput }),
  output: pageOutput(zOrgPayout),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(paymentPayouts)
      .where(
        and(
          eq(paymentPayouts.organizationId, ctx.tenant.orgId as string),
          eq(paymentPayouts.direction, 'incoming'),
          cursor ? sql`(${paymentPayouts.createdAt}, ${paymentPayouts.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(paymentPayouts.createdAt), desc(paymentPayouts.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(orgPayoutOut),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
    };
  },
});

// ── The public payment page (/pagar/{token}) ───────────────────────────────────────
const zPublicCharge = z.object({
  clinicName: z.string(),
  description: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.string(),
  methods: z.array(z.string()),
  maxInstallments: z.number().int(),
  checkoutUrl: z.string().nullable(),
  pix: z.object({ copyPaste: z.string(), expiresAt: zIso().nullable() }).nullable(),
  boleto: z.object({ url: z.string(), barcode: z.string().nullable() }).nullable(),
  expiresAt: zIso(),
  paidAt: zIso().nullable(),
  countryCode: z.string(),
});

async function publicCharge(tx: Tx, token: string) {
  const [row] = await tx
    .select({ c: paymentCharges, clinicName: clinics.name, orgName: organizations.name, country: organizations.countryCode })
    .from(paymentCharges)
    .innerJoin(organizations, eq(organizations.id, paymentCharges.organizationId))
    .leftJoin(clinics, eq(clinics.id, paymentCharges.clinicId))
    .where(and(eq(paymentCharges.linkToken, token), isNull(paymentCharges.deletedAt), eq(paymentCharges.purpose, 'patient')));
  if (!row) throw new AppError('not_found', { details: { resource: 'payment_link' } });
  return row;
}

const publicOut = (row: Awaited<ReturnType<typeof publicCharge>>): z.input<typeof zPublicCharge> => ({
  clinicName: row.clinicName ?? row.orgName,
  description: row.c.description,
  amountCents: row.c.amountCents,
  currency: row.c.currency,
  status: row.c.status,
  methods: row.c.methods,
  maxInstallments: row.c.maxInstallments,
  checkoutUrl: ['pending', 'requires_action', 'failed'].includes(row.c.status) ? row.c.checkoutUrl : null,
  pix: row.c.pixCopyPaste && row.c.status === 'pending' ? { copyPaste: row.c.pixCopyPaste, expiresAt: isoOrNull(row.c.pixExpiresAt) } : null,
  boleto: row.c.boletoUrl && row.c.status === 'pending' ? { url: row.c.boletoUrl, barcode: row.c.boletoBarcode } : null,
  expiresAt: iso(row.c.expiresAt),
  paidAt: isoOrNull(row.c.paidAt),
  countryCode: row.country,
});

export const publicPaymentLink = defineAction({
  id: 'public.payment_link.get',
  method: 'GET',
  path: '/public/pay/{token}',
  summary: S('Página pública de pagamento de uma cobrança', 'A charge’s public payment page', 'Página pública de pago de un cobro'),
  tags: ['public'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  // The token is the capability: unguessable, and only this charge is readable with it.
  dbScope: 'system',
  rateLimit: { max: 60, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) }),
  output: zPublicCharge,
  handler: async (ctx, input) => publicOut(await publicCharge(ctx.tx, input.token)),
});

export const publicPaymentRefresh = defineAction({
  id: 'public.payment_link.refresh',
  method: 'POST',
  path: '/public/pay/{token}/refresh',
  summary: S('Atualizar o estado do pagamento (o pagador acabou de pagar)', 'Refresh the payment status (the payer has just paid)', 'Actualizar el estado del pago (el pagador acaba de pagar)'),
  tags: ['public'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 12, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) }),
  output: zPublicCharge,
  handler: async (ctx, input) => {
    const row = await publicCharge(ctx.tx, input.token);
    if (['pending', 'processing', 'requires_action'].includes(row.c.status) && row.c.providerChargeRef) {
      const [locked] = await ctx.tx.select().from(paymentCharges).where(eq(paymentCharges.id, row.c.id)).for('update');
      if (locked) {
        try {
          await refreshCharge(ctx.tx, ctx.services, locked);
        } catch {
          // The provider may be slow; the webhook and the reconciliation job will catch up.
        }
      }
    }
    return publicOut(await publicCharge(ctx.tx, input.token));
  },
});

// ── The Founder: payments across the platform ─────────────────────────────────────
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'payments'] };

export const founderPaymentsOverview = defineAction({
  ...platform,
  id: 'platform.payment.overview',
  method: 'GET',
  path: '/founder/payments',
  summary: S('Pagamentos da plataforma: provedores, volume, disputas e notificações', 'Platform payments: providers, volume, disputes and notifications', 'Pagos de la plataforma: proveedores, volumen, disputas y notificaciones'),
  permission: 'platform.payment.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    providers: z.array(z.object({ id: z.string(), name: z.string(), configured: z.boolean(), countries: z.array(z.string()) })),
    volume30d: z.array(z.object({ currency: z.string(), paidCents: z.number().int(), refundedCents: z.number().int(), charges: z.number().int() })),
    accounts: z.object({ active: z.number().int(), onboarding: z.number().int(), restricted: z.number().int() }),
    openDisputes: z.number().int(),
    failedEvents: z.number().int(),
    lastReconciliation: z.object({ startedAt: zIso(), checked: z.number().int(), corrected: z.number().int(), failed: z.number().int(), status: z.string() }).nullable(),
  }),
  handler: async (ctx) => {
    let configured: ProviderId[] = [];
    try {
      configured = paymentsRouter(ctx.services).configuredProviders();
    } catch {
      configured = [];
    }
    const vol = await ctx.tx.execute<{ currency: string; paid: number; refunded: number; n: number }>(sql`
      select currency, coalesce(sum(amount_cents) filter (where paid_at is not null), 0)::bigint as paid,
             coalesce(sum(refunded_cents), 0)::bigint as refunded, count(*)::int as n
      from payment_charges where created_at > now() - interval '30 days' and deleted_at is null group by currency order by currency`);
    const acc = await ctx.tx.execute<{ status: string; n: number }>(sql`select status, count(*)::int as n from payment_accounts where deleted_at is null group by status`);
    const disputes = await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from payment_disputes where status in ('needs_response', 'under_review')`);
    const failed = await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from payment_events where status = 'failed'`);
    const [run] = await ctx.tx.select().from(paymentReconciliationRuns).orderBy(desc(paymentReconciliationRuns.startedAt)).limit(1);
    const accN = (s: string) => Number(acc.rows.find((r) => r.status === s)?.n ?? 0);
    return {
      providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, configured: configured.includes(p.id), countries: [...p.countries] })),
      volume30d: vol.rows.map((r) => ({ currency: r.currency, paidCents: Number(r.paid), refundedCents: Number(r.refunded), charges: Number(r.n) })),
      accounts: { active: accN('active'), onboarding: accN('onboarding') + accN('pending'), restricted: accN('restricted') + accN('rejected') },
      openDisputes: Number(disputes.rows[0]?.n ?? 0),
      failedEvents: Number(failed.rows[0]?.n ?? 0),
      lastReconciliation: run ? { startedAt: iso(run.startedAt), checked: run.checked, corrected: run.corrected, failed: run.failed, status: run.status } : null,
    };
  },
});

export const founderListCharges = defineAction({
  ...platform,
  id: 'platform.payment.charges',
  method: 'GET',
  path: '/founder/payments/charges',
  summary: S('Cobranças de todas as clínicas', 'Every clinic’s charges', 'Cobros de todas las clínicas'),
  permission: 'platform.payment.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, organizationId: zId().optional(), status: zCharge.shape.status.optional(), purpose: z.enum(['patient', 'subscription']).optional() }),
  output: pageOutput(zCharge.extend({ organizationName: z.string() })),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ c: paymentCharges, organizationName: organizations.name })
      .from(paymentCharges)
      .innerJoin(organizations, eq(organizations.id, paymentCharges.organizationId))
      .where(
        and(
          isNull(paymentCharges.deletedAt),
          input.organizationId ? eq(paymentCharges.organizationId, input.organizationId) : undefined,
          input.status ? eq(paymentCharges.status, input.status) : undefined,
          input.purpose ? eq(paymentCharges.purpose, input.purpose) : undefined,
          cursor ? sql`(${paymentCharges.createdAt}, ${paymentCharges.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(paymentCharges.createdAt), desc(paymentCharges.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(({ c, organizationName }) => ({ ...chargeOut(ctx, c), organizationName })), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.c.createdAt), last.c.id]) : null };
  },
});

const zEventRow = z.object({ id: zId(), provider: z.string(), eventType: z.string(), status: z.string(), attempts: z.number().int(), lastError: z.string().nullable(), receivedAt: zIso(), processedAt: zIso().nullable() });

export const founderListEvents = defineAction({
  ...platform,
  id: 'platform.payment.events',
  method: 'GET',
  path: '/founder/payments/events',
  summary: S('Notificações recebidas dos provedores de pagamento', 'Notifications received from payment providers', 'Notificaciones recibidas de los proveedores de pago'),
  permission: 'platform.payment.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, status: z.enum(['received', 'processed', 'ignored', 'failed']).optional(), provider: z.string().max(20).optional() }),
  output: pageOutput(zEventRow),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(paymentEvents)
      .where(
        and(
          input.status ? eq(paymentEvents.status, input.status) : undefined,
          input.provider && isProviderId(input.provider) ? eq(paymentEvents.provider, input.provider) : undefined,
          cursor ? sql`(${paymentEvents.receivedAt}, ${paymentEvents.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(paymentEvents.receivedAt), desc(paymentEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((e) => ({ id: e.id, provider: e.provider, eventType: e.eventType, status: e.status, attempts: e.attempts, lastError: e.lastError, receivedAt: iso(e.receivedAt), processedAt: isoOrNull(e.processedAt) })),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.receivedAt), last.id]) : null,
    };
  },
});

export const founderReplayEvent = defineAction({
  ...platform,
  id: 'platform.payment.event_replay',
  method: 'POST',
  path: '/founder/payments/events/{eventId}/replay',
  summary: S('Reprocessar uma notificação de pagamento', 'Replay a payment notification', 'Reprocesar una notificación de pago'),
  permission: 'platform.payment.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ eventId: zId() }),
  output: z.object({ status: z.string() }),
  handler: async (ctx, input) => {
    const [e] = await ctx.tx.select().from(paymentEvents).where(eq(paymentEvents.id, input.eventId));
    if (!e) throw new AppError('not_found', { details: { resource: 'payment_event' } });
    await ctx.tx.update(paymentEvents).set({ status: 'received' }).where(eq(paymentEvents.id, e.id));
    // Processed after this transaction commits (the event row is locked by the processor).
    ctx.afterCommit(async () => void (await processPaymentEvent(ctx.services, e.id)));
    return { status: 'queued' };
  },
});

export const founderReconcile = defineAction({
  ...platform,
  id: 'platform.payment.reconcile',
  method: 'POST',
  path: '/founder/payments/reconcile',
  summary: S('Conciliar agora as cobranças abertas com os provedores', 'Reconcile open charges with the providers now', 'Conciliar ahora los cobros abiertos con los proveedores'),
  permission: 'platform.payment.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 202,
  input: z.object({}),
  output: z.object({ status: z.literal('started') }),
  handler: (ctx) => {
    ctx.afterCommit(async () => void (await reconcileCharges(ctx.services)));
    return Promise.resolve({ status: 'started' as const });
  },
});

export const paymentActions = [
  listAccounts,
  connectAccount,
  completeOauth,
  accountOnboardingLink,
  refreshAccount,
  setDefaultAccount,
  disconnectAccount,
  createCharge,
  listCharges,
  getCharge,
  cancelCharge,
  refundCharge,
  refreshChargeAction,
  listDisputes,
  getDispute,
  respondDispute,
  listOrgPayouts,
  getOrgPayout,
  publicPaymentLink,
  publicPaymentRefresh,
  founderPaymentsOverview,
  founderListCharges,
  founderListEvents,
  founderReplayEvent,
  founderReconcile,
];
