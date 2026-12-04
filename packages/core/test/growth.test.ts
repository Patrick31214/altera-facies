import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grants, newId, withContext } from '@af/db';
import {
  bindNetworkNotifier,
  billingHooks,
  purgeUnconfirmed,
  rollupAnalytics,
  scanQueues,
  remindDemos,
  type NetworkNotification,
} from '../src/index';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, makeUser, signIn, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let agent: Session;
let agentUserId: string;
let managerUserId: string;
const notes: NetworkNotification[] = [];
const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);

const tokenFrom = (text: string, kind: 'confirmar' | 'descadastrar') => new RegExp(`/${kind}\\?token=([\\w-]+)`).exec(text)![1]!;
const join = (email: string, extra: Record<string, unknown> = {}) =>
  callOut<{ status: string }>('public.waitlist.join', { email, name: 'Dra. Teste', countryCode: 'BR', locale: 'pt-BR', profession: 'Dentista', consent: { privacy: true, marketing: true, version: '2026-11' }, ...extra });
/** The action's output without the harness's effects field. */
async function callOut<T>(id: string, input: unknown, opts: Parameters<typeof call>[3] = {}): Promise<T> {
  const { __effects: _e, ...rest } = await call<T & Record<string, unknown>>(h, id, input, opts);
  return rest as T;
}
const lastMailTo = (email: string) => [...h.mailer.sent].reverse().find((m) => m.to === email)!;

async function grant(userId: string, key: string) {
  await sys((tx) => tx.insert(grants).values({ id: newId(), userId, permissionKey: key, scopeType: 'platform', grantedBy: founder.userId }));
  h.services.permissions.invalidate(userId);
}

beforeAll(async () => {
  h = await createHarness('growth');
  bindNetworkNotifier((_tx, _s, n) => {
    notes.push(n);
    return Promise.resolve();
  });
  founder = await makeFounder(h);
  agentUserId = await makeUser(h, 'agente@altera.local', 'Lucas Agente');
  managerUserId = await makeUser(h, 'gerente@altera.local', 'Gina Gerente');
  await grant(agentUserId, 'sales.lead.work');
  agent = await signIn(h, 'agente@altera.local');
});
afterAll(() => h.close());

