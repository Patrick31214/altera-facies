import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import {
  contactForPatient,
  deliverMessage,
  dispatchCampaign,
  executeAction,
  insideWindow,
  processWebhookEvent,
  receiveWhatsAppWebhook,
  recipientOfToken,
  registry,
  runSystem,
  unsubscribeToken,
  type Services,
} from '../src/index';
import { addDays, localParts, zonedToUtc } from '../src/domain/agenda/time';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { inboundWebhook, startFakeGraph, statusWebhook, templateWebhook, type FakeGraph } from './fake-graph';
import { auditCount, call, createHarness, expectCode, request, stepUp, type Harness, type Session } from './harness';

/**
 * Marketing campaigns end to end: consent per channel (never a message without an opt-in), the
 * review → confirmation with the cost, nothing sent before it, the worker's idempotent, rate-limited
 * batches inside the send window, the frequency cap, stop, the Founder's kill switch, limits and
 * price changes, unsubscribe links, replies in the inbox, metrics, soft delete and default deny.
 */
let h: Harness;
let g: FakeGraph;
let c: ClinicFixture;
let mgr: Session;
let rec: Session;
let fin: Session;
let pro: Session;
let tz: string;
const P: Record<'ana' | 'bia' | 'caio' | 'duda' | 'eva', string> = { ana: '', bia: '', caio: '', duda: '', eva: '' };
const PHONES = { ana: '+5511990010001', bia: '+5511990010002', caio: '+5511990010003', duda: '+5511990010004' };
let segment: string;

const t = () => c.tenant;
const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);

/** The services with the clock fixed at a local time of the unit, `daysAgo` days ago (always in the past). */
function clock(time: string, daysAgo = 1, plusMs = 0): Services {
  const date = addDays(localParts(new Date(), tz).date, -daysAgo);
  const fixed = new Date(zonedToUtc(date, time, tz).getTime() + plusMs);
  return { ...h.services, now: () => fixed };
}

async function webhook(w: { raw: Buffer; signature: string }) {
  const r = await receiveWhatsAppWebhook(h.services, w.raw, w.signature);
  h.jobs.take('messaging.webhook_process');
  return processWebhookEvent(h.services, r.eventId);
}

interface Estimate {
  recipients: number;
  matched: number;
  excluded: Record<string, number>;
  amountCents: number;
  costCents: number;
  currency: string;
  payer: string;
  priced: boolean;
  blockers: string[];
  contentHash: string;
}
interface Campaign {
  id: string;
  status: string;
  recipientsTotal: number;
  contentHash: string;
  archived: boolean;
  pausedReason: string | null;
  approvedAmountCents: number | null;
  metrics: { total: number; sent: number; skipped: number; delivered: number; read: number | null; replied: number; booked: number; cancelled: number; billed: number; skippedReasons: Record<string, number> } | null;
}

const estimate = (id: string, s: Session = mgr) => call<Estimate>(h, 'marketing.campaigns.estimate', { campaignId: id }, { session: s, tenant: t() });
const get = (id: string, s: Session = mgr) => call<Campaign>(h, 'marketing.campaigns.get', { campaignId: id }, { session: s, tenant: t() });

async function newCampaign(name: string, channel: 'whatsapp' | 'email' = 'whatsapp', extra: Record<string, unknown> = {}) {
  const content = channel === 'whatsapp' ? { templateKey: 'retorno_mkt', templateParams: ['{primeiro_nome}', '{clinica}'] } : { emailSubject: 'Novidades para você, {primeiro_nome}', emailBody: 'Olá, {primeiro_nome}! A {clinica} tem horários nesta semana.' };
  const created = await call<Campaign>(h, 'marketing.campaigns.create', { name, segmentId: segment, channel, ...content, ...extra }, { session: mgr, tenant: t() });
  await call(h, 'marketing.campaigns.submit', { campaignId: created.id }, { session: mgr, tenant: t() });
  return created.id;
}

async function confirm(id: string, s: Session = mgr) {
  const e = await estimate(id, s);
  return call<Campaign>(h, 'marketing.campaigns.confirm', { campaignId: id, contentHash: e.contentHash, expectedRecipients: e.recipients, expectedAmountCents: e.amountCents }, { session: s, tenant: t() });
}

async function setPref(patientId: string, channel: 'whatsapp' | 'email', status: 'opted_in' | 'opted_out', s: Session = rec) {
  return call<{ channels: { channel: string; status: string; reachable: boolean; keywordOptOut: boolean }[]; consent: { id: string } | null }>(
    h,
    'marketing.preferences.set',
    { patientId, channel, status, source: 'in_person' },
    { session: s, tenant: t() },
  );
}

