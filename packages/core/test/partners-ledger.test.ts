import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, paymentPayouts, withContext } from '@af/db';
import { PaymentsRouter, bindNetworkNotifier, billingHooks, executeAction, registry, type NetworkNotification } from '../src/index';
import { attributeSubscription, findLinkByCode, partnersMaintenance, registerPartnerHooks, sendPartnerPayout } from '../src/partners/program';
import { FakeProviders, SECRETS } from './fake-providers';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, makeUser, signIn, stepUp, type Harness, type Session } from './harness';

/**
 * Build 4 — the partner program's money paths in depth (screen 16): attribution models and
 * windows, every fraud rule, accrual and reversal edge cases, payouts by Pix and by Stripe
 * connected account, approval rules, settlement and the partner portal's self-service.
 */
let h: Harness;
let founder: Session;
let bia: Session;
let paula: Session;
let planId: string;
const fake = new FakeProviders();
const notes: NetworkNotification[] = [];
const ids = { bia: '', paula: '', jo: '', noacc: '', ruleDefault: '', rulePartner: '', ruleOnce: '', z1org: '', z1sub: '', z1owner: '', a1org: '', a1sub: '', a1owner: '', n1org: '', n1sub: '', n1owner: '' };

type Balance = { currency: string; pendingCents: number; availableCents: number; earnedCents: number; paidOutCents: number };
type Detail = { id: string; status: string; rule: { id: string; name: string } | null; payoutMethod: string; balances: Balance[]; links: { id: string; code: string; status: string; label: string | null }[]; invitationLink?: string | null };
type Portal = { id: string; status: string; rule: { name: string } | null; balances: Balance[]; minPayoutCents: number; payoutMethod: string; payoutAccount: { status: string; payoutsEnabled: boolean } | null; tax: { pixKeyHint: string | null; pixKeyType: string | null } };
type Clinic = { orgId: string; ownerId: string; ownerEmail: string; subscriptionId: string };

const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);
const DAY = 86_400_000;

async function newClinic(name: string, ownerEmail: string, extra: Record<string, unknown> = {}): Promise<Clinic> {
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(h, 'platform.organization.create', { name, clinics: [{ name }], owner: { email: ownerEmail, displayName: `${name} Owner` }, ...extra }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: `${name} Owner`, password: STRONG_PASSWORD });
  const sub = await call<{ id: string }>(h, 'platform.subscription.create', { organizationId: o.organizationId, planId, billingCycle: 'monthly', startTrial: false }, { session: founder });
  const u = await sys((tx) => tx.execute<{ user_id: string }>(sql`select user_id from memberships where organization_id = ${o.organizationId} limit 1`));
  return { orgId: o.organizationId, ownerId: u.rows[0]!.user_id, ownerEmail, subscriptionId: sub.id };
}

const started = (c: Clinic, code: string | null, opts: { userId?: string | null; at?: Date } = {}) =>
  sys((tx) =>
    billingHooks.subscriptionStarted(tx, h.services, {
      organizationId: c.orgId,
      subscriptionId: c.subscriptionId,
      planId,
      trial: false,
      referralCode: code,
      promoCode: null,
      userId: opts.userId === undefined ? c.ownerId : opts.userId,
      at: opts.at ?? h.services.now(),
    }),
  );

const paid = (c: Clinic, invoiceId: string, amountCents: number, sequence: number, currency = 'BRL') =>
  sys((tx) =>
    billingHooks.invoicePaid(tx, h.services, {
      invoiceId,
      organizationId: c.orgId,
      subscriptionId: c.subscriptionId,
      planId,
      amountCents,
      currency,
      periodStart: h.services.now(),
      periodEnd: new Date(h.services.now().getTime() + 30 * DAY),
      paidAt: h.services.now(),
      sequence,
    }),
  );

const refunded = (c: Clinic, invoiceId: string, refundedCents: number, at: Date) =>
  sys((tx) => billingHooks.invoiceRefunded(tx, h.services, { invoiceId, organizationId: c.orgId, refundedCents, currency: 'BRL', at }));

const attributionsOf = (c: Clinic) =>
  sys((tx) =>
    tx.execute<{ partner_id: string; status: string; rejection_reason: string | null }>(sql`select partner_id, status, rejection_reason from partner_attributions where referred_organization_id = ${c.orgId} order by created_at, id`),
  ).then((r) => r.rows);

const balanceOf = async (partnerId: string, currency = 'BRL') => {
  const d = await call<Detail>(h, 'platform.partner.get', { partnerId }, { session: founder });
  return d.balances.find((b) => b.currency === currency) ?? null;
};

const payoutRow = async (id: string) => (await sys((tx) => tx.select().from(paymentPayouts).where(sql`id = ${id}`)))[0]!;

/** Inserts a partner payout directly (states the provider can leave a payout in). */
async function insertPayout(values: { userId: string; status: 'approved' | 'paid' | 'failed' | 'canceled'; amountCents: number; currency?: string; hint?: string | null; failureReason?: string | null }) {
  const id = newId();
  await sys((tx) =>
    tx.insert(paymentPayouts).values({
      id,
      direction: 'outgoing',
      beneficiaryType: 'partner',
      beneficiaryUserId: values.userId,
      provider: 'asaas',
      amountCents: values.amountCents,
      currency: values.currency ?? 'BRL',
      method: 'pix',
      destinationHint: values.hint ?? null,
      status: values.status,
      description: 'teste',
      failureReason: values.failureReason ?? null,
      idempotencyKey: `test:${id}`,
    }),
  );
  return id;
}

