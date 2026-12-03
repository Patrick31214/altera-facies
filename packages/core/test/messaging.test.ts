import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, withContext } from '@af/db';
import {
  AppError,
  deliverMessage,
  escalateOverdue,
  fetchInboundMedia,
  patientMessenger,
  processWebhookEvent,
  receiveWhatsAppWebhook,
  runAutomation,
  runSystem,
  signWebhookBody,
  verifyWebhookSignature,
  verifyWebhookSubscription,
  type MediaPipeline,
} from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import {
  APP_SECRET,
  OWN_NUMBER,
  inboundWebhook,
  startFakeGraph,
  statusWebhook,
  templateWebhook,
  type FakeGraph,
} from './fake-graph';
import { auditCount, call, createHarness, expectCode, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let g: FakeGraph;
let c: ClinicFixture;
let rec: Session;
let pro: Session;
let mgr: Session;
let helena: string;
let code: string;
const HELENA_PHONE = '+5511987651111';

const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) =>
  withContext(h.services.db, { scope: 'system' }, fn);

async function webhook(w: { raw: Buffer; signature: string }) {
  const r = await receiveWhatsAppWebhook(h.services, w.raw, w.signature);
  h.jobs.take('messaging.webhook_process');
  return processWebhookEvent(h.services, r.eventId);
}

async function drainSends() {
  const out = [];
  for (const j of h.jobs.take('messaging.send'))
    out.push(await deliverMessage(h.services, (j.data as { messageId: string }).messageId));
  return out;
}

const tenant = () => c.tenant;
const conversationsOf = (s: Session, filter = 'all') =>
  call<{
    items: {
      id: string;
      assignedTo: { id: string } | null;
      firstContact: boolean;
      patient: { id: string; name: string } | null;
      awaitingSince: string | null;
      aiHandled: boolean;
      preview: { text: string | null } | null;
    }[];
  }>(h, 'messaging.conversations.list', { filter }, { session: s, tenant: tenant() });

async function notificationsFor(userId: string, category: string) {
  const r = await db((tx) =>
    tx.execute<{ title: string; link: string }>(
      sql`select title, link from notifications where user_id = ${userId} and category = ${category} order by created_at`,
    ),
  );
  return r.rows;
}

beforeAll(async () => {
  h = await createHarness('messaging');
  g = await startFakeGraph();
  c = await clinicFixture(h);
  rec = await c.member('reception', 'rec@msg.test', 'Rita Recepção');
  pro = await c.member('professional', 'pro@msg.test', 'Dra. Paula');
  mgr = await c.member('unit_manager', 'mgr@msg.test', 'Gerente Carla');
  await stepUp(h, c.owner);
  code = (
    await call<{ routingCode: string }>(
      h,
      'messaging.channel.use_platform',
      {},
      { session: c.owner, tenant: tenant() },
    )
  ).routingCode;
  helena = (
    await call<{ id: string }>(
      h,
      'patients.create',
      {
        fullName: 'Helena Duarte',
        contacts: [
          { kind: 'phone', value: HELENA_PHONE, isPrimary: true, whatsapp: true },
          { kind: 'email', value: 'helena@example.com' },
        ],
        responsibleProfessionalId: pro.userId,
      },
      { session: c.owner, tenant: tenant() },
    )
  ).id;
  for (const purpose of ['messaging', 'care_followup'])
    await call(
      h,
      'consents.record',
      { patientId: helena, purpose, textVersion: '2026-11' },
      { session: c.owner, tenant: tenant() },
    );
  await stepUp(h, mgr);
  await call(
    h,
    'messaging.settings.update',
    { escalationUserIds: [mgr.userId], slaFirstResponseMinutes: 10, slaEscalationMinutes: 20 },
    { session: mgr, tenant: tenant() },
  );
});
afterAll(async () => {
  await g.close();
  await h.close();
});