async function settings(patch: Record<string, unknown> = {}) {
  await call(h, 'marketing.settings.update', { categoryIntervals: { toxin: 120 }, procedureIntervals: {}, sendDays: [0, 1, 2, 3, 4, 5, 6], sendFrom: '08:00', sendUntil: '21:00', ratePerMinute: 30, frequencyCapDays: 7, attributionDays: 14, ...patch }, { session: c.owner, tenant: { orgId: c.orgId } });
}

beforeAll(async () => {
  h = await createHarness('mkt_campaigns');
  g = await startFakeGraph();
  c = await clinicFixture(h);
  mgr = await c.member('unit_manager', 'mgr@mkt.test', 'Gerente Carla');
  rec = await c.member('reception', 'rec@mkt.test', 'Rita Recepção');
  fin = await c.member('finance', 'fin@mkt.test', 'Fábio Financeiro');
  pro = await c.member('professional', 'pro@mkt.test', 'Dra. Paula');
  tz = (await db((tx) => tx.execute<{ time_zone: string }>(sql`select time_zone from clinics where id = ${c.clinicId}`))).rows[0]!.time_zone;
  await stepUp(h, c.owner);
  await call(h, 'messaging.channel.use_platform', {}, { session: c.owner, tenant: t() });
  await call(h, 'messaging.templates.create', { key: 'retorno_mkt', name: 'retorno_marketing', language: 'pt_BR', category: 'marketing', bodyText: 'Olá, {{1}}! Sentimos sua falta na {{2}}. Responda para agendar.', submit: true }, { session: c.founder });
  await webhook(templateWebhook(g.templates.find((x) => x.name === 'retorno_marketing')!.id, 'APPROVED'));
  await call(h, 'platform.usage_price.set', { meterKey: 'whatsapp.message.marketing', unitPriceCents: 25, unitCostCents: 15 }, { session: c.founder });
  const mk = async (name: string, contacts: unknown[]) => (await call<{ id: string }>(h, 'patients.create', { fullName: name, contacts }, { session: c.owner, tenant: t() })).id;
  P.ana = await mk('Ana Lima', [{ kind: 'phone', value: PHONES.ana, isPrimary: true, whatsapp: true }, { kind: 'email', value: 'ana@example.com' }]);
  P.bia = await mk('Bianca Souza', [{ kind: 'phone', value: PHONES.bia, isPrimary: true, whatsapp: true }]);
  P.caio = await mk('Caio Prado', [{ kind: 'phone', value: PHONES.caio, isPrimary: true, whatsapp: true }]);
  P.duda = await mk('Eduarda Reis', [{ kind: 'phone', value: PHONES.duda, isPrimary: true, whatsapp: true }]);
  P.eva = await mk('Eva Martins', [{ kind: 'email', value: 'eva@example.com' }]);
  await stepUp(h, mgr);
  await settings();
}, 120_000);
afterAll(async () => {
  await g.close();
  await h.close();
});