/** A public call with a chosen client (user agent, IP), as the API would make it. */
const publicCall = (id: string, input: unknown, client: { ip: string | null; userAgent: string | null }) =>
  executeAction(registry.get(id)!, input, {
    services: h.services,
    actor: null,
    tenant: { orgId: null, clinicId: null },
    request: { requestId: newId(), ip: client.ip, userAgent: client.userAgent, deviceUuid: null },
    locale: 'pt-BR',
    rawBody: null,
  });

const createPartner = (input: Record<string, unknown>) => call<Detail>(h, 'platform.partner.create', input, { session: founder });

beforeAll(async () => {
  h = await createHarness('partners_ledger');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  bindNetworkNotifier((_tx, _s, n) => {
    notes.push(n);
    return Promise.resolve();
  });
  founder = await makeFounder(h);
  planId = (await call<{ id: string }>(h, 'platform.plan.create', { code: 'solo', name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, status: 'active' }, { session: founder })).id;
  // People who already have an account become active partners right away.
  await makeUser(h, 'bia@bia.com', 'Bia Santos');
  await makeUser(h, 'paula@paula.pt', 'Paula Reis');
  await makeUser(h, 'pedro@pedro.pt', 'Pedro Lima');
  await makeUser(h, 'lucia@lucia.ar', 'Lucía Gómez');
  bia = await signIn(h, 'bia@bia.com');
  paula = await signIn(h, 'paula@paula.pt');
});
afterAll(() => h.close());

describe('before any commission rule exists', () => {
  it('an existing account is linked at once, and nothing accrues without a rule', async () => {
    const empty = await call<{ defaultRule: unknown; partners: number }>(h, 'platform.partner.overview', {}, { session: founder });
    expect(empty).toMatchObject({ defaultRule: null, partners: 0 });
    const b = await createPartner({ kind: 'affiliate', displayName: 'Bia Santos', email: 'bia@bia.com', link: { code: 'BIA' } });
    ids.bia = b.id;
    expect(b).toMatchObject({ status: 'active', rule: null, invitationLink: null, payoutMethod: 'none' });
    expect((await call<Portal>(h, 'partner.portal.get', {}, { session: bia })).rule).toBeNull();
    const z1 = await newClinic('Zero', 'dono@zero.com.br');
    ids.z1org = z1.orgId;
    Object.assign(ids, { z1sub: z1.subscriptionId, z1owner: z1.ownerId });
    await started(z1, 'BIA');
    await paid(z1, newId(), 29_900, 1);
    expect(await balanceOf(ids.bia)).toBeNull();
    // Attributed and counted as a sale even so.
    expect(await attributionsOf(z1)).toEqual([{ partner_id: ids.bia, status: 'active', rejection_reason: null }]);
  });
});

describe('rules and the program', () => {
  it('validates, creates, updates, archives and reactivates rules; saves the program twice', async () => {
    await expectCode(call(h, 'platform.commission.rule_create', { name: 'Sem valor', kind: 'fixed', currency: 'BRL', duration: 'one_off' }, { session: founder }), 'validation_failed');
    ids.ruleDefault = (await call<{ id: string }>(h, 'platform.commission.rule_create', { name: 'Padrão', kind: 'percent', percentBp: 1000, duration: 'recurring', appliesTo: 'any', isDefault: true }, { session: founder })).id;
    ids.rulePartner = (await call<{ id: string }>(h, 'platform.commission.rule_create', { name: 'Parceiros', kind: 'percent', percentBp: 1500, duration: 'recurring', recurringMonths: 24, appliesTo: 'partner', isDefault: true, description: 'Canal de distribuidores' }, { session: founder })).id;
    const once = await call<{ id: string; amountCents: number; currency: string; recurringMonths: number | null }>(
      h,
      'platform.commission.rule_create',
      { name: 'Uma vez', kind: 'fixed', amountCents: 1_000, currency: 'BRL', duration: 'one_off', appliesTo: 'affiliate' },
      { session: founder },
    );
    ids.ruleOnce = once.id;
    expect(once).toMatchObject({ amountCents: 1_000, currency: 'BRL', recurringMonths: null });
    // A throwaway rule through every shape of update.
    const temp = await call<{ id: string }>(h, 'platform.commission.rule_create', { name: 'Temp', kind: 'percent', percentBp: 500, duration: 'recurring', recurringMonths: 6 }, { session: founder });
    const fixed = await call<{ kind: string; percentBp: number | null; amountCents: number; recurringMonths: number | null; isDefault: boolean; description: string | null }>(
      h,
      'platform.commission.rule_update',
      { ruleId: temp.id, name: 'Temp fixa', kind: 'fixed', amountCents: 2_000, currency: 'EUR', duration: 'one_off', appliesTo: 'affiliate', isDefault: true, description: 'Teste' },
      { session: founder },
    );
    expect(fixed).toMatchObject({ kind: 'fixed', percentBp: null, amountCents: 2_000, recurringMonths: null, isDefault: true, description: 'Teste' });
    const pct = await call<{ kind: string; amountCents: number | null; currency: string | null; recurringMonths: number | null; isDefault: boolean }>(
      h,
      'platform.commission.rule_update',
      { ruleId: temp.id, name: 'Temp %', kind: 'percent', percentBp: 700, duration: 'recurring', appliesTo: 'affiliate', isDefault: false },
      { session: founder },
    );
    expect(pct).toMatchObject({ kind: 'percent', amountCents: null, currency: null, recurringMonths: null, isDefault: false });
    await expectCode(call(h, 'platform.commission.rule_update', { ruleId: newId(), name: 'X', kind: 'percent', percentBp: 1, duration: 'one_off' }, { session: founder }), 'not_found');
    await expectCode(call(h, 'platform.commission.rule_archive', { ruleId: newId(), archived: true }, { session: founder }), 'not_found');
    expect(await call<{ status: string }>(h, 'platform.commission.rule_archive', { ruleId: temp.id, archived: true }, { session: founder })).toMatchObject({ status: 'archived', isDefault: false });
    const archived = await call<{ items: { id: string }[] }>(h, 'platform.commission.rule_list', { view: 'archived' }, { session: founder });
    expect(archived.items.map((r) => r.id)).toEqual([temp.id]);
    // An archived rule can no longer be edited, but can be reactivated.
    await expectCode(call(h, 'platform.commission.rule_update', { ruleId: temp.id, name: 'X', kind: 'percent', percentBp: 1, duration: 'one_off' }, { session: founder }), 'not_found');
    expect(await call<{ status: string }>(h, 'platform.commission.rule_archive', { ruleId: temp.id, archived: false }, { session: founder })).toMatchObject({ status: 'active' });
    await call(h, 'platform.commission.rule_archive', { ruleId: temp.id, archived: true }, { session: founder });

    await call(h, 'platform.commission.program_update', { holdDays: 10, minPayoutCents: { BRL: 2_000 } }, { session: founder });
    const program = await call<{ holdDays: number; attributionModel: string; minPayoutCents: Record<string, number> }>(h, 'platform.commission.program_update', { holdDays: 0 }, { session: founder });
    expect(program).toMatchObject({ holdDays: 0, attributionModel: 'first_touch', minPayoutCents: { BRL: 2_000 } });
    expect(await call(h, 'platform.commission.program_get', {}, { session: founder })).toMatchObject({ holdDays: 0 });
  });

  it('shows each kind’s default rule on the overview', async () => {
    const all = await call<{ defaultRule: { name: string } }>(h, 'platform.partner.overview', {}, { session: founder });
    expect(all.defaultRule.name).toBe('Padrão');
    const forPartners = await call<{ defaultRule: { name: string } }>(h, 'platform.partner.overview', { kind: 'partner' }, { session: founder });
    expect(forPartners.defaultRule.name).toBe('Parceiros');
  });
});

