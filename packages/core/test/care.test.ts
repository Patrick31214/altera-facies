import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { careAssessments, careCheckins, carePlans, messages, withContext } from '@af/db';
import {
  assessReply,
  completePlans,
  DEFAULT_PROTOCOLS,
  deliverMessage,
  dispatchDue,
  escalateAlerts,
  executeAction,
  matchRedFlags,
  processWebhookEvent,
  receiveWhatsAppWebhook,
  registry,
  startPlans,
  careZonedInstant,
} from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { inboundWebhook, startFakeGraph, type FakeGraph } from './fake-graph';
import {
  auditCount,
  call,
  createHarness,
  expectCode,
  request,
  stepUp,
  type Harness,
  type Session,
} from './harness';

let h: Harness;
let g: FakeGraph;
let c: ClinicFixture;
let pro: Session;
let mgr: Session;
let procedureId: string;
const PHONE = '+5511987652222';

const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) =>
  withContext(h.services.db, { scope: 'system' }, fn);
const tenant = () => c.tenant;

async function webhook(w: { raw: Buffer; signature: string }) {
  const r = await receiveWhatsAppWebhook(h.services, w.raw, w.signature);
  return processWebhookEvent(h.services, r.eventId);
}
async function drainSends() {
  for (const j of h.jobs.take('messaging.send'))
    await deliverMessage(h.services, (j.data as { messageId: string }).messageId);
}
async function notificationsFor(userId: string, category: string) {
  return (
    await db((tx) =>
      tx.execute<{ link: string; priority: string }>(
        sql`select link, priority from notifications where user_id = ${userId} and category = ${category}`,
      ),
    )
  ).rows;
}

/** A patient, a filler session today and the professional's record of it (optionally signed). */
async function treated(
  name: string,
  phone: string,
  opts: { consent?: boolean; sign?: boolean; startsAt?: Date } = {},
) {
  const patientId = (
    await call<{ id: string }>(
      h,
      'patients.create',
      {
        fullName: name,
        contacts: [
          { kind: 'phone', value: phone, isPrimary: true, whatsapp: true },
          { kind: 'email', value: `${name.split(' ')[0]!.toLowerCase()}@example.com` },
        ],
        responsibleProfessionalId: pro.userId,
      },
      { session: c.owner, tenant: tenant() },
    )
  ).id;
  if (opts.consent !== false)
    for (const purpose of ['messaging', 'care_followup'])
      await call(
        h,
        'consents.record',
        { patientId, purpose, textVersion: '2026-11' },
        { session: c.owner, tenant: tenant() },
      );
  const session = await call<{ id: string }>(
    h,
    'sessions.create',
    {
      patientId,
      procedureId,
      startsAt: (opts.startsAt ?? new Date(h.services.now().getTime() - 3_600_000)).toISOString(),
      professionalId: pro.userId,
    },
    { session: pro, tenant: tenant() },
  );
  const record = await call<{ id: string }>(
    h,
    'records.create',
    { sessionId: session.id, notes: 'Preenchimento labial, 1 ml. Sem intercorrências.', applications: [] },
    { session: pro, tenant: tenant() },
  );
  if (opts.sign !== false) {
    await stepUp(h, pro);
    await call(h, 'records.sign', { recordId: record.id }, { session: pro, tenant: tenant() });
  }
  return { patientId, sessionId: session.id, recordId: record.id };
}

const planOf = async (recordId: string) =>
  (
    await db((tx) =>
      tx
        .select()
        .from(carePlans)
        .where(sql`${carePlans.recordId} = ${recordId}`),
    )
  )[0]!;