describe('consent per channel (LGPD)', () => {
  it('a staff opt-in records its source, the marketing consent and the evidence; history is kept', async () => {
    const r = await setPref(P.ana, 'whatsapp', 'opted_in');
    expect(r.consent).not.toBeNull();
    expect(r.channels.find((x) => x.channel === 'whatsapp')).toMatchObject({ status: 'opted_in', reachable: true });
    await setPref(P.ana, 'email', 'opted_in');
    await setPref(P.duda, 'whatsapp', 'opted_in');
    await setPref(P.eva, 'email', 'opted_in');
    // Caio agreed to marketing in general (consent) but chose no channel: never messaged.
    await call(h, 'consents.record', { patientId: P.caio, purpose: 'marketing', textVersion: '2026-12' }, { session: c.owner, tenant: t() });
    const rows = await db((tx) => tx.execute<{ source: string; recorded_by: string; deleted_at: Date | null; evidence: { requestId?: string } }>(sql`select source, recorded_by, deleted_at, evidence from marketing_preferences where patient_id = ${P.ana} and channel = 'whatsapp'`));
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({ source: 'in_person', recorded_by: rec.userId, deleted_at: null });
    expect(rows.rows[0]!.evidence.requestId).toBeTruthy();
    const consents = await db((tx) => tx.execute(sql`select 1 from patient_consents where patient_id = ${P.ana} and purpose = 'marketing' and deleted_at is null`));
    expect(consents.rows).toHaveLength(1); // the second opt-in reused it
    expect(await auditCount(h, { action: 'marketing.preferences.set', outcome: 'success' })).toBe(4);
  });

  it('a change keeps the previous state as history (soft-deleted), never overwritten', async () => {
    await setPref(P.eva, 'email', 'opted_out');
    await setPref(P.eva, 'email', 'opted_in');
    const v = await call<{ history: { status: string; current: boolean; source: string }[] }>(h, 'marketing.preferences.get', { patientId: P.eva }, { session: pro, tenant: t() });
    expect(v.history.map((x) => [x.status, x.current])).toEqual([
      ['opted_in', true],
      ['opted_out', false],
      ['opted_in', false],
    ]);
  });

  it('default deny: finance cannot read or record preferences; the source must be a staff source', async () => {
    await expectCode(call(h, 'marketing.preferences.get', { patientId: P.ana }, { session: fin, tenant: t() }), 'permission_denied');
    await expectCode(setPref(P.ana, 'whatsapp', 'opted_out', fin), 'permission_denied');
    await expectCode(call(h, 'marketing.preferences.set', { patientId: P.ana, channel: 'email', status: 'opted_in', source: 'unsubscribe_link' }, { session: rec, tenant: t() }), 'validation_failed');
  });

  it('the patient can choose in the portal (self-service), with the consent text version', async () => {
    const action = registry.get('marketing.portal.set_preference')!;
    const base = (patientId: string) => ({
      services: h.services,
      actor: null,
      tenant: { orgId: null, clinicId: null },
      request: request(),
      locale: 'pt-BR' as const,
      patient: { accountId: '01900000-0000-7000-8000-0000000000aa', sessionId: '01900000-0000-7000-8000-0000000000bb', patients: [{ orgId: c.orgId, patientId }], locale: 'pt-BR' as const },
    });
    await expectCode(executeAction(action, { patientId: P.bia, channel: 'whatsapp', status: 'opted_in' }, base(P.bia)), 'validation_failed');
    // Another patient's record is never reachable.
    await expectCode(executeAction(action, { patientId: P.ana, channel: 'whatsapp', status: 'opted_out', textVersion: '2026-12' }, base(P.bia)), 'not_found');
    const r = await executeAction(action, { patientId: P.bia, channel: 'whatsapp', status: 'opted_in', textVersion: '2026-12' }, base(P.bia));
    expect((r.output as { channels: { channel: string; status: string }[] }).channels.find((x) => x.channel === 'whatsapp')!.status).toBe('opted_in');
    const src = await db((tx) => tx.execute<{ source: string; recorded_by: string | null }>(sql`select source, recorded_by from marketing_preferences where patient_id = ${P.bia} and deleted_at is null`));
    expect(src.rows[0]).toEqual({ source: 'patient_portal', recorded_by: null });
    // …and changes her mind: opted out from the portal too.
    await executeAction(action, { patientId: P.bia, channel: 'whatsapp', status: 'opted_out' }, base(P.bia));
  });

  it("WhatsApp's PARAR excludes the patient and staff cannot override it", async () => {
    await runSystem(h.services, async (dc) => {
      const contact = await contactForPatient(dc, c.orgId, c.clinicId, P.duda);
      await dc.tx.execute(sql`update messaging_contacts set opted_out_at = now(), opt_out_source = 'keyword' where id = ${contact.id}`);
    });
    const r = await setPref(P.duda, 'whatsapp', 'opted_in');
    expect(r.channels.find((x) => x.channel === 'whatsapp')).toMatchObject({ status: 'opted_in', keywordOptOut: true, reachable: false });
  });
});

describe('segments: only reachable patients count', () => {
  it('counts per channel with the reason each other patient is excluded', async () => {
    await expectCode(call(h, 'marketing.segments.count', { filters: {} }, { session: pro, tenant: t() }), 'permission_denied');
    const n = await call<{ matched: number; eligible: { whatsapp: number; email: number }; excluded: { whatsapp: Record<string, number>; email: Record<string, number> } }>(
      h,
      'marketing.segments.count',
      { filters: {}, clinicId: c.clinicId },
      { session: rec, tenant: t() },
    );
    expect(n.matched).toBe(5);
    expect(n.eligible).toEqual({ whatsapp: 1, email: 2 });
    // Bia: portal opt-out; Duda: PARAR; Caio and Eva: no WhatsApp opt-in (the first reason wins).
    expect(n.excluded.whatsapp).toEqual({ consent_missing: 0, opted_out: 2, opt_in_missing: 2, contact_missing: 0 });
    expect(n.excluded.email).toEqual({ consent_missing: 0, opted_out: 0, opt_in_missing: 3, contact_missing: 0 });
    await expectCode(call(h, 'marketing.segments.create', { name: 'Todos', clinicId: c.clinicId, filters: {} }, { session: rec, tenant: t() }), 'permission_denied');
    segment = (await call<{ id: string; lastCount: number }>(h, 'marketing.segments.create', { name: 'Todos os pacientes', clinicId: c.clinicId, filters: {} }, { session: mgr, tenant: t() })).id;
  });
});