describe('partners: registration, links, status, invitations, deletion', () => {
  it('validates the e-mail and the rule, and makes codes for any name', async () => {
    await expectCode(createPartner({ kind: 'affiliate', displayName: 'Sem email', email: 'nope' }), 'validation_failed');
    await expectCode(createPartner({ kind: 'affiliate', displayName: 'Regra errada', email: 'regra@x.com', commissionRuleId: newId() }), 'not_found');
    const stars = await createPartner({ kind: 'affiliate', displayName: '★★', email: 'stars@x.com', invite: false });
    expect(stars.links[0]!.code).toBe('PARCEIRO');
    const jo = await createPartner({ kind: 'affiliate', displayName: 'Jo', email: 'jo@x.com', invite: false, commissionRuleId: ids.ruleOnce });
    expect(jo).toMatchObject({ links: [{ code: 'JOREF' }], rule: { id: ids.ruleOnce } });
    ids.jo = jo.id;
    // Paula (Portugal, a partner) already has an account.
    const p = await createPartner({ kind: 'partner', displayName: 'Paula Reis', email: 'paula@paula.pt', countryCode: 'PT', link: { code: 'PAULA' } });
    ids.paula = p.id;
    expect(p).toMatchObject({ status: 'active', rule: { name: 'Parceiros' } });
    await expectCode(call(h, 'platform.partner.get', { partnerId: newId() }, { session: founder }), 'not_found');
  });

  it('edits partners and links (an empty edit changes nothing)', async () => {
    const same = await call<Detail>(h, 'platform.partner.update', { partnerId: ids.jo }, { session: founder });
    expect(same.rule!.id).toBe(ids.ruleOnce);
    const renamed = await call<{ displayName: string }>(h, 'platform.partner.update', { partnerId: ids.jo, displayName: 'Jo Prado', notes: 'Indicações por curso' }, { session: founder });
    expect(renamed.displayName).toBe('Jo Prado');
    const link = (await call<Detail>(h, 'platform.partner.get', { partnerId: ids.jo }, { session: founder })).links[0]!;
    const paused = await call<{ status: string; label: string | null }>(h, 'platform.partner.link_update', { linkId: link.id, status: 'paused' }, { session: founder });
    expect(paused).toMatchObject({ status: 'paused', label: null });
    const relabeled = await call<{ status: string; label: string | null }>(h, 'platform.partner.link_update', { linkId: link.id, label: 'Curso', status: 'active' }, { session: founder });
    expect(relabeled).toMatchObject({ status: 'active', label: 'Curso' });
    const unchanged = await call<{ label: string | null }>(h, 'platform.partner.link_update', { linkId: link.id }, { session: founder });
    expect(unchanged.label).toBe('Curso');
    await expectCode(call(h, 'platform.partner.link_update', { linkId: newId(), status: 'paused' }, { session: founder }), 'not_found');
  });

  it('invitations: re-sending revokes the old one; a suspended invitee keeps the suspension when claiming', async () => {
    const carla = await createPartner({ kind: 'affiliate', displayName: 'Carla Dias', email: 'carla@carla.com' });
    expect(carla.status).toBe('pending');
    await call(h, 'platform.partner.set_status', { partnerId: carla.id, status: 'suspended', reason: 'documentação pendente' }, { session: founder });
    const re = await call<{ invitationLink: string }>(h, 'platform.partner.invite', { partnerId: carla.id }, { session: founder });
    const old = carla.invitationLink!;
    await expectCode(call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(old)![1]!, displayName: 'Carla Dias', password: STRONG_PASSWORD }), 'invitation_invalid');
    await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(re.invitationLink)![1]!, displayName: 'Carla Dias', password: STRONG_PASSWORD });
    const cs = await signIn(h, 'carla@carla.com');
    expect((await call<Portal>(h, 'partner.portal.get', {}, { session: cs })).status).toBe('suspended');
    await expectCode(call(h, 'partner.portal.link_create', { label: 'Instagram' }, { session: cs }), 'invalid_state');
    await expectCode(call(h, 'platform.partner.invite', { partnerId: carla.id }, { session: founder }), 'invalid_state');
    const active = await call<{ status: string }>(h, 'platform.partner.set_status', { partnerId: carla.id, status: 'active', reason: 'documentação recebida' }, { session: founder });
    expect(active.status).toBe('active');
    // Twenty links at most per partner.
    for (let i = 0; i < 19; i++) await call(h, 'partner.portal.link_create', { label: `Link ${i}` }, { session: cs });
    await expectCode(call(h, 'partner.portal.link_create', { label: 'Demais' }, { session: cs }), 'conflict');
    // Listing pages through partners (filters and cursor).
    const first = await call<{ items: { id: string }[]; nextCursor: string | null }>(h, 'platform.partner.list', { status: 'active', limit: 1 }, { session: founder });
    expect(first.items).toHaveLength(1);
    const next = await call<{ items: { id: string }[] }>(h, 'platform.partner.list', { status: 'active', limit: 1, cursor: first.nextCursor! }, { session: founder });
    expect(next.items[0]!.id).not.toBe(first.items[0]!.id);
  });

  it('restores only deleted partners whose e-mail is free again', async () => {
    const x = await createPartner({ kind: 'affiliate', displayName: 'Xavier', email: 'xavier@x.com', invite: false });
    await expectCode(call(h, 'platform.partner.restore', { partnerId: x.id }, { session: founder }), 'conflict');
    await call(h, 'platform.partner.delete', { partnerId: x.id, reason: 'cadastro duplicado' }, { session: founder });
    const again = await createPartner({ kind: 'affiliate', displayName: 'Xavier 2', email: 'xavier@x.com', invite: false });
    await expectCode(call(h, 'platform.partner.restore', { partnerId: x.id }, { session: founder }), 'already_exists');
    await call(h, 'platform.partner.delete', { partnerId: again.id, reason: 'cadastro duplicado' }, { session: founder });
    expect(await call<{ deleted: boolean }>(h, 'platform.partner.restore', { partnerId: x.id }, { session: founder })).toMatchObject({ deleted: false });
  });
});