describe('webhooks (X-Hub-Signature-256, idempotent)', () => {
  it('verifies signatures in constant time and refuses anything else', async () => {
    const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
    expect(verifyWebhookSignature(APP_SECRET, body, signWebhookBody(APP_SECRET, body))).toBe(true);
    expect(verifyWebhookSignature(APP_SECRET, body, signWebhookBody('other', body))).toBe(false);
    expect(verifyWebhookSignature(APP_SECRET, body, 'sha1=abc')).toBe(false);
    expect(verifyWebhookSignature(APP_SECRET, body, null)).toBe(false);
    await expectCode(
      receiveWhatsAppWebhook(h.services, body, signWebhookBody('wrong', body)),
      'webhook_invalid',
    );
    const notWa = Buffer.from('{"object":"page"}');
    await expectCode(
      receiveWhatsAppWebhook(h.services, notWa, signWebhookBody(APP_SECRET, notWa)),
      'webhook_invalid',
    );
    expect(
      verifyWebhookSubscription({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'test-verify-token',
        'hub.challenge': '1158201444',
      }),
    ).toBe('1158201444');
    expect(() =>
      verifyWebhookSubscription({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'nope',
        'hub.challenge': '1',
      }),
    ).toThrow(AppError);
  });

  it('stores the payload encrypted and applies the same delivery only once', async () => {
    const w = inboundWebhook({
      from: '5511912340001',
      name: 'Novo Contato',
      text: `${code} Oi! Vocês fazem harmonização?`,
    });
    const first = await receiveWhatsAppWebhook(h.services, w.raw, w.signature);
    const again = await receiveWhatsAppWebhook(h.services, w.raw, w.signature);
    expect(again.eventId).toBe(first.eventId);
    const [ev] = (
      await db((tx) =>
        tx.execute<{ payload_ciphertext: string }>(
          sql`select payload_ciphertext from whatsapp_webhook_events where id = ${first.eventId}`,
        ),
      )
    ).rows;
    expect(ev!.payload_ciphertext).not.toContain('harmonização');
    expect((await processWebhookEvent(h.services, first.eventId)).messages).toBe(1);
    expect((await processWebhookEvent(h.services, first.eventId)).status).toBe('skipped');
    // A new delivery of the same WhatsApp message id is a duplicate too.
    const dup = inboundWebhook({
      from: '5511912340001',
      text: `${code} Oi! Vocês fazem harmonização?`,
      id: w.id,
      timestamp: new Date(Date.now() + 1000),
    });
    await webhook(dup);
    const rows = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.providerMessageId} = ${w.id}`),
    );
    expect(rows).toHaveLength(1);
  });
});

describe('Secretary AI inbox (screen 10)', () => {
  it('a first contact from a new number shows up unassigned, the team is told and nothing answers it automatically', async () => {
    await stepUp(h, mgr);
    await call(
      h,
      'messaging.settings.update',
      {
        faqs: [
          {
            id: 'horario',
            question: 'Horário?',
            answer: 'Atendemos de segunda a sexta, das 8h às 19h.',
            keywords: ['horário'],
            autoAnswer: true,
          },
        ],
      },
      { session: mgr, tenant: tenant() },
    );
    await webhook(
      inboundWebhook({ from: '5511912340002', name: 'Bianca', text: `${code} Qual o horário de vocês?` }),
    );
    const list = await conversationsOf(rec, 'unassigned');
    const conv = list.items.find((x) => x.preview?.text === `${code} Qual o horário de vocês?`)!;
    expect(conv.firstContact).toBe(true);
    expect(conv.assignedTo).toBeNull();
    expect(conv.awaitingSince).not.toBeNull();
    expect(
      (await notificationsFor(rec.userId, 'messaging.new_conversation')).some(
        (n) => n.link === `/mensagens/${conv.id}`,
      ),
    ).toBe(true);
    const auto = h.jobs.take('messaging.automation');
    expect(auto.length).toBeGreaterThan(0);
    const r = await runAutomation(
      h.services,
      (auto[auto.length - 1]!.data as { messageId: string }).messageId,
    );
    expect(r.answered).toBeNull();
    expect(g.sent()).toHaveLength(0);
  });

  it('assign → reply on the platform number: delivered, metered per message, statuses applied', async () => {
    await call(
      h,
      'platform.usage_price.set',
      { meterKey: 'whatsapp.message.service', unitPriceCents: 9 },
      { session: c.founder },
    );
    const conv = (await conversationsOf(rec, 'unassigned')).items.find(
      (x) => x.preview?.text === `${code} Qual o horário de vocês?`,
    )!;
    await expectCode(
      call(
        h,
        'messaging.conversations.assign',
        { conversationId: conv.id, userId: rec.userId },
        { session: pro, tenant: tenant() },
      ),
      'permission_denied',
    );
    const assigned = await call<{ assignedTo: { id: string; name: string } }>(
      h,
      'messaging.conversations.assign',
      { conversationId: conv.id, userId: rec.userId },
      { session: mgr, tenant: tenant() },
    );
    expect(assigned.assignedTo.name).toBe('Rita Recepção');
    expect(await notificationsFor(rec.userId, 'messaging.assigned')).toHaveLength(1);
    const sent = await call<{ messageId: string; channel: string; status: string }>(
      h,
      'messaging.messages.send',
      { conversationId: conv.id, text: 'Olá, Bianca! Atendemos de segunda a sexta, das 8h às 19h.' },
      { session: rec, tenant: tenant() },
    );
    expect(sent).toMatchObject({ channel: 'whatsapp', status: 'queued' });
    expect((await drainSends())[0]).toEqual({ status: 'sent' });
    const out = g.sent().at(-1)!;
    expect(out).toMatchObject({ to: '5511912340002', type: 'text' });
    expect(g.calls.at(-1)!.auth).toBe('Bearer platform-token');
    const [m] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${sent.messageId}`),
    );
    expect(m!.status).toBe('sent');
    const ledger = await db((tx) =>
      tx.execute<{ meter_key: string; amount_cents: number }>(
        sql`select meter_key, amount_cents from spend_ledger where source_id = ${sent.messageId}`,
      ),
    );
    expect(ledger.rows).toEqual([{ meter_key: 'whatsapp.message.service', amount_cents: 9 }]);
    // Delivering again never sends or bills twice.
    expect(await deliverMessage(h.services, sent.messageId)).toEqual({ status: 'skipped' });
    await webhook(statusWebhook(m!.providerMessageId!, 'delivered'));
    await webhook(statusWebhook(m!.providerMessageId!, 'read'));
    await webhook(statusWebhook(m!.providerMessageId!, 'delivered'));
    const [after] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${sent.messageId}`),
    );
    expect(after!.status).toBe('read');
    const view = (await conversationsOf(rec, 'mine')).items.find((x) => x.id === conv.id)!;
    expect(view.awaitingSince).toBeNull();
  });

  it('internal notes, quick replies and own-only visibility', async () => {
    const conv = (await conversationsOf(rec, 'mine')).items[0]!;
    const note = await call<{ kind: string; direction: string }>(
      h,
      'messaging.notes.create',
      { conversationId: conv.id, text: 'Paciente prefere manhã.' },
      { session: rec, tenant: tenant() },
    );
    expect(note).toMatchObject({ kind: 'note', direction: 'internal' });
    expect(g.sent().filter((s) => JSON.stringify(s.body).includes('prefere manhã'))).toHaveLength(0);
    await call(
      h,
      'messaging.quick_replies.create',
      { title: 'Localização', body: 'Rua Augusta, 1500.' },
      { session: rec, tenant: tenant() },
    );
    expect(
      (
        await call<{ items: { title: string }[] }>(
          h,
          'messaging.quick_replies.list',
          {},
          { session: rec, tenant: tenant() },
        )
      ).items.map((q) => q.title),
    ).toContain('Localização');
    // The professional (own grants) sees only conversations of their own patients or assigned to them.
    expect((await conversationsOf(pro)).items.some((x) => x.id === conv.id)).toBe(false);
    await expectCode(
      call(h, 'messaging.conversations.get', { conversationId: conv.id }, { session: pro, tenant: tenant() }),
      'permission_denied',
    );
  });

  it('a known patient writing in is linked to the patient; FAQ rules answer later messages, labelled and audited', async () => {
    await webhook(inboundWebhook({ from: HELENA_PHONE.slice(1), name: 'Helena', text: 'Bom dia!' }));
    const conv = (await conversationsOf(pro)).items.find((x) => x.patient?.id === helena)!;
    expect(conv.patient!.name).toBe('Helena Duarte');
    expect(conv.firstContact).toBe(false);
    h.jobs.take('messaging.automation');
    await webhook(
      inboundWebhook({ from: HELENA_PHONE.slice(1), text: 'Qual o horário de vocês no sábado?' }),
    );
    const job = h.jobs.take('messaging.automation').at(-1)!;
    const r = await runAutomation(h.services, (job.data as { messageId: string }).messageId);
    expect(r.answered).not.toBeNull();
    await drainSends();
    const [auto] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${r.answered}`),
    );
    expect(auto).toMatchObject({ authorType: 'auto_rule', autoRule: 'faq:horario', status: 'sent' });
    expect((await conversationsOf(pro, 'ai_handled')).items.map((x) => x.id)).toContain(conv.id);
    expect(await auditCount(h, { action: 'messaging.auto_answer', outcome: 'success' })).toBeGreaterThan(0);
  });

  it('outside the 24-hour window only approved templates go; the kill switch stops paid sends', async () => {
    const conv = (await conversationsOf(pro)).items.find((x) => x.patient?.id === helena)!;
    await db((tx) =>
      tx.execute(
        sql`update messaging_contacts set last_inbound_at = now() - interval '25 hours' where patient_id = ${helena}`,
      ),
    );
    await expectCode(
      call(
        h,
        'messaging.messages.send',
        { conversationId: conv.id, text: 'Oi Helena' },
        { session: pro, tenant: tenant() },
      ),
      'messaging_window_closed',
    );
    await expectCode(
      call(
        h,
        'messaging.messages.send',
        { conversationId: conv.id, template: { key: 'care_checkin', params: ['Helena', 'Clínica'] } },
        { session: pro, tenant: tenant() },
      ),
      'messaging_window_closed',
    );
    const tpl = await call<{ id: string; status: string }>(
      h,
      'messaging.templates.create',
      {
        key: 'care_checkin',
        name: 'acompanhamento',
        language: 'pt_BR',
        category: 'utility',
        bodyText: 'Olá, {{1}}! Aqui é a {{2}}. Como você está?',
        submit: true,
      },
      { session: c.founder },
    );
    expect(tpl.status).toBe('pending');
    const meta = g.templates.find((t) => t.name === 'acompanhamento')!;
    await webhook(templateWebhook(meta.id, 'APPROVED'));
    const ok = await call<{ messageId: string }>(
      h,
      'messaging.messages.send',
      { conversationId: conv.id, template: { key: 'care_checkin', params: ['Helena', 'Clínica'] } },
      { session: pro, tenant: tenant() },
    );
    await drainSends();
    const out = g.sent().at(-1)!;
    expect(out.type).toBe('template');
    expect(out.body.template).toMatchObject({ name: 'acompanhamento', language: { code: 'pt_BR' } });
    const [m] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${ok.messageId}`),
    );
    expect(m!.meterKey).toBe('whatsapp.message.utility');
    await call(
      h,
      'platform.kill_switch.activate',
      { scopeType: 'organization', organizationId: c.orgId, reason: 'teste de pausa' },
      { session: c.founder },
    );
    await expectCode(
      call(
        h,
        'messaging.messages.send',
        { conversationId: conv.id, template: { key: 'care_checkin', params: ['Helena', 'Clínica'] } },
        { session: pro, tenant: tenant() },
      ),
      'spend_paused',
    );
    // A module's message still reaches the patient, by e-mail (it does not spend on WhatsApp).
    const sent = await runSystem(h.services, (dc) =>
      patientMessenger().send(dc, {
        orgId: c.orgId,
        clinicId: c.clinicId,
        patientId: helena,
        purpose: 'appointment',
        text: 'Sua consulta é amanhã às 10h.',
        template: { key: 'care_checkin', params: ['Helena', 'Clínica'] },
        source: { type: 'test', id: helena },
        actorUserId: null,
      }),
    );
    expect(sent.channel).toBe('email');
    expect(h.mailer.last('notification')?.to).toBe('helena@example.com');
    await call(
      h,
      'platform.kill_switch.release',
      { scopeType: 'organization', organizationId: c.orgId },
      { session: c.founder },
    );
  });

  it('retries transient provider errors; permanent ones fail visibly', async () => {
    await db((tx) =>
      tx.execute(sql`update messaging_contacts set last_inbound_at = now() where patient_id = ${helena}`),
    );
    const conv = (await conversationsOf(pro)).items.find((x) => x.patient?.id === helena)!;
    const a = await call<{ messageId: string }>(
      h,
      'messaging.messages.send',
      { conversationId: conv.id, text: 'Tentativa' },
      { session: pro, tenant: tenant() },
    );
    g.failNext({ status: 429, code: 130429 });
    await expect(drainSends()).rejects.toThrow();
    expect(await deliverMessage(h.services, a.messageId)).toEqual({ status: 'sent' });
    const b = await call<{ messageId: string }>(
      h,
      'messaging.messages.send',
      { conversationId: conv.id, text: 'Outra' },
      { session: pro, tenant: tenant() },
    );
    g.failNext({ status: 400, code: 131026 });
    expect((await drainSends())[0]).toEqual({ status: 'failed', reason: 'undeliverable' });
    const [m] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${b.messageId}`),
    );
    expect(m).toMatchObject({ status: 'failed', errorCode: 'undeliverable' });
  });

  it('opt-out keywords stop WhatsApp messages from modules; "voltar" opts back in', async () => {
    await webhook(inboundWebhook({ from: HELENA_PHONE.slice(1), text: 'PARAR' }));
    const sent = await runSystem(h.services, (dc) =>
      patientMessenger().send(dc, {
        orgId: c.orgId,
        clinicId: c.clinicId,
        patientId: helena,
        purpose: 'appointment',
        text: 'Lembrete',
        source: { type: 'test', id: helena },
        actorUserId: null,
      }),
    );
    expect(sent.channel).toBe('email');
    await webhook(inboundWebhook({ from: HELENA_PHONE.slice(1), text: 'voltar' }));
    const again = await runSystem(h.services, (dc) =>
      patientMessenger().send(dc, {
        orgId: c.orgId,
        clinicId: c.clinicId,
        patientId: helena,
        purpose: 'appointment',
        text: 'Lembrete',
        source: { type: 'test', id: helena },
        actorUserId: null,
      }),
    );
    expect(again.channel).toBe('whatsapp');
    await drainSends();
  });

  it('nobody is left unanswered: SLA timers escalate to the owner, then to the manager', async () => {
    await webhook(
      inboundWebhook({ from: '5511912340003', name: 'Paula', text: `${code} Preciso falar com alguém` }),
    );
    h.advance(11 * 60_000);
    expect(await escalateOverdue(h.services)).toBeGreaterThanOrEqual(1);
    expect((await notificationsFor(rec.userId, 'messaging.sla_escalated')).length).toBeGreaterThan(0);
    h.advance(21 * 60_000);
    await escalateOverdue(h.services);
    expect((await notificationsFor(mgr.userId, 'messaging.sla_escalated')).length).toBeGreaterThan(0);
    const conv = (await conversationsOf(mgr, 'alerts')).items.find(
      (x) => x.preview?.text === `${code} Preciso falar com alguém`,
    );
    expect(conv).toBeDefined();
    expect(await auditCount(h, { action: 'messaging.conversation.escalate' })).toBeGreaterThanOrEqual(2);
  });

  it('inbound media is downloaded with the number’s token, scanned and stored encrypted', async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), randomBytes(500)]);
    g.media.set('wa-media-1', { bytes: jpeg, mime: 'image/jpeg' });
    await webhook(
      inboundWebhook({ from: HELENA_PHONE.slice(1), image: { id: 'wa-media-1', mime: 'image/jpeg' } }),
    );
    const job = h.jobs.take('messaging.media_fetch').at(-1)!;
    const scanned: Buffer[] = [];
    const pipeline: MediaPipeline = {
      scan: async (s) => {
        for await (const chunk of s) scanned.push(chunk as Buffer);
        return { clean: true, signature: null, engine: 'test' };
      },
      processImage: (input) =>
        Promise.resolve({
          original: input,
          contentType: 'image/jpeg',
          width: 10,
          height: 10,
          derivatives: [],
        }),
    };
    expect(
      await fetchInboundMedia(h.services, pipeline, (job.data as { messageId: string }).messageId),
    ).toEqual({ status: 'available' });
    expect(Buffer.concat(scanned).equals(jpeg)).toBe(true);
    const [m] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${(job.data as { messageId: string }).messageId}`),
    );
    expect(m!.mediaStatus).toBe('available');
    const stored = await h.storage.getBuffer(`objects/${c.orgId}/message_attachment/${m!.mediaObjectId}`);
    expect(stored.equals(jpeg)).toBe(false); // envelope-encrypted at rest
  });

  it('POST /patients/{id}/media/send (iPhone payload): consent checked, sent with the media, audited', async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), randomBytes(300)]);
    g.media.set('wa-media-2', { bytes: jpeg, mime: 'image/jpeg' });
    await webhook(
      inboundWebhook({ from: HELENA_PHONE.slice(1), image: { id: 'wa-media-2', mime: 'image/jpeg' } }),
    );
    const job = h.jobs.take('messaging.media_fetch').at(-1)!;
    await fetchInboundMedia(
      h.services,
      {
        scan: () => Promise.resolve({ clean: true, signature: null, engine: 't' }),
        processImage: (i) =>
          Promise.resolve({ original: i, contentType: 'image/jpeg', width: 1, height: 1, derivatives: [] }),
      },
      (job.data as { messageId: string }).messageId,
    );
    const [m] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${(job.data as { messageId: string }).messageId}`),
    );
    await expectCode(
      call(
        h,
        'patients.media.send',
        { patientId: helena, mediaId: m!.mediaObjectId, note: 'Sua foto' },
        { session: pro, tenant: tenant() },
      ),
      'consent_required',
    );
    await call(
      h,
      'consents.record',
      { patientId: helena, purpose: 'media_sharing', textVersion: '2026-11' },
      { session: c.owner, tenant: tenant() },
    );
    const out = await call<{ messageId: string; channel: string }>(
      h,
      'patients.media.send',
      { patientId: helena, mediaId: m!.mediaObjectId, note: 'Sua foto' },
      { session: pro, tenant: tenant() },
    );
    expect(out.channel).toBe('whatsapp');
    await drainSends();
    expect(g.sent().at(-1)).toMatchObject({ type: 'image' });
    expect(g.calls.some((x) => /\/media$/.test(x.path))).toBe(true);
    expect(await auditCount(h, { action: 'patients.media.send', outcome: 'success' })).toBe(1);
  });

  it('messages to the platform number without a clinic are routed by a platform person', async () => {
    const other = await clinicFixture(h, { founder: c.founder });
    await webhook(
      inboundWebhook({ from: '5511900009999', name: 'Desconhecido', text: 'Olá, quero agendar' }),
    );
    const list = await call<{ items: { id: string; text: string }[] }>(
      h,
      'messaging.unrouted.list',
      {},
      { session: c.founder },
    );
    const item = list.items.find((x) => x.text === 'Olá, quero agendar')!;
    expect(item).toBeDefined();
    await expectCode(
      call(
        h,
        'messaging.unrouted.route',
        { unroutedId: item.id, clinicId: other.clinicId },
        { session: c.founder },
      ),
      'channel_not_connected',
    );
    const routed = await call<{ conversationId: string }>(
      h,
      'messaging.unrouted.route',
      { unroutedId: item.id, clinicId: c.clinicId },
      { session: c.founder },
    );
    expect((await conversationsOf(rec, 'new')).items.map((x) => x.id)).toContain(routed.conversationId);
    // The routing code in a first message reaches the clinic directly.
    const ch = await call<{ routingCode: string; startLink: string }>(
      h,
      'messaging.channel.get',
      {},
      { session: mgr, tenant: tenant() },
    );
    expect(ch.startLink).toContain(encodeURIComponent(ch.routingCode));
    await webhook(inboundWebhook({ from: '5511900008888', text: `${ch.routingCode} Olá!` }));
    expect(
      (await conversationsOf(rec, 'new')).items.some((x) => x.preview?.text === `${ch.routingCode} Olá!`),
    ).toBe(true);
  });

  it('a clinic asking the platform for help on WhatsApp becomes a support ticket, answered back to the clinic', async () => {
    const helpClinic = await clinicFixture(h, { founder: c.founder });
    const clinicPhone = '+5511900007777';
    await db((tx) =>
      tx.execute(
        sql`update clinics set phone_bidx = ${h.services.crypto.blindIndex('phone', clinicPhone)} where id = ${helpClinic.clinicId}`,
      ),
    );
    const tickets = () =>
      db((tx) =>
        tx.execute<{ id: string; organization_id: string; clinic_id: string; channel: string; subject: string; status: string }>(
          sql`select id, organization_id, clinic_id, channel, subject, status from support_tickets where organization_id = ${helpClinic.orgId} order by created_at`,
        ),
      ).then((r) => r.rows);
    await webhook(inboundWebhook({ from: '5511900007777', text: 'A agenda não abre desde hoje cedo\nJá reiniciei o celular' }));
    await webhook(inboundWebhook({ from: '5511900007777', text: 'Alguma novidade?' }));
    const [ticket, ...more] = await tickets();
    expect(more).toHaveLength(0);
    expect(ticket).toMatchObject({ clinic_id: helpClinic.clinicId, channel: 'whatsapp', subject: 'A agenda não abre desde hoje cedo' });
    const msgs = await db((tx) => tx.execute(sql`select 1 from support_messages where ticket_id = ${ticket!.id}`));
    expect(msgs.rows).toHaveLength(2);
    const unrouted = await call<{ items: { text: string }[] }>(h, 'messaging.unrouted.list', {}, { session: c.founder });
    expect(unrouted.items.some((x) => x.text === 'Alguma novidade?')).toBe(false);

    // The platform answers; with no signed-in requester, the clinic's people who follow support hear it.
    await call(h, 'platform.ticket.reply', { ticketId: ticket!.id, body: 'Corrigimos: pode abrir a agenda de novo.', visibility: 'public' }, { session: c.founder });
    const told = await notificationsFor(helpClinic.owner.userId, 'network.support');
    expect(told.at(-1)?.link).toBe(`/ajuda/chamados/${ticket!.id}`);
  });

  it('a platform person turns an unrouted message into a support ticket', async () => {
    const owner = await clinicFixture(h, { founder: c.founder });
    await webhook(inboundWebhook({ from: '5511900006666', text: 'Sou da clínica, o sistema caiu' }));
    const item = (
      await call<{ items: { id: string; text: string }[] }>(h, 'messaging.unrouted.list', {}, { session: c.founder })
    ).items.find((x) => x.text === 'Sou da clínica, o sistema caiu')!;
    await expectCode(
      call(h, 'messaging.unrouted.to_support_ticket', { unroutedId: item.id, organizationId: owner.orgId }, { session: rec }),
      'permission_denied',
    );
    await expectCode(
      call(h, 'messaging.unrouted.to_support_ticket', { unroutedId: item.id, organizationId: '00000000-0000-4000-8000-000000000000' }, { session: c.founder }),
      'not_found',
    );
    const t = await call<{ ticketId: string; number: number }>(
      h,
      'messaging.unrouted.to_support_ticket',
      { unroutedId: item.id, organizationId: owner.orgId },
      { session: c.founder },
    );
    expect(t.number).toBeGreaterThan(0);
    const [row] = (
      await db((tx) => tx.execute<{ organization_id: string; subject: string }>(sql`select organization_id, subject from support_tickets where id = ${t.ticketId}`))
    ).rows;
    expect(row).toEqual({ organization_id: owner.orgId, subject: 'Sou da clínica, o sistema caiu' });
    const left = await call<{ items: { id: string }[] }>(h, 'messaging.unrouted.list', {}, { session: c.founder });
    expect(left.items.map((x) => x.id)).not.toContain(item.id);
    await expectCode(
      call(h, 'messaging.unrouted.to_support_ticket', { unroutedId: item.id, organizationId: null }, { session: c.founder }),
      'invalid_state',
    );
    expect(await auditCount(h, { action: 'messaging.unrouted.to_support_ticket', outcome: 'success' })).toBe(1);
    await expectCode(
      call(h, 'messaging.unrouted.to_support_ticket', { unroutedId: '00000000-0000-4000-8000-000000000000', organizationId: null }, { session: c.founder }),
      'not_found',
    );
  });
});