describe('campaigns: nothing is sent before a permitted person confirms the cost', () => {
  let first: string;

  beforeAll(async () => {
    // The patients agreed days ago (the worker below runs on yesterday's clock).
    await db((tx) => tx.execute(sql`update patient_consents set granted_at = granted_at - interval '3 days' where organization_id = ${c.orgId}`));
  });

  it('drafts validate variables; reception and finance cannot write', async () => {
    await expectCode(call(h, 'marketing.campaigns.create', { name: 'X', segmentId: segment, channel: 'whatsapp', templateKey: 'retorno_mkt', templateParams: ['{nome}', 'a'] }, { session: mgr, tenant: t() }), 'validation_failed');
    await expectCode(call(h, 'marketing.campaigns.create', { name: 'Volta', segmentId: segment, channel: 'whatsapp' }, { session: rec, tenant: t() }), 'permission_denied');
    await expectCode(call(h, 'marketing.campaigns.create', { name: 'Volta', segmentId: segment, channel: 'whatsapp' }, { session: fin, tenant: t() }), 'permission_denied');
    const d = await call<Campaign>(h, 'marketing.campaigns.create', { name: 'Volta', segmentId: segment, channel: 'whatsapp' }, { session: mgr, tenant: t() });
    await expectCode(call(h, 'marketing.campaigns.submit', { campaignId: d.id }, { session: mgr, tenant: t() }), 'validation_failed');
    await expectCode(call(h, 'marketing.campaigns.update', { campaignId: d.id, templateKey: 'nao_existe', templateParams: ['a'] }, { session: mgr, tenant: t() }).then(() => call(h, 'marketing.campaigns.submit', { campaignId: d.id }, { session: mgr, tenant: t() })), 'validation_failed');
    await call(h, 'marketing.campaigns.update', { campaignId: d.id, name: 'Sentimos sua falta', templateKey: 'retorno_mkt', templateParams: ['{primeiro_nome}', '{clinica}'] }, { session: mgr, tenant: t() });
    const submitted = await call<Campaign>(h, 'marketing.campaigns.submit', { campaignId: d.id }, { session: mgr, tenant: t() });
    expect(submitted.status).toBe('in_review');
    first = d.id;
    // The people who may confirm are told (not the author).
    const notes = await db((tx) => tx.execute<{ user_id: string; link: string }>(sql`select user_id, link from notifications where category = 'marketing.campaign_review'`));
    expect(notes.rows.map((x) => x.user_id)).toContain(c.owner.userId);
    expect(notes.rows.map((x) => x.user_id)).not.toContain(mgr.userId);
    expect(notes.rows[0]!.link).toBe(`/marketing/campanhas/${d.id}/revisar`);
    await expectCode(call(h, 'marketing.campaigns.update', { campaignId: d.id, name: 'Outro' }, { session: mgr, tenant: t() }), 'invalid_state');
  });

  it('the estimate shows who receives it and the cost at the Founder’s price for the country', async () => {
    const e = await estimate(first, fin);
    expect(e).toMatchObject({ matched: 5, recipients: 1, amountCents: 25, costCents: 15, currency: 'BRL', payer: 'clinic_platform', priced: true, blockers: [] });
    expect(e.excluded).toEqual({ consent_missing: 0, opted_out: 2, opt_in_missing: 2, contact_missing: 0 });
    expect(h.jobs.take('messaging.send')).toHaveLength(0);
    expect(h.jobs.take('marketing.campaign_dispatch')).toHaveLength(0);
  });

  it('confirmation needs marketing.campaign.send with step-up, the reviewed content and the cost', async () => {
    const e = await estimate(first);
    const input = { campaignId: first, contentHash: e.contentHash, expectedRecipients: 1, expectedAmountCents: 25 };
    await expectCode(call(h, 'marketing.campaigns.confirm', input, { session: rec, tenant: t() }), 'permission_denied');
    await expectCode(call(h, 'marketing.campaigns.confirm', input, { session: fin, tenant: t() }), 'permission_denied');
    await expectCode(call(h, 'marketing.campaigns.confirm', { ...input, contentHash: 'a'.repeat(64) }, { session: mgr, tenant: t() }), 'conflict');
    const changed = await expectCode(call(h, 'marketing.campaigns.confirm', { ...input, expectedAmountCents: 24 }, { session: mgr, tenant: t() }), 'conflict');
    expect(changed.details).toMatchObject({ reason: 'estimate_changed', amountCents: 25 });
    expect(await get(first).then((x) => x.status)).toBe('in_review');
    const ok = await call<Campaign>(h, 'marketing.campaigns.confirm', input, { session: mgr, tenant: t() });
    expect(ok).toMatchObject({ status: 'sending', recipientsTotal: 1, approvedAmountCents: 25 });
    expect(h.jobs.take('marketing.campaign_dispatch')).toHaveLength(1);
    expect(h.jobs.take('messaging.send')).toHaveLength(0); // the worker sends, not the request
    await expectCode(call(h, 'marketing.campaigns.confirm', input, { session: mgr, tenant: t() }), 'invalid_state');
    expect(await auditCount(h, { action: 'marketing.campaigns.confirm', outcome: 'success' })).toBe(1);
  });

  it('waits outside the send window, then sends once (idempotent) through the inbox', async () => {
    expect((await dispatchCampaign(clock('22:30'), first)).state).toBe('outside_window');
    const r = await dispatchCampaign(clock('10:00'), first);
    expect(r).toMatchObject({ state: 'completed', sent: 1, skipped: 0, failed: 0 });
    expect((await dispatchCampaign(clock('10:01'), first)).state).toBe('inactive');
    const sends = h.jobs.take('messaging.send');
    expect(sends).toHaveLength(1);
    await deliverMessage(h.services, (sends[0]!.data as { messageId: string }).messageId);
    const out = g.sent().at(-1)!;
    expect(out.to).toBe(PHONES.ana.slice(1));
    expect(out.body.template).toMatchObject({ name: 'retorno_marketing' });
    expect(JSON.stringify(out.body.template)).toContain('Ana');
    const m = await db((tx) => tx.execute<{ meter_key: string; purpose: string; source_type: string; metered_at: Date | null }>(sql`select meter_key, purpose, source_type, metered_at from messages where source_type = 'marketing_campaign'`));
    expect(m.rows).toEqual([expect.objectContaining({ meter_key: 'whatsapp.message.marketing', purpose: 'campaign', source_type: 'marketing_campaign' })]);
    const done = await db((tx) => tx.execute<{ user_id: string }>(sql`select user_id from notifications where category = 'marketing.campaign_completed'`));
    expect(done.rows.map((x) => x.user_id)).toContain(mgr.userId);
  });

  it('a reply lands in the inbox and counts as replied; a new appointment counts as booked', async () => {
    const [sent] = (await db((tx) => tx.execute<{ provider_message_id: string }>(sql`select provider_message_id from messages where source_type = 'marketing_campaign'`))).rows;
    await webhook(statusWebhook(sent!.provider_message_id, 'delivered'));
    expect((await get(first)).metrics).toMatchObject({ delivered: 1, read: 0 });
    await webhook(statusWebhook(sent!.provider_message_id, 'read'));
    await webhook(inboundWebhook({ from: PHONES.ana.slice(1), name: 'Ana', text: 'Oi! Quero agendar.' }));
    const conv = await db((tx) => tx.execute<{ id: string; awaiting_since: Date | null }>(sql`select c.id, c.awaiting_since from conversations c where c.patient_id = ${P.ana}`));
    expect(conv.rows[0]!.awaiting_since).not.toBeNull(); // someone must answer (law 10)
    await call(h, 'sessions.create', { patientId: P.ana, professionalId: pro.userId, startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString() }, { session: pro, tenant: t() });
    const r = await get(first, fin);
    expect(r.metrics).toMatchObject({ total: 1, sent: 1, delivered: 1, read: 1, replied: 1, booked: 1, billed: 1 });
  });

  it('the frequency cap skips a patient who just received another campaign', async () => {
    const id = await newCampaign('Segunda chamada');
    await confirm(id);
    const r = await dispatchCampaign(clock('10:05'), id);
    expect(r).toMatchObject({ state: 'completed', sent: 0, skipped: 1 });
    expect((await get(id)).metrics!.skippedReasons).toEqual({ frequency_cap: 1 });
    expect(h.jobs.take('messaging.send')).toHaveLength(0);
  });

  it('re-checks consent at send time: an opt-out after the confirmation is respected', async () => {
    await settings({ frequencyCapDays: 0 });
    const id = await newCampaign('Terceira');
    await confirm(id);
    await setPref(P.ana, 'whatsapp', 'opted_out');
    const r = await dispatchCampaign(clock('11:00'), id);
    expect(r).toMatchObject({ state: 'completed', sent: 0, skipped: 1 });
    expect((await get(id)).metrics!.skippedReasons).toEqual({ opted_out: 1 });
    await setPref(P.ana, 'whatsapp', 'opted_in');
  });
});