describe('attribution: models, windows and fraud rules', () => {
  it('ignores missing, blank, too long and unknown codes', async () => {
    const c = await newClinic('Codigos', 'dono@codigos.com.br');
    const e = { organizationId: c.orgId, subscriptionId: c.subscriptionId, planId, trial: false, promoCode: null, userId: c.ownerId, at: h.services.now() };
    await sys(async (tx) => {
      expect(await attributeSubscription(tx, h.services, { ...e, referralCode: null })).toBeNull();
      expect(await attributeSubscription(tx, h.services, { ...e, referralCode: '   ' })).toBeNull();
      expect(await attributeSubscription(tx, h.services, { ...e, referralCode: 'X'.repeat(81) })).toBeNull();
      expect(await attributeSubscription(tx, h.services, { ...e, referralCode: 'NAOEXISTE' })).toBeNull();
      expect(await findLinkByCode(tx, 'bia')).toMatchObject({ link: { code: 'BIA' } });
    });
    expect(await attributionsOf(c)).toEqual([]);
    // The hooks are wired once, however often the registry asks.
    registerPartnerHooks();
  });

  it('first touch keeps the first partner inside the window; after it an unpaid clinic can move', async () => {
    const a1 = await newClinic('Aurora', 'dono@aurora.com.br');
    ids.a1org = a1.orgId;
    Object.assign(ids, { a1sub: a1.subscriptionId, a1owner: a1.ownerId });
    await started(a1, 'BIA');
    await started(a1, 'bia');
    await started(a1, 'PAULA');
    expect((await attributionsOf(a1)).map((a) => [a.status, a.rejection_reason])).toEqual([
      ['active', null],
      ['rejected', 'already_attributed'],
    ]);
    await started(a1, 'PAULA', { at: new Date(h.services.now().getTime() + 100 * DAY) });
    const rows = await attributionsOf(a1);
    expect(rows.find((r) => r.partner_id === ids.bia)!.status).toBe('replaced');
    expect(rows.find((r) => r.partner_id === ids.paula && r.status === 'active')).toBeTruthy();
    expect(notes.find((n) => n.kind === 'referral.signup' && n.userIds[0] === paula.userId)?.link).toBe('/parceiro?aba=indicacoes');
  });

  it('last touch moves an unpaid clinic at once, never a paying one', async () => {
    await call(h, 'platform.commission.program_update', { attributionModel: 'last_touch' }, { session: founder });
    const a2 = await newClinic('Bela', 'dono@bela.com.br');
    await started(a2, 'BIA');
    await started(a2, 'PAULA');
    expect((await attributionsOf(a2)).map((a) => a.status)).toEqual(['replaced', 'active']);
    await paid(a2, newId(), 10_000, 1);
    await started(a2, 'BIA');
    expect((await attributionsOf(a2)).at(-1)).toMatchObject({ status: 'rejected', rejection_reason: 'already_attributed' });
    await call(h, 'platform.commission.program_update', { attributionModel: 'first_touch' }, { session: founder });
  });

  it('refuses the same tax id, the same network and members of the clinic; checks every partner', async () => {
    // A clinic with a CNPJ against a partner without one, one with another, and one with the same.
    const f1 = await newClinic('Fiscal Um', 'dono@fiscal1.com.br', { cnpj: '11.222.333/0001-81' });
    await started(f1, 'PAULA');
    expect((await attributionsOf(f1))[0]).toMatchObject({ status: 'active' });
    const f2 = await newClinic('Fiscal Dois', 'dono@fiscal2.com.br', { cnpj: '45.723.174/0001-10' });
    await sys((tx) => tx.execute(sql`update partners set tax_id_bidx = decode(repeat('ab', 32), 'hex') where id = ${ids.bia}`));
    await started(f2, 'BIA');
    expect((await attributionsOf(f2))[0]).toMatchObject({ status: 'active' });
    const f3 = await newClinic('Fiscal Tres', 'dono@fiscal3.com.br', { cnpj: '04.252.011/0001-10' });
    await sys((tx) => tx.execute(sql`update partners set tax_id_bidx = (select tax_id_bidx from organizations where id = ${f3.orgId}) where id = ${ids.bia}`));
    await started(f3, 'BIA');
    expect((await attributionsOf(f3))[0]).toMatchObject({ status: 'rejected', rejection_reason: 'same_tax_id' });
    await sys((tx) => tx.execute(sql`update partners set tax_id_bidx = null where id = ${ids.bia}`));

    // The subscriber and the partner signed in from the same network.
    const s1 = await newClinic('Rede', 'dono@rede.com.br');
    await signIn(h, 'dono@rede.com.br');
    await sys((tx) => tx.execute(sql`update sessions set ip = '10.66.0.1' where user_id in (${bia.userId}, ${s1.ownerId})`));
    await started(s1, 'BIA');
    expect((await attributionsOf(s1))[0]).toMatchObject({ status: 'rejected', rejection_reason: 'same_ip' });

    // A partner who is a member of the clinic that subscribes.
    const m1 = await newClinic('Membro', 'dona@membro.com.br');
    const owner = await createPartner({ kind: 'affiliate', displayName: 'Dona Membro', email: 'dona@membro.com.br', link: { code: 'DONA' } });
    expect(owner.status).toBe('active');
    await started(m1, 'DONA', { userId: null });
    expect((await attributionsOf(m1))[0]).toMatchObject({ status: 'rejected', rejection_reason: 'self_referral' });
  });

  it('a partner without a portal account is attributed (nobody to notify), whoever subscribed', async () => {
    const noacc = await createPartner({ kind: 'affiliate', displayName: 'Sem Conta', email: 'semconta@x.com', invite: false, link: { code: 'SEMCONTA' } });
    ids.noacc = noacc.id;
    await sys((tx) => tx.execute(sql`update partners set status = 'active' where id = ${noacc.id}`));
    const before = notes.length;
    const n1 = await newClinic('Anonima', 'dono@anonima.com.br');
    await started(n1, 'SEMCONTA', { userId: null });
    const n2 = await newClinic('Fantasma', 'dono@fantasma.com.br');
    await started(n2, 'SEMCONTA', { userId: newId() });
    expect((await attributionsOf(n1))[0]).toMatchObject({ status: 'active' });
    expect((await attributionsOf(n2))[0]).toMatchObject({ status: 'active' });
    expect(notes.length).toBe(before);
    ids.n1org = n1.orgId;
    Object.assign(ids, { n1sub: n1.subscriptionId, n1owner: n1.ownerId });
  });
});