describe('pre-launch site content', () => {
  it('serves the built-in content, then the Founder’s published version, with language fallback', async () => {
    const def = await call<{ available: boolean; locale: string; content: { hero: { title: string }; referral: { body: string; bonusPositions: number }; countdown: { waitlistCount: number }; founderOffer: string | null } }>(h, 'public.site.get', { country: 'BR', locale: 'pt-BR' });
    expect(def).toMatchObject({ available: true, locale: 'pt-BR', content: { hero: { title: 'O rosto, em todas as camadas.' }, referral: { bonusPositions: 3, body: '+3 posições por indicação confirmada' }, founderOffer: null } });
    const got = await call<{ defaults: Record<string, unknown>; draft: unknown }>(h, 'platform.site.content_get', { countryCode: 'BR', locale: 'pt-BR' }, { session: founder });
    expect(got.draft).toBeNull();
    const content = { ...got.defaults, hero: { ...(got.defaults.hero as object), title: 'Seu rosto em 3D.' }, founderOffer: 'Plano Fundador: condições especiais' };
    const draft = await call<{ id: string; version: number; status: string }>(h, 'platform.site.content_save', { countryCode: 'BR', locale: 'pt-BR', content, launchAt: '2027-03-01T12:00:00Z' }, { session: founder });
    expect(draft).toMatchObject({ version: 1, status: 'draft' });
    // Still the built-in content until published.
    expect((await call<{ content: { hero: { title: string } } }>(h, 'public.site.get', { country: 'BR', locale: 'pt-BR' })).content.hero.title).toBe('O rosto, em todas as camadas.');
    const pub = await call<{ status: string }>(h, 'platform.site.content_publish', { countryCode: 'BR', locale: 'pt-BR' }, { session: founder });
    expect(pub.status).toBe('published');
    const live = await call<{ content: { hero: { title: string }; founderOffer: string; countdown: { launchAt: string } } }>(h, 'public.site.get', { country: 'BR', locale: 'pt-BR' });
    expect(live.content).toMatchObject({ hero: { title: 'Seu rosto em 3D.' }, founderOffer: 'Plano Fundador: condições especiais', countdown: { launchAt: '2027-03-01T12:00:00.000Z' } });
    // English for Brazil falls back to Brazil's default language (published pt-BR).
    expect((await call<{ locale: string; content: { hero: { title: string } } }>(h, 'public.site.get', { country: 'BR', locale: 'en' })).locale).toBe('pt-BR');
    // A country with nothing published gets the built-in content of the language asked.
    const pt = await call<{ available: boolean; content: { hero: { title: string } } }>(h, 'public.site.get', { country: 'PT', locale: 'en' });
    expect(pt).toMatchObject({ available: false, content: { hero: { title: 'The face, in every layer.' } } });
    // A second edit is a new version; republishing archives the previous one.
    await call(h, 'platform.site.content_save', { countryCode: 'BR', locale: 'pt-BR', content: { ...content, hero: { ...content.hero, title: 'V2' } } }, { session: founder });
    const v2 = await call<{ version: number }>(h, 'platform.site.content_publish', { countryCode: 'BR', locale: 'pt-BR' }, { session: founder });
    expect(v2.version).toBe(2);
    const hist = await call<{ history: { version: number; status: string }[] }>(h, 'platform.site.content_get', { countryCode: 'BR', locale: 'pt-BR' }, { session: founder });
    expect(hist.history.map((v) => `${v.version}:${v.status}`)).toEqual(['2:published', '1:archived']);
    await expectCode(call(h, 'platform.site.content_save', { countryCode: 'BR', locale: 'pt-BR', content: { ...content, hero: { ...content.hero, filmUrl: 'javascript:alert(1)' } } }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.site.content_get', { countryCode: 'BR', locale: 'pt-BR' }, { session: agent }), 'permission_denied');
  });
});

describe('waitlist: double opt-in, consent, referrals, privacy', () => {
  let a: { referralCode: string };
  it('answers the same whatever happens (no enumeration) and confirms by e-mail', async () => {
    expect(await join('ana@example.com', { utm: { source: 'instagram', campaign: 'lancamento' } })).toEqual({ status: 'pending_confirmation' });
    const mail = lastMailTo('ana@example.com');
    expect(mail.kind).toBe('waitlist');
    expect(mail.text).toContain('http://localhost:3001/pt-br/confirmar?token=');
    // Same e-mail again: same answer, no second mail within 10 minutes.
    const before = h.mailer.sent.length;
    expect(await join('ANA@example.com')).toEqual({ status: 'pending_confirmation' });
    expect(h.mailer.sent.length).toBe(before);
    // Honeypot: same answer, nothing stored, nothing sent.
    expect(await join('bot@example.com', { website: 'http://spam' })).toEqual({ status: 'pending_confirmation' });
    expect(h.mailer.sent.some((m) => m.to === 'bot@example.com')).toBe(false);
    await expectCode(join('not-an-email'), 'validation_failed');
    await expectCode(join('x@example.com', { consent: { privacy: false, marketing: false, version: 'v' } }), 'validation_failed');
    await expectCode(call(h, 'public.waitlist.confirm', { token: 'x'.repeat(43) }), 'token_invalid');
    a = await call<{ position: number; referralCode: string; referralUrl: string; total: number }>(h, 'public.waitlist.confirm', { token: tokenFrom(mail.text, 'confirmar') });
    expect(a).toMatchObject({ position: 1, total: 1, referralUrl: expect.stringMatching(/^http:\/\/localhost:3001\/pt-br\?ref=[A-Z0-9]{8}$/) as string });
    // Confirming twice is harmless.
    expect((await call<{ position: number }>(h, 'public.waitlist.confirm', { token: tokenFrom(mail.text, 'confirmar') })).position).toBe(1);
    const consents = await sys((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from consent_records where purpose in ('privacy', 'marketing') and granted`));
    expect(consents.rows[0]!.n).toBeGreaterThanOrEqual(2);
  });

  it('moves referrers up by the configured bonus for confirmed referrals only', async () => {
    await join('bia@example.com');
    const b = await call<{ position: number; referralCode: string }>(h, 'public.waitlist.confirm', { token: tokenFrom(lastMailTo('bia@example.com').text, 'confirmar') });
    expect(b.position).toBe(2);
    await join('caio@example.com', { referralCode: b.referralCode });
    // Not confirmed yet: no bonus.
    expect((await call<{ position: number; referrals: number }>(h, 'public.waitlist.status', { code: b.referralCode })).referrals).toBe(0);
    await call(h, 'public.waitlist.confirm', { token: tokenFrom(lastMailTo('caio@example.com').text, 'confirmar') });
    expect(await callOut('public.waitlist.status', { code: b.referralCode })).toEqual({ position: 1, referrals: 1, total: 3 });
    expect((await call<{ position: number }>(h, 'public.waitlist.status', { code: a.referralCode })).position).toBe(2);
    // The Founder lowers the bonus: everyone is re-scored.
    await call(h, 'platform.site.settings_update', { referralBonusPositions: 0, confirmReminderHours: 48, maxReminders: 1, purgeUnconfirmedDays: 30, consentVersion: '2026-11' }, { session: founder });
    expect((await call<{ position: number }>(h, 'public.waitlist.status', { code: b.referralCode })).position).toBe(2);
    await call(h, 'platform.site.settings_update', { referralBonusPositions: 3, confirmReminderHours: 48, maxReminders: 1, purgeUnconfirmedDays: 30, consentVersion: '2026-11' }, { session: founder });
    await expectCode(call(h, 'public.waitlist.status', { code: 'ZZZZZZZZ' }), 'not_found');
  });

  it('feeds confirmed entries into the lead pipeline', async () => {
    const leads = await call<{ items: { source: string; name: string }[] }>(h, 'sales.lead.list', {}, { session: founder });
    expect(leads.items.map((l) => l.source).sort()).toEqual(['referral', 'waitlist', 'waitlist']);
  });

  it('unsubscribing withdraws consent and erases the personal data (counts stay)', async () => {
    await join('davi@example.com');
    const mail = lastMailTo('davi@example.com');
    await call(h, 'public.waitlist.confirm', { token: tokenFrom(mail.text, 'confirmar') });
    await call(h, 'public.waitlist.unsubscribe', { token: tokenFrom(mail.text, 'descadastrar') });
    const row = await sys((tx) => tx.execute<{ status: string; email_ciphertext: string | null; deleted_at: Date | null }>(sql`select status, email_ciphertext, deleted_at from waitlist_entries where referral_code is not null order by created_at desc limit 1`));
    expect(row.rows[0]).toMatchObject({ status: 'erased', email_ciphertext: null });
    expect(row.rows[0]!.deleted_at).not.toBeNull();
    const withdrawn = await sys((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from consent_records where not granted and source = 'email_link'`));
    expect(withdrawn.rows[0]!.n).toBe(2);
    await expectCode(call(h, 'public.waitlist.unsubscribe', { token: 'y'.repeat(43) }), 'token_invalid');
    // The same e-mail can join again later (a new, separate entry).
    expect(await join('davi@example.com')).toEqual({ status: 'pending_confirmation' });
  });

  it('lists, exports (step-up, audited, formula-safe) and erases entries', async () => {
    const list = await call<{ items: { email: string | null; status: string; utmSource: string | null; marketingConsent: boolean }[]; totals: Record<string, number> }>(h, 'platform.waitlist.list', { countryCode: 'BR', status: 'confirmed' }, { session: founder });
    expect(list.items.find((i) => i.email === 'ana@example.com')).toMatchObject({ utmSource: 'instagram', marketingConsent: true });
    expect(list.totals.confirmed).toBe(3);
    const byEmail = await call<{ items: unknown[] }>(h, 'platform.waitlist.list', { email: 'BIA@example.com' }, { session: founder });
    expect(byEmail.items).toHaveLength(1);
    await join('=cmd@example.com', { name: '=HYPERLINK("x")' });
    h.advance(11 * 60_000);
    await expectCode(call(h, 'platform.waitlist.export', { reason: 'campanha de lançamento' }, { session: founder }), 'step_up_required');
    await stepUp(h, founder);
    const csv = await call<{ csv: string; rows: number }>(h, 'platform.waitlist.export', { reason: 'campanha de lançamento' }, { session: founder });
    expect(csv.csv.split('\n')[0]).toBe('created_at,confirmed_at,status,country,locale,name,email,phone,profession,clinic,referrals,marketing_consent,utm_source');
    expect(csv.csv).toContain(`"'=HYPERLINK(""x"")"`);
    const pendingId = (await call<{ items: { id: string; email: string }[] }>(h, 'platform.waitlist.list', { status: 'pending' }, { session: founder })).items[0]!.id;
    await call(h, 'platform.waitlist.erase', { entryId: pendingId, reason: 'pedido do titular' }, { session: founder });
    await expectCode(call(h, 'platform.waitlist.invite', { entryId: pendingId }, { session: founder }), 'not_found');
  });

  it('the invitation e-mail carries a working unsubscribe link and no dead link', async () => {
    await join('convite@example.com');
    await call(h, 'public.waitlist.confirm', { token: tokenFrom(lastMailTo('convite@example.com').text, 'confirmar') });
    const entry = (await call<{ items: { id: string; email: string }[] }>(h, 'platform.waitlist.list', { email: 'convite@example.com' }, { session: founder })).items[0]!;
    await call(h, 'platform.waitlist.invite', { entryId: entry.id }, { session: founder });
    const mail = lastMailTo('convite@example.com');
    expect(mail.text).toContain('http://localhost:3001/pt-br/descadastrar?token=');
    expect(mail.text).not.toMatch(/\/(sair|assinar)\b/);
    await call(h, 'public.waitlist.unsubscribe', { token: tokenFrom(mail.text, 'descadastrar') });
  });

  it('purges personal data of entries never confirmed', async () => {
    await join('esquecido@example.com');
    const n = await sys((tx) => purgeUnconfirmed(tx, new Date(Date.now() + 86_400_000), new Date()));
    expect(n).toBeGreaterThanOrEqual(1);
  });
});

describe('first-party analytics', () => {
  it('stores anonymous events only and rolls them up per day', async () => {
    const ev = { path: '/pt-br?ref=ABC&email=x@y.z', country: 'BR', locale: 'pt-BR', sessionId: 'sess-1234', utm: { source: 'instagram' }, referrer: 'https://l.instagram.com/?u=secret' };
    await call(h, 'public.analytics.collect', { events: [{ ...ev, type: 'pageview' }, { ...ev, type: 'form_submit' }] });
    await expectCode(call(h, 'public.analytics.collect', { events: [] }), 'validation_failed');
    const raw = await sys((tx) => tx.execute<{ path: string; referrer_host: string }>(sql`select path, referrer_host from site_events`));
    expect(raw.rows[0]).toEqual({ path: '/pt-br', referrer_host: 'l.instagram.com' });
    await sys((tx) => rollupAnalytics(tx, new Date()));
    const a = await call<{ totals: { pageviews: number; formSubmits: number; visitors: number; confirmed: number }; bySource: { source: string }[] }>(h, 'platform.site.analytics', { days: 7 }, { session: founder });
    expect(a.totals).toMatchObject({ pageviews: 1, formSubmits: 1, visitors: 1 });
    expect(a.totals.confirmed).toBeGreaterThanOrEqual(3);
    expect(a.bySource[0]!.source).toBe('instagram');
  });
});

describe('sales pipeline, agents and commissions', () => {
  let leadId: string;
  let agentId: string;

  it('registers agents and a hierarchy without cycles', async () => {
    const mgr = await call<{ id: string }>(h, 'sales.agent.upsert', { userId: managerUserId, kind: 'employee', level: 'manager', commissionBp: 0, commissionMonths: 0 }, { session: founder });
    expect(mgr.id).toBeTruthy();
    const a = await call<{ id: string; commissionBp: number; managerName: string }>(h, 'sales.agent.upsert', { userId: agentUserId, kind: 'autonomous', countries: ['BR'], region: 'São Paulo', commissionBp: 1500, commissionMonths: 12, managerUserId }, { session: founder });
    expect(a).toMatchObject({ commissionBp: 1500, managerName: 'Gina Gerente' });
    agentId = a.id;
    await expectCode(call(h, 'sales.agent.upsert', { userId: managerUserId, kind: 'employee', level: 'manager', commissionBp: 0, commissionMonths: 0, managerUserId: agentUserId }, { session: founder }), 'validation_failed');
    const list = await call<{ items: { name: string; mfaEnabled: boolean }[] }>(h, 'sales.agent.list', { countryCode: 'BR' }, { session: founder });
    expect(list.items.map((i) => i.name)).toEqual(['Gina Gerente', 'Lucas Agente']);
  });

  it('agents see and work only their own leads', async () => {
    notes.length = 0;
    const lead = await call<{ id: string; ownerUserId: string }>(h, 'sales.lead.create', { name: 'Dra. Helena', email: 'helena@clinica.com.br', phone: '(11) 98888-7777', clinicName: 'Clínica Helena', countryCode: 'BR', ownerUserId: agentUserId }, { session: founder });
    leadId = lead.id;
    expect(lead.ownerUserId).toBe(agentUserId);
    expect(notes.find((n) => n.kind === 'lead.assigned')).toMatchObject({ userIds: [agentUserId], link: `/founder/agentes/leads/${lead.id}` });
    const mine = await call<{ items: { id: string }[] }>(h, 'sales.lead.list', {}, { session: agent });
    expect(mine.items.map((l) => l.id)).toEqual([lead.id]);
    const other = await call<{ id: string }>(h, 'sales.lead.create', { name: 'Outra', countryCode: 'BR', ownerUserId: null }, { session: founder });
    await expectCode(call(h, 'sales.lead.get', { leadId: other.id }, { session: agent }), 'not_found');
    await expectCode(call(h, 'sales.lead.assign', { leadId: other.id, ownerUserId: agentUserId }, { session: agent }), 'permission_denied');
    await expectCode(call(h, 'sales.lead.create', { name: 'Dup', email: 'helena@clinica.com.br', countryCode: 'BR' }, { session: agent }), 'already_exists');
    await expectCode(call(h, 'sales.lead.set_stage', { leadId, stage: 'demo_scheduled' }, { session: agent }), 'validation_failed');
    await call(h, 'sales.lead.add_activity', { leadId, kind: 'call', body: 'Primeiro contato' }, { session: agent });
    const demo = await call<{ stage: string }>(h, 'sales.lead.set_stage', { leadId, stage: 'demo_scheduled', demoAt: new Date(Date.now() + 20 * 3_600_000).toISOString() }, { session: agent });
    expect(demo.stage).toBe('demo_scheduled');
    expect(await remindDemos(h.services)).toBe(1);
    await call(h, 'sales.lead.set_stage', { leadId, stage: 'demo_done' }, { session: agent });
    const detail = await call<{ lead: { stage: string; phone: string }; activities: { kind: string }[]; queue: { queue: string; status: string }[] }>(h, 'sales.lead.get', { leadId }, { session: agent });
    expect(detail.lead).toMatchObject({ stage: 'demo_done', phone: '+5511988887777' });
    expect(detail.activities.map((a) => a.kind)).toEqual(expect.arrayContaining(['call', 'stage_change', 'demo']));
    expect(detail.queue.find((q) => q.queue === 'demo_follow_up')?.status).toBe('open');
    expect(detail.queue.find((q) => q.queue === 'lead_contact')?.status).toBe('done');
    const imported = await call<{ created: number; skipped: number }>(h, 'sales.lead.import', { leads: [{ name: 'Imp 1', email: 'imp1@x.com', countryCode: 'PT' }, { name: 'Imp dup', email: 'helena@clinica.com.br', countryCode: 'BR' }] }, { session: founder });
    expect(imported).toMatchObject({ dryRun: false, created: 1, skipped: 1, duplicates: [1], errors: [] });
    // The preview checks every row exactly as the import would, and writes nothing.
    const countLeads = async () => (await sys((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from leads where deleted_at is null`))).rows[0]!.n;
    const before = await countLeads();
    const preview = await call<{ dryRun: boolean; created: number; skipped: number; duplicates: number[]; errors: { index: number; code: string; field: string | null; message: string | null }[] }>(
      h,
      'sales.lead.import',
      { dryRun: true, leads: [{ name: 'Nova Prévia', email: 'previa@x.com', countryCode: 'BR' }, { name: 'Imp 1 de novo', email: 'imp1@x.com', countryCode: 'PT' }, { name: 'Telefone ruim', phone: '12', countryCode: 'BR' }, { name: 'E-mail ruim', email: 'nao-e-email', countryCode: 'BR' }] },
      { session: founder },
    );
    expect(preview).toMatchObject({ dryRun: true, created: 1, skipped: 1, duplicates: [1] });
    expect(preview.errors).toEqual([
      { index: 2, code: 'validation_failed', field: 'phone', message: 'validation.phone' },
      { index: 3, code: 'validation_failed', field: 'email', message: 'validation.email' },
    ]);
    expect(await countLeads()).toBe(before);
    const audit = await sys((tx) => tx.execute<{ metadata: unknown }>(sql`select metadata from audit_events where action = 'sales.lead.import' order by occurred_at desc limit 1`));
    expect(audit.rows[0]!.metadata).toEqual({ dryRun: true, rows: 4, created: 1, skipped: 1, errors: 2 });
  });

  it('a trial converts on its first paid invoice and accrues the agent’s commission; refunds reverse it', async () => {
    const plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'pro', name: 'Pro', priceMonthlyCents: 49_900, priceAnnualCents: 499_000, trialDays: 14, status: 'active' }, { session: founder });
    await expectCode(call(h, 'sales.lead.start_trial', { leadId, organizationName: 'Clínica Helena', planId: plan.id }, { session: agent }), 'permission_denied');
    const trial = await call<{ lead: { stage: string }; organizationId: string; subscriptionId: string }>(h, 'sales.lead.start_trial', { leadId, organizationName: 'Clínica Helena', planId: plan.id }, { session: founder });
    expect(trial.lead.stage).toBe('trial');
    const invoiceId = newId();
    const paidAt = new Date();
    await sys((tx) => billingHooks.invoicePaid(tx, h.services, { invoiceId, organizationId: trial.organizationId, subscriptionId: trial.subscriptionId, planId: plan.id, amountCents: 49_900, currency: 'BRL', periodStart: paidAt, periodEnd: new Date(paidAt.getTime() + 30 * 86_400_000), paidAt, sequence: 1 }));
    // Same invoice again: no double commission.
    await sys((tx) => billingHooks.invoicePaid(tx, h.services, { invoiceId, organizationId: trial.organizationId, subscriptionId: trial.subscriptionId, planId: plan.id, amountCents: 49_900, currency: 'BRL', periodStart: paidAt, periodEnd: paidAt, paidAt, sequence: 1 }));
    const won = await call<{ lead: { stage: string; mrrCents: number } }>(h, 'sales.lead.get', { leadId }, { session: agent });
    expect(won.lead).toMatchObject({ stage: 'won', mrrCents: 49_900 });
    let me = await call<{ agent: { stats: { commission: { currency: string; accruedCents: number; availableCents: number }[] } } }>(h, 'sales.agent.me', {}, { session: agent });
    expect(me.agent.stats.commission).toEqual([{ currency: 'BRL', accruedCents: 7_485, availableCents: 7_485 }]);
    await sys((tx) => billingHooks.invoiceRefunded(tx, h.services, { invoiceId, organizationId: trial.organizationId, refundedCents: 24_950, currency: 'BRL', at: new Date() }));
    me = await call(h, 'sales.agent.me', {}, { session: agent });
    expect(me.agent.stats.commission[0]!.accruedCents).toBe(7_485 - 3_743);
    await expectCode(call(h, 'sales.lead.set_stage', { leadId, stage: 'lost', lostReason: 'price' }, { session: agent }), 'invalid_state');
    // No payout details yet: nowhere to pay.
    expect((await expectCode(call(h, 'sales.agent.payout_create', { agentId, currency: 'BRL', reason: 'comissões de novembro' }, { session: founder }), 'invalid_state')).details).toMatchObject({ reason: 'no_payout_method' });
    await stepUp(h, founder);
    await call(h, 'sales.agent.payout_details_set', { agentId, countryCode: 'BR', legalName: 'Lucas Agente', taxId: { type: 'br.cpf', value: '52998224725' }, pixKey: { type: 'cpf', key: '529.982.247-25' }, reason: 'cadastro inicial' }, { session: founder });
    const payout = await call<{ payoutId: string; amountCents: number; commissions: number }>(h, 'sales.agent.payout_create', { agentId, currency: 'BRL', reason: 'comissões de novembro' }, { session: founder });
    expect(payout).toMatchObject({ amountCents: 3_742, commissions: 2 });
    await expectCode(call(h, 'sales.agent.payout_create', { agentId, currency: 'BRL', reason: 'de novo' }, { session: founder }), 'invalid_state');
    const status = await sys((tx) => tx.execute<{ status: string; beneficiary_user_id: string; beneficiary_type: string }>(sql`select status, beneficiary_user_id, beneficiary_type from payment_payouts where id = ${payout.payoutId}`));
    expect(status.rows[0]).toEqual({ status: 'pending_approval', beneficiary_user_id: agentUserId, beneficiary_type: 'sales_agent' });
    const perf = await call<{ agents: { name: string; conversions: number; demos: number; mrr: { cents: number }[] }[] }>(h, 'sales.performance.get', { from: '2020-01-01', to: '2100-01-01' }, { session: founder });
    expect(perf.agents.find((a) => a.name === 'Lucas Agente')).toMatchObject({ conversions: 1, demos: 1, mrr: [{ cents: 49_900 }] });
  });

  it('marks a lead won when its person subscribes (subscription started)', async () => {
    const userId = await makeUser(h, 'helena2@clinica.com.br', 'Helena Dois');
    const l = await call<{ id: string }>(h, 'sales.lead.create', { name: 'Helena Dois', email: 'helena2@clinica.com.br', countryCode: 'BR' }, { session: founder });
    const org = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Clínica Dois', clinics: [{ name: 'Dois' }], owner: { email: 'helena2@clinica.com.br', displayName: 'Helena' } }, { session: founder });
    const plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'solo', name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, status: 'active' }, { session: founder });
    const sub = await call<{ id: string }>(h, 'platform.subscription.create', { organizationId: org.organizationId, planId: plan.id, billingCycle: 'monthly', startTrial: false }, { session: founder });
    await sys((tx) => billingHooks.subscriptionStarted(tx, h.services, { organizationId: org.organizationId, subscriptionId: sub.id, planId: plan.id, trial: false, referralCode: null, promoCode: null, userId, at: new Date() }));
    expect((await call<{ lead: { stage: string; mrrCents: number } }>(h, 'sales.lead.get', { leadId: l.id }, { session: founder })).lead).toMatchObject({ stage: 'won', mrrCents: 29_900 });
  });

  it('targets track the period', async () => {
    await call(h, 'sales.target.set', { agentId, periodStart: '2020-01-01', periodEnd: '2100-01-01', metric: 'conversions', target: 10 }, { session: founder });
    await expectCode(call(h, 'sales.target.set', { agentId, periodStart: '2020-01-01', periodEnd: '2100-01-01', metric: 'mrr_cents', target: 10 }, { session: founder }), 'validation_failed');
    const perf = await call<{ agents: { name: string; targets: { metric: string; target: number; actual: number }[] }[] }>(h, 'sales.performance.get', { from: '2020-01-01', to: '2100-01-01' }, { session: founder });
    expect(perf.agents.find((a) => a.name === 'Lucas Agente')!.targets).toEqual([{ metric: 'conversions', target: 10, actual: 2, currency: null }]);
  });
});

describe('work queues with SLAs', () => {
  it('warns, marks breaches and escalates to the manager (or the Founder)', async () => {
    notes.length = 0;
    const due = new Date(Date.now() + 30 * 60_000).toISOString();
    const item = await call<{ id: string }>(h, 'sales.queue.create', { title: 'Ligar para a Clínica Sol', assigneeUserId: agentUserId, dueAt: due }, { session: founder });
    let r = await scanQueues(h.services);
    expect(r.warned).toBeGreaterThanOrEqual(1);
    expect(notes.find((n) => n.kind === 'queue.warning')?.link).toBe(`/founder/agentes/filas?item=${item.id}`);
    h.advance(31 * 60_000);
    r = await scanQueues(h.services);
    expect(r.breached).toBeGreaterThanOrEqual(1);
    expect(notes.find((n) => n.kind === 'queue.escalated' && n.dedupeKey.endsWith(item.id))?.userIds).toEqual([managerUserId]);
    const mine = await call<{ items: { id: string; breached: boolean; escalatedToName: string }[]; summary: { breached: number } }>(h, 'sales.queue.list', { mine: true }, { session: agent });
    expect(mine.items.find((i) => i.id === item.id)).toMatchObject({ breached: true, escalatedToName: 'Gina Gerente' });
    await call(h, 'sales.queue.complete', { itemId: item.id }, { session: agent });
    await expectCode(call(h, 'sales.queue.complete', { itemId: item.id }, { session: agent }), 'invalid_state');
    const settings = await call<{ queues: { queue: string; slaMinutes: number }[] }>(h, 'sales.queue.settings', { queues: [{ queue: 'lead_contact', slaMinutes: 120, warnMinutes: 30, escalate: true }] }, { session: founder });
    expect(settings.queues.find((q) => q.queue === 'lead_contact')?.slaMinutes).toBe(120);
    await expectCode(call(h, 'sales.queue.settings', { queues: [{ queue: 'custom', slaMinutes: 30, warnMinutes: 30, escalate: true }] }, { session: founder }), 'validation_failed');
    const read = await call<{ queues: { queue: string; slaMinutes: number; warnMinutes: number; escalate: boolean }[] }>(h, 'sales.queue.settings_get', {}, { session: founder });
    expect(read.queues).toHaveLength(5);
    expect(read.queues.find((q) => q.queue === 'lead_contact')).toEqual({ queue: 'lead_contact', slaMinutes: 120, warnMinutes: 30, escalate: true });
    const audit = await sys((tx) => tx.execute<{ before: { queues: { queue: string; slaMinutes: number }[] }; after: { queues: { queue: string; slaMinutes: number }[] } }>(sql`select before, after from audit_events where action = 'sales.queue.settings' order by occurred_at desc limit 1`));
    expect(audit.rows[0]!.after.queues.find((q) => q.queue === 'lead_contact')?.slaMinutes).toBe(120);
    expect(audit.rows[0]!.before.queues).toHaveLength(5);
    await expectCode(call(h, 'sales.queue.settings_get', {}, { session: agent }), 'permission_denied');
  });
});

describe('temporary access by link', () => {
  it('grants only what the creator holds, with an expiry, and can be revoked', async () => {
    await expectCode(call(h, 'sales.temporary_access.create', { name: 'Ana Auxiliar', email: 'aux@example.com', hours: 8, permissions: ['platform.lead.read'] }, { session: agent }), 'permission_denied');
    await grant(agentUserId, 'team.member.invite');
    // The agent holds team.member.invite but not platform.lead.manage: law 6.
    await expectCode(call(h, 'sales.temporary_access.create', { name: 'Ana Auxiliar', email: 'aux@example.com', hours: 8, permissions: ['platform.lead.manage'] }, { session: agent }), 'cannot_grant');
    await expectCode(call(h, 'sales.temporary_access.create', { name: 'Ana Auxiliar', email: 'aux@example.com', hours: 8, permissions: ['account.profile.read'] }, { session: founder }), 'validation_failed');
    const t = await call<{ id: string; link: string; accessExpiresAt: string }>(h, 'sales.temporary_access.create', { name: 'Ana Auxiliar', email: 'aux@example.com', phone: '(11) 91234-5678', hours: 8, permissions: ['platform.lead.read', 'sales.lead.work'] }, { session: founder });
    const token = /convite\/([\w-]+)/.exec(t.link)![1]!;
    await call(h, 'auth.invitation.accept', { token, displayName: 'Ana Auxiliar', password: STRONG_PASSWORD });
    const g = await sys((tx) => tx.execute<{ permission_key: string; expires_at: Date }>(sql`select g.permission_key, g.expires_at from grants g join invitations i on g.note = 'invitation:' || i.id where g.deleted_at is null order by 1`));
    expect(g.rows.map((r) => r.permission_key)).toEqual(['platform.lead.read', 'sales.lead.work']);
    for (const r of g.rows) expect(new Date(r.expires_at).toISOString()).toBe(t.accessExpiresAt);
    const list = await call<{ items: { id: string; status: string }[] }>(h, 'sales.temporary_access.list', {}, { session: founder });
    expect(list.items.find((i) => i.id === t.id)?.status).toBe('active');
    const hierarchy = await call<{ items: { name: string; level: string; temporaryUntil: string | null }[] }>(h, 'sales.agent.hierarchy', {}, { session: founder });
    expect(hierarchy.items[0]!.level).toBe('founder');
    expect(hierarchy.items.find((i) => i.name === 'Ana Auxiliar')?.temporaryUntil).toBe(t.accessExpiresAt);
    await stepUp(h, founder);
    await call(h, 'sales.temporary_access.revoke', { accessId: t.id, reason: 'turno encerrado' }, { session: founder });
    const after = await sys((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from grants g join invitations i on g.note = 'invitation:' || i.id where g.deleted_at is null`));
    expect(after.rows[0]!.n).toBe(0);
  });
});

describe('permissions', () => {
  it('clinic owners and agents cannot reach the Founder’s growth tools', async () => {
    await expectCode(call(h, 'platform.waitlist.list', {}, { session: agent }), 'permission_denied');
    await expectCode(call(h, 'sales.agent.list', {}, { session: agent }), 'permission_denied');
    await expectCode(call(h, 'sales.lead.import', { leads: [{ name: 'X Y', countryCode: 'BR' }] }, { session: agent }), 'permission_denied');
  });
});