describe('stop, the kill switch, limits and price changes', () => {
  it('stopping cancels every pending message; nothing more is sent', async () => {
    const id = await newCampaign('Para parar');
    await confirm(id);
    await expectCode(call(h, 'marketing.campaigns.stop', { campaignId: id, reason: 'mudança de planos' }, { session: fin, tenant: t() }), 'permission_denied');
    const s = await call<Campaign>(h, 'marketing.campaigns.stop', { campaignId: id, reason: 'mudança de planos' }, { session: mgr, tenant: t() });
    expect(s.status).toBe('stopped');
    expect(s.metrics).toMatchObject({ cancelled: 1, sent: 0 });
    expect((await dispatchCampaign(clock('12:00'), id)).state).toBe('inactive');
    await expectCode(call(h, 'marketing.campaigns.stop', { campaignId: id, reason: 'de novo' }, { session: mgr, tenant: t() }), 'invalid_state');
  });

  it("the Founder's kill switch blocks confirming and pauses a running campaign until a person resumes it", async () => {
    const id = await newCampaign('Com pausa');
    await confirm(id);
    await call(h, 'platform.kill_switch.activate', { scopeType: 'organization', organizationId: c.orgId, reason: 'revisão de custos' }, { session: c.founder });
    const blocked = await newCampaign('Bloqueada');
    expect((await estimate(blocked)).blockers).toContain('spend_paused');
    await expectCode(confirm(blocked), 'spend_paused');
    const r = await dispatchCampaign(clock('13:00'), id);
    expect(r).toMatchObject({ state: 'paused', pausedReason: 'spend_paused' });
    expect((await get(id)).pausedReason).toBe('spend_paused');
    const notes = await db((tx) => tx.execute<{ user_id: string }>(sql`select user_id from notifications where category = 'marketing.campaign_paused'`));
    expect(notes.rows.map((x) => x.user_id)).toContain(mgr.userId);
    expect((await dispatchCampaign(clock('13:01'), id)).state).toBe('inactive'); // paused stays paused
    await expectCode(call(h, 'marketing.campaigns.resume', { campaignId: id, expectedAmountCents: 25 }, { session: mgr, tenant: t() }), 'spend_paused');
    await call(h, 'platform.kill_switch.release', { scopeType: 'organization', organizationId: c.orgId }, { session: c.founder });
    const re = await call<{ remaining: number; amountCents: number }>(h, 'marketing.campaigns.resume_estimate', { campaignId: id }, { session: mgr, tenant: t() });
    expect(re).toMatchObject({ remaining: 1, amountCents: 25 });
    await expectCode(call(h, 'marketing.campaigns.resume', { campaignId: id, expectedAmountCents: 25 }, { session: rec, tenant: t() }), 'permission_denied');
    const resumed = await call<Campaign>(h, 'marketing.campaigns.resume', { campaignId: id, expectedAmountCents: 25 }, { session: mgr, tenant: t() });
    expect(resumed.status).toBe('sending');
    expect((await dispatchCampaign(clock('13:30'), id)).sent).toBe(1);
    h.jobs.take('messaging.send');
    await call(h, 'marketing.campaigns.return_to_draft', { campaignId: blocked, reason: 'não vamos enviar' }, { session: mgr, tenant: t() });
  });

  it('a spending limit blocks a campaign that would exceed it', async () => {
    const limit = await call<{ id: string }>(h, 'platform.spend_limit.set', { scopeType: 'organization', organizationId: c.orgId, meterKey: 'whatsapp.message.marketing', period: 'month', measure: 'amount', limitCents: 10 }, { session: c.founder });
    const id = await newCampaign('Acima do limite');
    const e = await estimate(id);
    expect(e.blockers).toContain('spend_limit_reached');
    await expectCode(confirm(id), 'spend_limit_reached');
    await call(h, 'platform.spend_limit.delete', { limitId: limit.id, reason: 'fim do teste' }, { session: c.founder });
    await call(h, 'marketing.campaigns.return_to_draft', { campaignId: id }, { session: mgr, tenant: t() });
  });

  it('a price raised after the confirmation pauses the campaign for a new confirmation of the cost', async () => {
    const id = await newCampaign('Preço mudou');
    await confirm(id);
    await call(h, 'platform.usage_price.set', { meterKey: 'whatsapp.message.marketing', unitPriceCents: 40, unitCostCents: 15 }, { session: c.founder });
    expect(await dispatchCampaign(clock('14:00'), id)).toMatchObject({ state: 'paused', pausedReason: 'price_changed' });
    const re = await call<{ amountCents: number }>(h, 'marketing.campaigns.resume_estimate', { campaignId: id }, { session: mgr, tenant: t() });
    expect(re.amountCents).toBe(40);
    await expectCode(call(h, 'marketing.campaigns.resume', { campaignId: id, expectedAmountCents: 25 }, { session: mgr, tenant: t() }), 'conflict');
    await call(h, 'marketing.campaigns.resume', { campaignId: id, expectedAmountCents: 40 }, { session: mgr, tenant: t() });
    expect((await dispatchCampaign(clock('14:01'), id)).sent).toBe(1);
    h.jobs.take('messaging.send');
    await call(h, 'platform.usage_price.set', { meterKey: 'whatsapp.message.marketing', unitPriceCents: 25, unitCostCents: 15 }, { session: c.founder });
  });
});