describe('accrual edge cases and reversals', () => {
  const clinic = (k: 'z1' | 'a1' | 'n1'): Clinic => ({ orgId: ids[`${k}org`], subscriptionId: ids[`${k}sub`], ownerId: ids[`${k}owner`], ownerEmail: '' });

  it('accrues on later invoices, never for clinics nobody referred, deleted or suspended partners', async () => {
    const z1 = clinic('z1');
    await paid(z1, newId(), 29_900, 2);
    expect(await balanceOf(ids.bia)).toMatchObject({ availableCents: 2_990, earnedCents: 2_990 });
    const nobody = await newClinic('Ninguem', 'dono@ninguem.com.br');
    await paid(nobody, newId(), 29_900, 1);
    // Paula holds Aurora (moved after the window); deleted, she earns nothing; restored, she does.
    const a1 = clinic('a1');
    await call(h, 'platform.partner.delete', { partnerId: ids.paula, reason: 'revisão do contrato' }, { session: founder });
    await paid(a1, newId(), 50_000, 1, 'EUR');
    await call(h, 'platform.partner.restore', { partnerId: ids.paula }, { session: founder });
    expect(await balanceOf(ids.paula, 'EUR')).toBeNull();
    await call(h, 'platform.partner.set_status', { partnerId: ids.bia, status: 'suspended', reason: 'auditoria de fraude' }, { session: founder });
    await paid(z1, newId(), 29_900, 3);
    expect(await balanceOf(ids.bia)).toMatchObject({ earnedCents: 2_990 });
    await call(h, 'platform.partner.set_status', { partnerId: ids.bia, status: 'active', reason: 'auditoria concluída' }, { session: founder });
  });

  it('a one-off rule pays once; an archived own rule falls back to the default', async () => {
    await call(h, 'platform.partner.update', { partnerId: ids.noacc, commissionRuleId: ids.ruleOnce }, { session: founder });
    const n1 = clinic('n1');
    await paid(n1, newId(), 29_900, 1);
    await paid(n1, newId(), 29_900, 2);
    expect(await balanceOf(ids.noacc)).toMatchObject({ earnedCents: 1_000 });
    await sys((tx) => tx.execute(sql`update commission_rules set status = 'archived' where id = ${ids.ruleOnce}`));
    const d = await call<Detail>(h, 'platform.partner.get', { partnerId: ids.noacc }, { session: founder });
    expect(d.rule!.name).toBe('Padrão');
    await paid(n1, newId(), 29_900, 3);
    expect(await balanceOf(ids.noacc)).toMatchObject({ earnedCents: 1_000 + 2_990 });
    await sys((tx) => tx.execute(sql`update commission_rules set status = 'active' where id = ${ids.ruleOnce}`));
  });

  it('reverses refunds proportionally, once per refund, never more than was earned', async () => {
    const z1 = clinic('z1');
    const invoice = newId();
    await paid(z1, invoice, 20_000, 4);
    expect(await balanceOf(ids.bia)).toMatchObject({ earnedCents: 2_990 + 2_000 });
    const at = h.services.now();
    // The same refund delivered twice takes back a quarter once.
    await refunded(z1, invoice, 5_000, at);
    await refunded(z1, invoice, 5_000, at);
    expect(await balanceOf(ids.bia)).toMatchObject({ earnedCents: 2_990 + 1_500 });
    // The rest, then a refund beyond the invoice: nothing more to take.
    await refunded(z1, invoice, 15_000, new Date(at.getTime() + 1_000));
    await refunded(z1, invoice, 15_000, new Date(at.getTime() + 2_000));
    expect(await balanceOf(ids.bia)).toMatchObject({ earnedCents: 2_990 });
    // A refund long after the commission matured lands when it happens.
    const late = newId();
    await paid(z1, late, 10_000, 5);
    const when = new Date(h.services.now().getTime() + 60 * DAY);
    await refunded(z1, late, 10_000, when);
    const ledger = await call<{ items: { kind: string; amountCents: number; availableAt: string }[]; nextCursor: string | null }>(h, 'platform.commission.ledger', { partnerId: ids.bia, limit: 1 }, { session: founder });
    expect(ledger.items[0]).toMatchObject({ kind: 'reversal', amountCents: -1_000, availableAt: when.toISOString() });
    const page2 = await call<{ items: { kind: string }[] }>(h, 'platform.commission.ledger', { partnerId: ids.bia, limit: 1, cursor: ledger.nextCursor! }, { session: founder });
    expect(page2.items[0]!.kind).toBe('accrual');
  });
});