beforeAll(async () => {
  h = await createHarness('care');
  g = await startFakeGraph();
  c = await clinicFixture(h);
  pro = await c.member('professional', 'pro@care.test', 'Dra. Marina');
  mgr = await c.member('unit_manager', 'mgr@care.test', 'Gerente Carla');
  await stepUp(h, c.owner);
  await call(h, 'messaging.channel.use_platform', {}, { session: c.owner, tenant: tenant() });
  await call(h, 'care.protocols.install_defaults', {}, { session: c.owner, tenant: { orgId: c.orgId } });
  procedureId = (
    await call<{ id: string }>(
      h,
      'procedures.create',
      { name: 'Preenchimento labial', category: 'filler', durationMinutes: 60 },
      { session: c.owner, tenant: { orgId: c.orgId } },
    )
  ).id;
  await stepUp(h, mgr);
  await call(
    h,
    'messaging.settings.update',
    { escalationUserIds: [mgr.userId], emergencyPhone: '+5511940028922' },
    { session: mgr, tenant: tenant() },
  );
  // The platform number's approved templates for messages outside the 24-hour window.
  for (const [key, name] of [
    ['care_checkin', 'acompanhamento'],
    ['care_instructions', 'orientacoes'],
  ] as const) {
    const t = await call<{ id: string }>(
      h,
      'messaging.templates.create',
      { key, name, language: 'pt_BR', category: 'utility', bodyText: 'Olá, {{1}}! Aqui é a {{2}}.' },
      { session: c.founder },
    );
    await db((tx) => tx.execute(sql`update whatsapp_templates set status = 'approved' where id = ${t.id}`));
  }
});
afterAll(async () => {
  await g.close();
  await h.close();
});

describe('care protocols', () => {
  it('suggested protocols are installed once and red-flag words match whole words, accents ignored', async () => {
    const list = await call<{ items: { key: string; steps: { day: number }[] }[] }>(
      h,
      'care.protocols.list',
      {},
      { session: pro, tenant: tenant() },
    );
    expect(list.items.map((p) => p.key).sort()).toEqual(['bioestimulador', 'preenchedor', 'toxina']);
    expect(list.items.find((p) => p.key === 'preenchedor')!.steps.map((s) => s.day)).toEqual([0, 1, 2, 3, 5]);
    expect(
      (
        await call<{ installed: number }>(
          h,
          'care.protocols.install_defaults',
          {},
          { session: c.owner, tenant: { orgId: c.orgId } },
        )
      ).installed,
    ).toBe(0);
    const plan = {
      protocolSnapshot: {
        redFlagRules: [{ category: 'vascular_occlusion', keywords: ['mancha roxa', 'palidez'] }],
      },
    } as never;
    expect(matchRedFlags(plan, 'Estou com uma MANCHA ROXA no lábio')).toEqual(['vascular_occlusion']);
    expect(matchRedFlags(plan, 'Palidez perto do nariz')).toEqual(['vascular_occlusion']);
    expect(matchRedFlags(plan, 'tudo bem, sem manchas')).toEqual([]);
    await expectCode(
      call(
        h,
        'care.protocols.create',
        { ...DEFAULT_PROTOCOLS[0], key: 'novo_protocolo' },
        { session: pro, tenant: { orgId: c.orgId } },
      ),
      'permission_denied',
    );
  });

  it('local times in the clinic’s zone become exact instants (São Paulo is UTC−3)', () => {
    expect(careZonedInstant('2026-12-01', '09:00', 'America/Sao_Paulo').toISOString()).toBe(
      '2026-12-01T12:00:00.000Z',
    );
    expect(careZonedInstant('2026-07-01', '09:00', 'Europe/Lisbon').toISOString()).toBe(
      '2026-07-01T08:00:00.000Z',
    );
  });
});