describe('e-mail campaigns: rate limit and one-click unsubscribe', () => {
  let id: string;

  it('sends at most the configured messages per minute', async () => {
    await settings({ frequencyCapDays: 0, ratePerMinute: 1 });
    id = await newCampaign('Novidades por e-mail', 'email');
    const e = await estimate(id);
    expect(e).toMatchObject({ recipients: 2, amountCents: 0, payer: 'free', priced: true });
    await confirm(id);
    expect(await dispatchCampaign(clock('15:00'), id)).toMatchObject({ state: 'sent', sent: 1 });
    expect((await dispatchCampaign(clock('15:00', 1, 30_000), id)).state).toBe('rate_limited');
    expect(await dispatchCampaign(clock('15:01', 1, 1_000), id)).toMatchObject({ state: 'completed', sent: 1 });
    const mails = h.mailer.sent.filter((m) => m.subject.startsWith('Novidades para você'));
    expect(mails.map((m) => m.to).sort()).toEqual(['ana@example.com', 'eva@example.com']);
    expect(mails.find((m) => m.to === 'eva@example.com')!.subject).toBe('Novidades para você, Eva');
    expect(mails[0]!.text).toMatch(/\/descadastro\/[A-Za-z0-9_-]{43}/);
    // Bulk mail: its own kind, and the RFC 8058 one-click URL with the same token as the footer link.
    expect(mails.every((m) => m.kind === 'marketing')).toBe(true);
    const footerToken = /\/descadastro\/([A-Za-z0-9_-]{43})/.exec(mails[0]!.text)![1]!;
    expect(mails[0]!.listUnsubscribeUrl).toMatch(new RegExp(`/v1/public/marketing/one-click/${footerToken}$`));
    await settings({ frequencyCapDays: 7, ratePerMinute: 30 });
  });

  it('the unsubscribe link opts the patient out of e-mail, without signing in, and is audited', async () => {
    const mail = h.mailer.sent.find((m) => m.to === 'eva@example.com' && m.subject.startsWith('Novidades'))!;
    const token = /\/descadastro\/([A-Za-z0-9_-]{43})/.exec(mail.text)![1]!;
    expect(recipientOfToken(h.services.config.secretKey, token)).toBeTruthy();
    expect(recipientOfToken(Buffer.alloc(32, 1), token)).toBeNull();
    expect(recipientOfToken(h.services.config.secretKey, 'abc')).toBeNull();
    await expectCode(call(h, 'marketing.unsubscribe.preview', { token: unsubscribeToken(h.services.config.secretKey, '01900000-0000-7000-8000-000000000999') }), 'not_found');
    expect(await call(h, 'marketing.unsubscribe.preview', { token })).toMatchObject({ channel: 'email', optedOut: false });
    expect(await call(h, 'marketing.unsubscribe.confirm', { token })).toMatchObject({ optedOut: true });
    expect(await call(h, 'marketing.unsubscribe.confirm', { token })).toMatchObject({ optedOut: true }); // idempotent
    const pref = await db((tx) => tx.execute<{ status: string; source: string }>(sql`select status, source from marketing_preferences where patient_id = ${P.eva} and channel = 'email' and deleted_at is null`));
    expect(pref.rows).toEqual([{ status: 'opted_out', source: 'unsubscribe_link' }]);
    expect(await auditCount(h, { action: 'marketing.unsubscribe.confirm', outcome: 'success' })).toBe(2);
    const n = await call<{ eligible: { email: number } }>(h, 'marketing.segments.count', { filters: {}, segmentId: segment }, { session: mgr, tenant: t() });
    expect(n.eligible.email).toBe(1);
  });

  it('lists recipients (audited read) and their status', async () => {
    await expectCode(call(h, 'marketing.campaigns.recipients', { campaignId: id }, { session: rec, tenant: t() }), 'permission_denied');
    const r = await call<{ items: { name: string; status: string }[] }>(h, 'marketing.campaigns.recipients', { campaignId: id }, { session: mgr, tenant: t() });
    expect(r.items.map((x) => [x.name, x.status]).sort()).toEqual([
      ['Ana Lima', 'queued'],
      ['Eva Martins', 'queued'],
    ]);
    expect(await auditCount(h, { action: 'marketing.campaigns.recipients', outcome: 'success' })).toBe(1);
  });
});