describe('payouts: Pix, Stripe connected accounts, approval and settlement', () => {
  it('refuses payouts for suspended partners, partners without an account, empty currencies and missing payout methods', async () => {
    await stepUp(h, founder);
    await call(h, 'platform.partner.set_status', { partnerId: ids.bia, status: 'suspended', reason: 'auditoria de fraude' }, { session: founder });
    await expectCode(call(h, 'platform.payout.create', { partnerId: ids.bia, currency: 'BRL' }, { session: founder }), 'invalid_state');
    await call(h, 'platform.partner.set_status', { partnerId: ids.bia, status: 'active', reason: 'auditoria concluída' }, { session: founder });
    await expectCode(call(h, 'platform.payout.create', { partnerId: ids.noacc, currency: 'BRL' }, { session: founder }), 'invalid_state');
    const usd = await expectCode(call(h, 'partner.portal.request_payout', { currency: 'USD' }, { session: bia }), 'invalid_state');
    expect(usd.details).toMatchObject({ reason: 'payout_amount', availableCents: 0, minimumCents: 5_000 });
    // Bia has money but no Pix key yet.
    const none = await expectCode(call(h, 'partner.portal.request_payout', { currency: 'BRL' }, { session: bia }), 'invalid_state');
    expect(none.details).toMatchObject({ reason: 'no_payout_method' });
    expect((await call<Portal>(h, 'partner.portal.get', {}, { session: paula })).minPayoutCents).toBe(5_000);
  });

  it('the portal keeps tax data and the Pix key (re-authenticated); the key can be removed', async () => {
    await stepUp(h, bia);
    await expectCode(call(h, 'partner.portal.update_tax', { legalName: 'Bia Santos', taxId: { type: 'br.cpf', value: '52998224725' }, pixKey: { type: 'cnpj', key: '123' } }, { session: bia }), 'validation_failed');
    const withKey = await call<Portal>(h, 'partner.portal.update_tax', { legalName: 'Bia Santos', taxId: { type: 'br.cpf', value: '52998224725' }, pixKey: { type: 'phone', key: '+55 11 98888 7777' } }, { session: bia });
    expect(withKey).toMatchObject({ payoutMethod: 'pix', tax: { pixKeyType: 'phone', pixKeyHint: 'phone •••7777' } });
    const kept = await call<Portal>(h, 'partner.portal.update_tax', { legalName: 'Bia S. Santos', taxId: { type: 'br.cpf', value: '52998224725' } }, { session: bia });
    expect(kept.tax.pixKeyHint).toBe('phone •••7777');
    const removed = await call<Portal>(h, 'partner.portal.update_tax', { legalName: 'Bia S. Santos', taxId: { type: 'br.cpf', value: '52998224725' }, pixKey: null }, { session: bia });
    expect(removed).toMatchObject({ payoutMethod: 'none', tax: { pixKeyHint: null } });
    await call(h, 'partner.portal.update_tax', { legalName: 'Bia S. Santos', taxId: { type: 'br.cpf', value: '52998224725' }, pixKey: { type: 'random', key: '123e4567-e89b-12d3-a456-426614174000' } }, { session: bia });
  });

  it('connects a Stripe account for partners abroad; pays only once Stripe enables payouts', async () => {
    // Argentina has no payout provider yet: no account to connect, no way to pay.
    const ar = await createPartner({ kind: 'affiliate', displayName: 'Lucía Gómez', email: 'lucia@lucia.ar', countryCode: 'AR', invite: false });
    await call(h, 'platform.commission.adjust', { partnerId: ar.id, amountCents: 50_000, currency: 'ARS', reason: 'acordo inicial' }, { session: founder });
    const lucia = await signIn(h, 'lucia@lucia.ar');
    await stepUp(h, lucia);
    await expectCode(call(h, 'partner.portal.connect_payout_account', {}, { session: lucia }), 'provider_unavailable');
    expect((await expectCode(call(h, 'partner.portal.request_payout', { currency: 'ARS' }, { session: lucia }), 'invalid_state')).details).toMatchObject({ reason: 'no_payout_method' });
    await stepUp(h, paula);
    const first = await call<{ url: string }>(h, 'partner.portal.connect_payout_account', {}, { session: paula });
    expect(first.url).toMatch(/^https:\/\/connect\.stripe\.com\//);
    const again = await call<{ url: string }>(h, 'partner.portal.connect_payout_account', {}, { session: paula });
    expect(again.url).toMatch(/^https:\/\/connect\.stripe\.com\//);
    expect(decodeURIComponent(fake.last('POST', /v1\/accounts$/)!.body!.replace(/\+/g, ' '))).toContain('Paula Reis');
    // Pedro (Portugal) has a legal name: the account is opened in it.
    await createPartner({ kind: 'affiliate', displayName: 'Pedro Lima', email: 'pedro@pedro.pt', countryCode: 'PT', invite: false });
    await sys((tx) => tx.execute(sql`update partners set legal_name = 'Pedro Lima Unipessoal' where display_name = 'Pedro Lima'`));
    const pedro = await signIn(h, 'pedro@pedro.pt');
    await stepUp(h, pedro);
    await call(h, 'partner.portal.connect_payout_account', {}, { session: pedro });
    expect(decodeURIComponent(fake.last('POST', /v1\/accounts$/)!.body!.replace(/\+/g, ' '))).toContain('Pedro Lima Unipessoal');

    await stepUp(h, founder);
    await call(h, 'platform.commission.adjust', { partnerId: ids.paula, amountCents: 30_000, currency: 'EUR', reason: 'acordo de distribuição', idempotencyKey: 'paula-eur-1' }, { session: founder });
    await call(h, 'platform.commission.adjust', { partnerId: ids.paula, amountCents: 30_000, currency: 'EUR', reason: 'acordo de distribuição', idempotencyKey: 'paula-eur-1' }, { session: founder });
    expect(await balanceOf(ids.paula, 'EUR')).toMatchObject({ availableCents: 30_000 });
    // Onboarding, then enabled without payouts, then without the account reference: still no method.
    const noMethod = async () => expect((await expectCode(call(h, 'partner.portal.request_payout', { currency: 'EUR', amountCents: 10_000 }, { session: paula }), 'invalid_state')).details).toMatchObject({ reason: 'no_payout_method' });
    await noMethod();
    const acc = `(select payout_account_id from partners where id = '${ids.paula}')`;
    await sys((tx) => tx.execute(sql.raw(`update payment_accounts set status = 'active', payouts_enabled = false where id = ${acc}`)));
    await noMethod();
    await sys((tx) => tx.execute(sql.raw(`update payment_accounts set payouts_enabled = true, provider_account_ref = null where id = ${acc}`)));
    await noMethod();
    await sys((tx) => tx.execute(sql.raw(`update payment_accounts set provider_account_ref = 'acct_paula' where id = ${acc}`)));
    const portal = await call<Portal>(h, 'partner.portal.get', {}, { session: paula });
    expect(portal).toMatchObject({ payoutMethod: 'stripe', payoutAccount: { status: 'active', payoutsEnabled: true } });
    expect((await call<Detail>(h, 'platform.partner.get', { partnerId: ids.paula }, { session: founder })).payoutMethod).toBe('stripe');

    const { payoutId } = await call<{ payoutId: string }>(h, 'partner.portal.request_payout', { currency: 'EUR', amountCents: 10_000 }, { session: paula });
    expect(await payoutRow(payoutId)).toMatchObject({ provider: 'stripe', method: 'connected_account', destinationHint: 'Stripe _paula' });
    expect(await sendPartnerPayout(h.services, payoutId)).toBe('skipped');
    await stepUp(h, founder);
    await call(h, 'platform.payout.approve', { payoutId }, { session: founder });
    expect(fake.last('POST', /v1\/transfers$/)!.body).toContain('destination=acct_paula');
    expect(notes.find((n) => n.kind === 'payout.paid' && n.link === `/parceiro/repasses?repasse=${payoutId}`)).toBeTruthy();
  });

  it('nobody approves a payout to themselves', async () => {
    const me = await createPartner({ kind: 'affiliate', displayName: 'Founder Afiliado', email: 'founder@example.com', invite: false });
    await call(h, 'platform.commission.adjust', { partnerId: me.id, amountCents: 9_000, currency: 'BRL', reason: 'teste de aprovação' }, { session: founder });
    await stepUp(h, founder);
    await call(h, 'partner.portal.update_tax', { legalName: 'Patrick Founder', taxId: { type: 'br.cpf', value: '11144477735' }, pixKey: { type: 'cpf', key: '111.444.777-35' } }, { session: founder });
    const { payoutId } = await call<{ payoutId: string }>(h, 'platform.payout.create', { partnerId: me.id, currency: 'BRL' }, { session: founder });
    await expectCode(call(h, 'platform.payout.approve', { payoutId }, { session: founder }), 'cannot_grant_self');
    await expectCode(call(h, 'platform.partner.delete', { partnerId: me.id, reason: 'teste encerrado' }, { session: founder }), 'conflict');
    await call(h, 'platform.payout.reject', { payoutId, reason: 'teste encerrado' }, { session: founder });
    await expectCode(call(h, 'platform.payout.approve', { payoutId: newId() }, { session: founder }), 'not_found');
    await expectCode(call(h, 'platform.payout.get', { payoutId: newId() }, { session: founder }), 'not_found');
  });

  it('maintenance resends approved payouts left behind and settles what providers finished', async () => {
    // An approved payout that was never sent, and one that has nowhere to go.
    const { payoutId: left } = await call<{ payoutId: string }>(h, 'partner.portal.request_payout', { currency: 'EUR', amountCents: 10_000 }, { session: paula });
    await sys((tx) => tx.execute(sql`update payment_payouts set status = 'approved' where id = ${left}`));
    const lost = await insertPayout({ userId: bia.userId, status: 'approved', amountCents: 1_000 });
    // Finished at the provider: paid without a hint, canceled without a reason, and payouts to people who are not partners.
    const paidNoHint = await insertPayout({ userId: bia.userId, status: 'paid', amountCents: 500 });
    const canceled = await insertPayout({ userId: bia.userId, status: 'canceled', amountCents: 700 });
    const stranger = await insertPayout({ userId: ids.z1owner, status: 'failed', amountCents: 800, failureReason: 'conta encerrada' });
    const strangerPaid = await insertPayout({ userId: ids.z1owner, status: 'paid', amountCents: 900, hint: 'Pix ••• 12' });
    h.advance(3 * 60_000);
    const before = (await balanceOf(ids.bia))!.availableCents;
    const m = await partnersMaintenance(h.services);
    expect(m.sent).toBe(1);
    expect(await payoutRow(left)).toMatchObject({ status: 'paid', provider: 'stripe' });
    expect(await payoutRow(lost)).toMatchObject({ status: 'approved' });
    expect(notes.find((n) => n.kind === 'payout.paid' && n.link.endsWith(paidNoHint))!.body['pt-BR']).toContain('sua conta');
    expect(notes.find((n) => n.kind === 'payout.failed' && n.link.endsWith(canceled))).toBeTruthy();
    expect(notes.some((n) => n.link.endsWith(stranger) || n.link.endsWith(strangerPaid))).toBe(false);
    expect((await balanceOf(ids.bia))!.availableCents).toBe(before + 700);

    // The Founder's lists show payouts to non-partners without a partner.
    const one = await call<{ partnerId: string | null; balances: unknown[] }>(h, 'platform.payout.get', { payoutId: stranger }, { session: founder });
    expect(one).toMatchObject({ partnerId: null, balances: [] });
    const failed = await call<{ items: { id: string; partnerName: string | null }[] }>(h, 'platform.payout.list', { status: 'failed' }, { session: founder });
    expect(failed.items.find((p) => p.id === stranger)!.partnerName).toBeNull();
    const page1 = await call<{ items: { id: string }[]; nextCursor: string | null }>(h, 'platform.payout.list', { limit: 2 }, { session: founder });
    const page2 = await call<{ items: { id: string }[] }>(h, 'platform.payout.list', { limit: 2, cursor: page1.nextCursor! }, { session: founder });
    expect(page2.items.map((p) => p.id)).not.toContain(page1.items[0]!.id);
  });
});

describe('public referral clicks', () => {
  it('counts people, not bots; tolerates missing or broken referrers and unknown addresses', async () => {
    const count = async () => (await call<Detail>(h, 'platform.partner.get', { partnerId: ids.bia }, { session: founder })).links.find((l) => l.code === 'BIA') as unknown as { clicks: number };
    // Reactivating a partner leaves the links paused by the suspension until the Founder resumes them.
    await expectCode(call(h, 'public.referral.resolve', { code: 'BIA' }), 'not_found');
    const link = (await call<Detail>(h, 'platform.partner.get', { partnerId: ids.bia }, { session: founder })).links.find((l) => l.code === 'BIA')!;
    expect(link.status).toBe('paused');
    await call(h, 'platform.partner.link_update', { linkId: link.id, status: 'active' }, { session: founder });
    const start = (await count()).clicks;
    await publicCall('public.referral.click', { code: 'BIA' }, { ip: null, userAgent: 'Mozilla/5.0 (iPhone) Mobile' });
    await publicCall('public.referral.click', { code: 'BIA', referrer: 'not a url' }, { ip: '10.1.1.1', userAgent: 'Mozilla/5.0 (Macintosh)' });
    await publicCall('public.referral.click', { code: 'BIA' }, { ip: '10.1.1.2', userAgent: 'Googlebot/2.1' });
    expect((await count()).clicks).toBe(start + 2);
    const rows = await sys((tx) => tx.execute<{ ip: Buffer | null; host: string | null; visitor: Buffer | null }>(sql`select ip_hash as ip, referrer_host as host, visitor_hash as visitor from partner_link_clicks order by occurred_at desc, id desc limit 2`));
    expect(rows.rows.map((r) => [r.ip === null, r.host, r.visitor])).toEqual(
      expect.arrayContaining([
        [true, null, null],
        [false, null, null],
      ]),
    );
  });
});

describe('permissions', () => {
  it('the console is the platform’s; the portal acts only on the caller’s own record', async () => {
    const owner = await signIn(h, 'dono@zero.com.br');
    for (const [id, input] of [
      ['platform.partner.overview', {}],
      ['platform.partner.create', { kind: 'affiliate', displayName: 'Xis', email: 'x@y.com' }],
      ['platform.commission.rule_list', {}],
      ['platform.commission.adjust', { partnerId: ids.bia, amountCents: 1, currency: 'BRL', reason: 'tentativa' }],
      ['platform.payout.list', {}],
      ['platform.payout.create', { partnerId: ids.bia, currency: 'BRL' }],
    ] as const) {
      await expectCode(call(h, id, input, { session: owner }), 'permission_denied');
    }
    await expectCode(call(h, 'partner.portal.ledger', {}, { session: owner }), 'not_found');
    // Bia's portal only ever shows Bia.
    const mine = await call<Portal>(h, 'partner.portal.get', {}, { session: bia });
    expect(mine.id).toBe(ids.bia);
  });
});