describe('Care AI follow-up, day 0 to day 5 (screen 12)', () => {
  let julia: Awaited<ReturnType<typeof treated>>;

  it('a record waits for its signature; signing starts the plan, which schedules the protocol', async () => {
    julia = await treated('Júlia Prado', PHONE, { sign: false });
    expect((await planOf(julia.recordId)).status).toBe('pending_signature');
    await stepUp(h, pro);
    await call(h, 'records.sign', { recordId: julia.recordId }, { session: pro, tenant: tenant() });
    expect((await planOf(julia.recordId)).status).toBe('starting');
    expect(await startPlans(h.services)).toBe(1);
    const plan = await planOf(julia.recordId);
    expect(plan.status).toBe('active');
    const checkins = await db((tx) =>
      tx
        .select()
        .from(careCheckins)
        .where(sql`${careCheckins.planId} = ${plan.id}`)
        .orderBy(careCheckins.scheduledAt),
    );
    expect(checkins.map((k) => k.day)).toEqual([0, 1, 2, 3, 5]);
    expect(checkins.slice(1).every((k) => k.scheduledAt.toISOString().endsWith('T12:00:00.000Z'))).toBe(true); // 09:00 in São Paulo
  });

  it('due check-ins go through the messenger (template outside the window), metered, and the conversation is marked Care AI', async () => {
    await call(
      h,
      'platform.usage_price.set',
      { meterKey: 'whatsapp.message.utility', unitPriceCents: 7 },
      { session: c.founder },
    );
    const r = await dispatchDue(h.services);
    expect(r).toEqual({ sent: 1, failed: 0 });
    await drainSends();
    const out = g.sent().at(-1)!;
    expect(out).toMatchObject({ to: PHONE.slice(1), type: 'template' });
    expect(out.body.template).toMatchObject({ name: 'orientacoes' });
    const plan = await planOf(julia.recordId);
    const conv = await call<{ items: { id: string; care: { planId: string; day: number } | null }[] }>(
      h,
      'messaging.conversations.list',
      { filter: 'care' },
      { session: mgr, tenant: tenant() },
    );
    expect(conv.items[0]!.care).toMatchObject({ planId: plan.id, day: 0 });
    const ledger = await db((tx) =>
      tx.execute<{ amount_cents: number }>(
        sql`select amount_cents from spend_ledger where meter_key = 'whatsapp.message.utility'`,
      ),
    );
    expect(ledger.rows.length).toBe(1);
    // Day 1 at 09:00 local: the dispatcher sends it when it is due, never before.
    expect(await dispatchDue(h.services)).toEqual({ sent: 0, failed: 0 });
  });

  it('a reply with red-flag words is urgent at once: holding message, urgent notice to the named professional, alert', async () => {
    await webhook(
      inboundWebhook({ from: PHONE.slice(1), text: 'Oi, estou com uma mancha arroxeada e palidez no lábio' }),
    );
    const plan = await planOf(julia.recordId);
    const [a] = await db((tx) =>
      tx
        .select()
        .from(careAssessments)
        .where(sql`${careAssessments.planId} = ${plan.id}`),
    );
    expect(a).toMatchObject({ level: 'urgent', source: 'rule', status: 'open', assignedUserId: pro.userId });
    expect(a!.categories).toContain('vascular_occlusion');
    expect(plan).toMatchObject({ alertLevel: 'urgent', openAlerts: 1 });
    const notices = await notificationsFor(pro.userId, 'care.red_flag');
    expect(notices).toEqual([{ link: `/cuidados/${plan.id}?alerta=${a!.id}`, priority: 'urgent' }]);
    await drainSends();
    const holding = g.sent().at(-1)!;
    expect(JSON.stringify(holding.body)).toContain('+5511940028922');
    const [m] = await db((tx) =>
      tx
        .select()
        .from(messages)
        .where(sql`${messages.id} = ${a!.holdingMessageId}`),
    );
    expect(m).toMatchObject({ authorType: 'care_ai', autoRule: 'care:holding' });
    const dash = await call<{ alerts: { urgent: number }; openAlerts: { id: string }[] }>(
      h,
      'care.dashboard',
      {},
      { session: pro, tenant: tenant() },
    );
    expect(dash.alerts.urgent).toBe(1);
    // Nobody took it: it escalates to the clinic's manager, then to the organization.
    h.advance(11 * 60_000);
    expect(await escalateAlerts(h.services)).toBe(1);
    expect((await notificationsFor(mgr.userId, 'care.escalated')).length).toBe(1);
    expect(await escalateAlerts(h.services)).toBe(0);
    h.advance(11 * 60_000);
    expect(await escalateAlerts(h.services)).toBe(1);
    // level 1 already reached the owner (organization-wide grant); level 2 is the organization's managers.
    expect((await notificationsFor(c.owner.userId, 'care.escalated')).length).toBe(2);
    // The professional takes it and resolves it with a note.
    await call(
      h,
      'care.alerts.acknowledge',
      { alertId: a!.id },
      { session: pro, tenant: { orgId: c.orgId } },
    );
    await expectCode(
      call(
        h,
        'care.alerts.resolve',
        { alertId: a!.id, note: 'ok' },
        { session: pro, tenant: { orgId: c.orgId } },
      ),
      'validation_failed',
    );
    await call(
      h,
      'care.alerts.resolve',
      { alertId: a!.id, note: 'Paciente avaliada na clínica, hialuronidase aplicada.' },
      { session: pro, tenant: { orgId: c.orgId } },
    );
    expect(await planOf(julia.recordId)).toMatchObject({ alertLevel: 'none', openAlerts: 0 });
    const detail = await call<{
      assessments: { resolution: string | null; acknowledgedBy: { name: string } | null }[];
    }>(h, 'care.plans.get', { planId: plan.id }, { session: pro, tenant: { orgId: c.orgId } });
    expect(detail.assessments[0]).toMatchObject({
      resolution: 'Paciente avaliada na clínica, hialuronidase aplicada.',
      acknowledgedBy: { name: 'Dra. Marina' },
    });
  });

  it('other replies are classified by the AI from a minimised prompt; it never diagnoses or writes to the patient', async () => {
    await webhook(
      inboundWebhook({
        from: PHONE.slice(1),
        text: 'Está um pouco inchado e meio frio, Júlia aqui, meu telefone é 11 98765-2222',
      }),
    );
    const job = h.jobs.take('care.assess').at(-1)!;
    h.ai.push(() => ({
      content: [
        {
          type: 'tool_use',
          id: 't1',
          name: 'report_assessment',
          input: {
            level: 'urgent',
            categories: ['vascular_occlusion'],
            explanation: 'Relata frio na região tratada, possível sinal de oclusão.',
          },
        } as never,
      ],
    }));
    const out = await assessReply(
      h.services,
      (job.data as { messageId: string }).messageId,
      (job.data as { planId: string }).planId,
    );
    expect(out).toEqual({ level: 'urgent', source: 'ai' });
    const prompt = JSON.stringify(h.ai.requests.at(-1)!.messages);
    expect(prompt).not.toContain('98765');
    expect(prompt).toContain('[telefone]');
    expect(JSON.stringify(h.ai.requests.at(-1)!.system)).toContain('do NOT diagnose');
    const plan = await planOf(julia.recordId);
    const list = await db((tx) =>
      tx
        .select()
        .from(careAssessments)
        .where(sql`${careAssessments.planId} = ${plan.id} and ${careAssessments.source} = 'ai'`),
    );
    expect(list[0]!.model).toBe('scripted-model');
    expect(await auditCount(h, { action: 'care.assessment.create' })).toBeGreaterThanOrEqual(2);
    // Without the AI (unavailable, paused…) a person reviews the reply: never left unanswered.
    await webhook(inboundWebhook({ from: PHONE.slice(1), text: 'Tenho uma dúvida sobre a pomada' }));
    const j2 = h.jobs.take('care.assess').at(-1)!;
    expect(await assessReply(h.services, (j2.data as { messageId: string }).messageId, plan.id)).toEqual({
      level: 'attention',
      source: 'fallback',
    });
    expect((await notificationsFor(pro.userId, 'care.reply')).length).toBeGreaterThan(0);
  });

  it('no consent: the plan does not start and the professional is told', async () => {
    const p = await treated('Sem Consentimento', '+5511987653333', { consent: false });
    await startPlans(h.services);
    expect((await planOf(p.recordId)).status).toBe('no_consent');
    expect((await notificationsFor(pro.userId, 'care.plan_issue')).length).toBe(1);
  });

  it('own grants: a professional sees the plans they are responsible for; managers see the unit', async () => {
    const other = await c.member('professional', 'pro2@care.test', 'Dr. Outro');
    expect(
      (
        await call<{ items: unknown[] }>(
          h,
          'care.plans.list',
          { filter: 'all' },
          { session: other, tenant: tenant() },
        )
      ).items,
    ).toHaveLength(0);
    expect(
      (
        await call<{ items: unknown[] }>(
          h,
          'care.plans.list',
          { filter: 'all' },
          { session: mgr, tenant: tenant() },
        )
      ).items.length,
    ).toBeGreaterThan(0);
    const plan = await planOf(julia.recordId);
    await expectCode(
      call(h, 'care.plans.get', { planId: plan.id }, { session: other, tenant: { orgId: c.orgId } }),
      'permission_denied',
    );
    await expectCode(
      call(
        h,
        'care.plans.cancel',
        { planId: plan.id, reason: 'teste' },
        { session: pro, tenant: { orgId: c.orgId } },
      ),
      'invalid_state',
    );
  });

  it('a record signed long after the procedure skips the past steps; finished plans complete', async () => {
    const p = await treated('Assinada Depois', '+5511987654444', {
      startsAt: new Date(h.services.now().getTime() - 10 * 86_400_000),
    });
    await startPlans(h.services);
    const plan = await planOf(p.recordId);
    const checkins = await db((tx) =>
      tx
        .select()
        .from(careCheckins)
        .where(sql`${careCheckins.planId} = ${plan.id}`),
    );
    expect(
      checkins
        .filter((k) => k.status === 'skipped')
        .map((k) => k.day)
        .sort(),
    ).toEqual([1, 2, 3, 5]);
    await dispatchDue(h.services);
    await drainSends();
    h.advance(25 * 3_600_000);
    await db((tx) =>
      tx.execute(
        sql`update care_checkins set scheduled_at = now() - interval '2 days' where plan_id = ${plan.id}`,
      ),
    );
    expect(await completePlans(h.services)).toBeGreaterThanOrEqual(1);
    expect((await planOf(p.recordId)).status).toBe('completed');
  });

  it('the portal’s Care AI chat: the patient sees today’s step and answers (patient principal)', async () => {
    const plan = await planOf(julia.recordId);
    const base = {
      services: h.services,
      actor: null,
      tenant: { orgId: null, clinicId: null },
      request: request(),
      locale: 'pt-BR' as const,
      patient: {
        accountId: '01900000-0000-7000-8000-0000000000aa',
        sessionId: '01900000-0000-7000-8000-0000000000bb',
        patients: [{ orgId: c.orgId, patientId: julia.patientId }],
        locale: 'pt-BR' as const,
      },
    };
    const view = (
      await executeAction(registry.get('care.portal.plans')!, { patientId: julia.patientId }, base)
    ).output as {
      items: {
        id: string;
        current: unknown;
        messages: { from: string; automatic: boolean; label: string | null }[];
      }[];
    };
    expect(view.items[0]!.id).toBe(plan.id);
    expect(
      view.items[0]!.messages.some((m) => m.from === 'clinic' && m.automatic && m.label === 'Care AI'),
    ).toBe(true);
    const r = (
      await executeAction(
        registry.get('care.portal.reply')!,
        { patientId: julia.patientId, planId: plan.id, text: 'Estou com falta de ar' },
        base,
      )
    ).output as { messageId: string };
    const [a] = await db((tx) =>
      tx
        .select()
        .from(careAssessments)
        .where(sql`${careAssessments.messageId} = ${r.messageId}`),
    );
    expect(a).toMatchObject({ level: 'urgent', source: 'rule' });
    expect(a!.categories).toContain('allergic_reaction');
    // Another patient's plan is not reachable.
    await expectCode(
      executeAction(
        registry.get('care.portal.reply')!,
        { patientId: julia.patientId, planId: '01900000-0000-7000-8000-0000000000cc', text: 'x' },
        base,
      ),
      'not_found',
    );
  });
});