describe('soft delete and listing', () => {
  it('archives finished campaigns with a reason and restores them; running ones must be stopped first', async () => {
    const list = await call<{ items: { id: string; status: string }[] }>(h, 'marketing.campaigns.list', {}, { session: fin, tenant: t() });
    const done = list.items.find((x) => x.status === 'completed')!;
    await expectCode(call(h, 'marketing.campaigns.archive', { campaignId: done.id, reason: 'limpeza' }, { session: fin, tenant: t() }), 'permission_denied');
    const a = await call<Campaign>(h, 'marketing.campaigns.archive', { campaignId: done.id, reason: 'limpeza da lista' }, { session: mgr, tenant: t() });
    expect(a.archived).toBe(true);
    expect((await call<{ items: { id: string }[] }>(h, 'marketing.campaigns.list', {}, { session: mgr, tenant: t() })).items.map((x) => x.id)).not.toContain(done.id);
    expect((await call<{ items: { id: string }[] }>(h, 'marketing.campaigns.list', { archived: 'true' }, { session: mgr, tenant: t() })).items.map((x) => x.id)).toContain(done.id);
    const row = await db((tx) => tx.execute<{ deleted_by: string; deletion_reason: string }>(sql`select deleted_by, deletion_reason from marketing_campaigns where id = ${done.id}`));
    expect(row.rows[0]).toEqual({ deleted_by: mgr.userId, deletion_reason: 'limpeza da lista' });
    const back = await call<Campaign>(h, 'marketing.campaigns.restore', { campaignId: done.id }, { session: mgr, tenant: t() });
    expect(back.archived).toBe(false);
    const running = await newCampaign('Ainda enviando');
    await confirm(running);
    await expectCode(call(h, 'marketing.campaigns.archive', { campaignId: running, reason: 'limpeza' }, { session: mgr, tenant: t() }), 'invalid_state');
    await call(h, 'marketing.campaigns.stop', { campaignId: running, reason: 'teste encerrado' }, { session: mgr, tenant: t() });
    expect(await auditCount(h, { action: 'marketing.campaigns.archive', outcome: 'success' })).toBe(1);
    expect(await auditCount(h, { action: 'marketing.campaigns.restore', outcome: 'success' })).toBe(1);
  });

  it('a segment behind a running campaign keeps its filters; it cannot be archived while in use', async () => {
    const id = await newCampaign('Em revisão');
    await expectCode(call(h, 'marketing.segments.update', { segmentId: segment, filters: { newWithinDays: 30 } }, { session: mgr, tenant: t() }), 'conflict');
    await expectCode(call(h, 'marketing.segments.archive', { segmentId: segment, reason: 'não usamos mais' }, { session: mgr, tenant: t() }), 'conflict');
    await call(h, 'marketing.campaigns.return_to_draft', { campaignId: id }, { session: mgr, tenant: t() });
  });

  it('the send window helper respects days and hours', () => {
    const s = { sendDays: [1, 2, 3, 4, 5], sendFrom: '09:00', sendUntil: '18:00' };
    const monday10 = zonedToUtc('2026-11-30', '10:00', 'America/Sao_Paulo');
    expect(insideWindow(monday10, 'America/Sao_Paulo', s)).toBe(true);
    expect(insideWindow(zonedToUtc('2026-11-30', '18:00', 'America/Sao_Paulo'), 'America/Sao_Paulo', s)).toBe(false);
    expect(insideWindow(zonedToUtc('2026-11-30', '08:59', 'America/Sao_Paulo'), 'America/Sao_Paulo', s)).toBe(false);
    expect(insideWindow(zonedToUtc('2026-11-29', '10:00', 'America/Sao_Paulo'), 'America/Sao_Paulo', s)).toBe(false);
  });
});