describe('the clinic’s own number (Embedded Signup) and its templates', () => {
  it('connects through the OAuth code: token encrypted, number registered and subscribed', async () => {
    const other = await clinicFixture(h, { founder: c.founder });
    await stepUp(h, other.owner);
    const start = await call<{ url: string }>(
      h,
      'messaging.channel.signup_start',
      {},
      { session: other.owner, tenant: other.tenant },
    );
    const state = new URL(start.url).searchParams.get('state')!;
    expect(new URL(start.url).searchParams.get('config_id')).toBe('test-config');
    await expectCode(
      call(
        h,
        'messaging.channel.signup_complete',
        { code: 'abc123', state: `${state}x` },
        { session: other.owner, tenant: other.tenant },
      ),
      'token_invalid',
    );
    const ch = await call<{ mode: string; status: string; displayPhoneNumber: string }>(
      h,
      'messaging.channel.signup_complete',
      { code: 'abc123', state },
      { session: other.owner, tenant: other.tenant },
    );
    expect(ch).toMatchObject({ mode: 'own', status: 'connected', displayPhoneNumber: '+55 11 4000-0000' });
    expect(g.calls.some((x) => x.path === `/${OWN_NUMBER}/register`)).toBe(true);
    expect(g.calls.some((x) => x.path === '/waba-own/subscribed_apps' && x.method === 'POST')).toBe(true);
    const [acc] = (
      await db((tx) =>
        tx.execute<{ access_token_ciphertext: string }>(
          sql`select access_token_ciphertext from whatsapp_accounts where clinic_id = ${other.clinicId}`,
        ),
      )
    ).rows;
    expect(acc!.access_token_ciphertext).not.toContain('own-business-token');
    // Inbound on the own number lands in that clinic; replies go with the clinic's token and are not billed.
    await webhook(inboundWebhook({ phoneNumberId: OWN_NUMBER, from: '5511977770000', text: 'Oi' }));
    const conv = (
      await call<{ items: { id: string }[] }>(
        h,
        'messaging.conversations.list',
        {},
        { session: other.owner, tenant: other.tenant },
      )
    ).items[0]!;
    const s = await call<{ messageId: string }>(
      h,
      'messaging.messages.send',
      { conversationId: conv.id, text: 'Olá!' },
      { session: other.owner, tenant: other.tenant },
    );
    await drainSends();
    expect(g.calls.filter((x) => x.path === `/${OWN_NUMBER}/messages`).at(-1)!.auth).toBe(
      'Bearer own-business-token',
    );
    const [m] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${s.messageId}`),
    );
    expect(m!.meterKey).toBeNull();
    // Templates of the own number: submitted, then rejected by Meta (the managers are told).
    const t = await call<{ id: string }>(
      h,
      'messaging.templates.create',
      {
        key: 'lembrete',
        name: 'lembrete_consulta',
        language: 'pt_BR',
        category: 'utility',
        bodyText: 'Olá {{1}}, sua consulta é {{2}}.',
        submit: true,
      },
      { session: other.owner, tenant: other.tenant },
    );
    const meta = g.templates.find((x) => x.name === 'lembrete_consulta')!;
    await webhook(templateWebhook(meta.id, 'REJECTED', 'INVALID_FORMAT'));
    const list = await call<{ items: { id: string; status: string; rejectionReason: string | null }[] }>(
      h,
      'messaging.templates.list',
      {},
      { session: other.owner, tenant: other.tenant },
    );
    expect(list.items.find((x) => x.id === t.id)).toMatchObject({
      status: 'rejected',
      rejectionReason: 'INVALID_FORMAT',
    });
    expect((await notificationsFor(other.owner.userId, 'messaging.channel_issue')).length).toBe(1);
    const synced = await call<{ updated: number }>(
      h,
      'messaging.templates.sync',
      {},
      { session: other.owner, tenant: other.tenant },
    );
    expect(synced.updated).toBeGreaterThan(0);
    await call(
      h,
      'messaging.channel.disconnect',
      { reason: 'troca de número' },
      { session: other.owner, tenant: other.tenant },
    );
    const [gone] = (
      await db((tx) =>
        tx.execute<{ access_token_ciphertext: string | null; status: string }>(
          sql`select access_token_ciphertext, status from whatsapp_accounts where clinic_id = ${other.clinicId}`,
        ),
      )
    ).rows;
    expect(gone).toEqual({ access_token_ciphertext: null, status: 'disconnected' });
  });
});

describe('Secretary AI suggestions (law 8: people decide)', () => {
  it('drafts a reply and proposals; a person sends it and confirms the proposal, which runs as that person', async () => {
    const conv = (await conversationsOf(rec, 'mine')).items[0]!;
    h.ai.push(() => ({
      content: [
        {
          type: 'tool_use',
          id: 'tu1',
          name: 'suggest_reply',
          input: {
            reply: 'Claro! Na sexta temos 10:30 ou 15:00. Qual fica melhor?',
            intent: null,
            confidence: 0.2,
            actions: [
              {
                actionId: 'messaging.conversations.assign',
                input: { conversationId: conv.id, userId: mgr.userId },
                rationale: 'A gerente cuida de remarcações.',
              },
              { actionId: 'not.an.action', input: {}, rationale: 'x' },
            ],
          },
        } as never,
      ],
    }));
    const s = await call<{
      id: string;
      text: string;
      proposals: { id: string; actionId: string; status: string }[];
    }>(h, 'messaging.suggestions.create', { conversationId: conv.id }, { session: rec, tenant: tenant() });
    expect(s.text).toContain('sexta');
    expect(s.proposals).toHaveLength(1);
    const prompt = JSON.stringify(h.ai.requests.at(-1)!.messages);
    expect(prompt).not.toContain('5511912340002');
    const sent = await call<{ edited: boolean }>(
      h,
      'messaging.suggestions.send',
      { suggestionId: s.id, text: 'Claro! Na sexta temos 10:30 ou 15:00. Qual prefere?' },
      { session: rec, tenant: tenant() },
    );
    expect(sent.edited).toBe(true);
    await drainSends();
    // The professional cannot even see the conversation; the receptionist confirms and it runs as her.
    await expectCode(
      call(
        h,
        'messaging.suggestions.decide',
        { suggestionId: s.id, proposalId: s.proposals[0]!.id, decision: 'confirm' },
        { session: pro, tenant: tenant() },
      ),
      'permission_denied',
    );
    const done = await call<{ status: string }>(
      h,
      'messaging.suggestions.decide',
      { suggestionId: s.id, proposalId: s.proposals[0]!.id, decision: 'confirm' },
      { session: rec, tenant: tenant() },
    );
    expect(done.status).toBe('executed');
    const after = await call<{ assignedTo: { id: string } | null }>(
      h,
      'messaging.conversations.get',
      { conversationId: conv.id },
      { session: mgr, tenant: tenant() },
    );
    expect(after.assignedTo?.id).toBe(mgr.userId);
    await expectCode(
      call(
        h,
        'messaging.suggestions.decide',
        { suggestionId: s.id, proposalId: s.proposals[0]!.id, decision: 'confirm' },
        { session: rec, tenant: tenant() },
      ),
      'proposal_not_pending',
    );
    const ledger = await db((tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from spend_ledger where meter_key like 'ai.tokens.%'`,
      ),
    );
    expect(ledger.rows[0]!.n).toBeGreaterThan(0);
    expect(await auditCount(h, { action: 'messaging.suggestions.send' })).toBe(1);
  });
});
