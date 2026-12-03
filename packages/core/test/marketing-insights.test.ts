import type Anthropic from '@anthropic-ai/sdk';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, type Harness, type Session } from './harness';

/**
 * Business AI: the deterministic detectors on a fixture clinic (each with its evidence and the exact
 * place to act), snoozing, the Daily Briefing, and the metered AI that only explains or drafts when a
 * person asks for it, after seeing the maximum cost.
 */
let h: Harness;
let c: ClinicFixture;
let mgr: Session;
let rec: Session;
let fin: Session;
let pro: Session;
const DAY = 86_400_000;
const P: Record<'due' | 'recent' | 'lapsed' | 'booked', string> = { due: '', recent: '', lapsed: '', booked: '' };
let toxin: string;
let filler: string;

interface Insight {
  key: string;
  kind: string;
  severity: string;
  params: Record<string, string | number>;
  evidence: { key: string; value: number; format: string }[];
  items: { label: string; value: number; amountCents?: number; currency?: string; href: string }[];
  action: { kind: string; href: string } | null;
  snoozedUntil: string | null;
}

const t = () => c.tenant;
const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
const list = (s: Session = mgr) => call<{ items: Insight[]; generatedAt: string }>(h, 'marketing.insights.list', {}, { session: s, tenant: t() });
const byKey = (items: Insight[], key: string) => items.find((i) => i.key === key)!;
const ev = (i: Insight, key: string) => i.evidence.find((e) => e.key === key)?.value;

const toolUse = (name: string, input: unknown) => ({ type: 'tool_use', id: `tu_${name}`, name, input, caller: { type: 'direct' } }) as unknown as Anthropic.ToolUseBlock;

let seq = 0;
async function session(patientId: string, procedureId: string, daysAgo: number, status: 'completed' | 'no_show' = 'completed') {
  const at = new Date(Date.now() - daysAgo * DAY);
  await db((tx) =>
    tx.execute(sql`insert into treatment_sessions (organization_id, clinic_id, patient_id, number, procedure_id, starts_at, ends_at, status, completed_at)
      values (${c.orgId}, ${c.clinicId}, ${patientId}, ${++seq}, ${procedureId}, ${at.toISOString()}::timestamptz, ${new Date(at.getTime() + 3_600_000).toISOString()}::timestamptz, ${status},
        ${status === 'completed' ? new Date(at.getTime() + 3_600_000).toISOString() : null}::timestamptz)`),
  );
  if (status === 'completed') await db((tx) => tx.execute(sql`update patients set last_visit_at = greatest(coalesce(last_visit_at, '-infinity'), ${at.toISOString()}::timestamptz) where id = ${patientId}`));
}

beforeAll(async () => {
  h = await createHarness('mkt_insights');
  c = await clinicFixture(h);
  mgr = await c.member('unit_manager', 'mgr@ins.test', 'Gerente Carla');
  rec = await c.member('reception', 'rec@ins.test', 'Rita Recepção');
  fin = await c.member('finance', 'fin@ins.test', 'Fábio Financeiro');
  pro = await c.member('professional', 'pro@ins.test', 'Dra. Paula');
  toxin = (await call<{ id: string }>(h, 'procedures.create', { name: 'Toxina terço superior', category: 'toxin', durationMinutes: 45, price: { amountCents: 150_000, currency: 'BRL' } }, { session: c.owner, tenant: t() })).id;
  filler = (await call<{ id: string }>(h, 'procedures.create', { name: 'Preenchimento labial', category: 'filler', durationMinutes: 60, price: { amountCents: 250_000, currency: 'BRL' } }, { session: c.owner, tenant: t() })).id;
  const mk = async (name: string) => (await call<{ id: string }>(h, 'patients.create', { fullName: name, contacts: [{ kind: 'email', value: `${name.split(' ')[0]!.toLowerCase()}@example.com` }] }, { session: c.owner, tenant: t() })).id;
  P.due = await mk('Débora Devida');
  P.recent = await mk('Renata Recente');
  P.lapsed = await mk('Lara Sumida');
  P.booked = await mk('Bruna Agendada');
  // Toxin 130 days ago (every ~120 days): due. The same, but with a visit booked: not due.
  await session(P.due, toxin, 130);
  await session(P.booked, toxin, 130);
  await db((tx) => tx.execute(sql`update patients set next_visit_at = now() + interval '10 days' where id = ${P.booked}`));
  // A regular (every ~100 days) who has not come for 200: churn risk.
  for (const d of [400, 300, 200]) await session(P.lapsed, filler, d);
  // Recent: 8 toxin sessions and 2 no-shows in the last 30 days.
  for (let d = 2; d <= 11; d++) await session(P.recent, toxin, d, d === 4 || d === 7 ? 'no_show' : 'completed');
  for (const [meterKey, unitPriceCents] of [['ai.tokens.input', 3000], ['ai.tokens.output', 15_000]] as const) {
    await call(h, 'platform.usage_price.set', { meterKey, unitPriceCents, unitCostCents: unitPriceCents / 2, perQuantity: 1_000_000 }, { session: c.founder });
  }
}, 120_000);
afterAll(() => h.close());

describe('detectors (deterministic, no cost)', () => {
  it('maintenance due per category, with the reachable counts and a pre-filled campaign', async () => {
    const { items } = await list();
    const tox = byKey(items, 'maintenance_due:toxin');
    expect(tox).toMatchObject({ severity: 'attention', params: { category: 'toxin', count: 1, every: 120 } });
    expect(ev(tox, 'due')).toBe(1);
    expect(ev(tox, 'reachableEmail')).toBe(0); // nobody opted in: counted, never messaged
    expect(tox.action).toEqual({ kind: 'create_campaign', href: '/marketing/campanhas/nova?modelo=manutencao&categoria=toxin' });
    const fil = byKey(items, 'maintenance_due:filler');
    expect(fil).toMatchObject({ severity: 'info', params: { count: 0 }, action: null });
  });

  it('churn risk: regulars well past their usual rhythm with nothing booked', async () => {
    const r = byKey((await list()).items, 'churn_risk');
    expect(r).toMatchObject({ severity: 'attention', params: { count: 1 }, action: { href: '/marketing/campanhas/nova?modelo=reativacao' } });
  });

  it('no-show trend over 30 days, pointing at the reminder settings', async () => {
    const r = byKey((await list()).items, 'no_show_trend');
    expect(r.params).toMatchObject({ rate: 20, previous: 0, count: 2, trend: 'up' });
    expect(r.severity).toBe('attention');
    expect(r.action).toEqual({ kind: 'open_agenda_settings', href: '/agenda/configuracoes?secao=lembretes' });
    expect(ev(r, 'appointments')).toBe(10);
  });

  it('returning-patient rate against the previous 90 days', async () => {
    const r = byKey((await list()).items, 'returning_rate');
    expect(r.params).toMatchObject({ rate: 0, previous: 0, total: 1, trend: 'flat' });
    expect(r.severity).toBe('info');
  });

  it('top procedures with revenue estimated from the price list', async () => {
    const r = byKey((await list()).items, 'top_procedures');
    expect(r.items).toEqual([{ label: 'Toxina terço superior', value: 8, amountCents: 1_200_000, currency: 'BRL', href: `/marketing/publicos/novo?procedimento=${toxin}` }]);
    expect(r.action).toEqual({ kind: 'create_segment', href: `/marketing/publicos/novo?procedimento=${toxin}` });
  });

  it('idle capacity: without working hours it points at the professionals; with hours, at the idlest day', async () => {
    let r = byKey((await list()).items, 'idle_capacity');
    expect(r.params.state).toBe('no_hours');
    expect(r.action).toEqual({ kind: 'open_agenda_settings', href: '/agenda/configuracoes?secao=profissionais' });
    await db(async (tx) => {
      const prof = await tx.execute<{ id: string }>(sql`insert into agenda_professionals (organization_id, clinic_id, user_id) values (${c.orgId}, ${c.clinicId}, ${pro.userId}) returning id`);
      for (let wd = 0; wd <= 6; wd++)
        await tx.execute(sql`insert into agenda_working_hours (organization_id, clinic_id, professional_id, weekday, start_time, end_time) values (${c.orgId}, ${c.clinicId}, ${prof.rows[0]!.id}, ${wd}, '09:00', '18:00')`);
    });
    r = byKey((await list()).items, 'idle_capacity');
    expect(r.params.state).toBe('ok');
    expect(r.severity).toBe('attention');
    expect(r.params.idle).toBe(100);
    expect(r.action!.href).toMatch(/^\/agenda\?dia=\d{4}-\d{2}-\d{2}$/);
  });

  it('reception and professionals read insights; finance does not by default (default deny)', async () => {
    for (const s of [rec, pro]) expect((await list(s)).items.length).toBeGreaterThan(5);
    await expectCode(list(fin), 'permission_denied');
  });
});

describe('snooze and the Daily Briefing', () => {
  it('a person with insight.manage snoozes an insight (audited) and restores it', async () => {
    await expectCode(call(h, 'marketing.insights.snooze', { key: 'churn_risk', days: 7 }, { session: rec, tenant: t() }), 'permission_denied');
    await expectCode(call(h, 'marketing.insights.snooze', { key: 'nao_existe', days: 7 }, { session: mgr, tenant: t() }), 'not_found');
    const s = await call<{ snoozedUntil: string }>(h, 'marketing.insights.snooze', { key: 'churn_risk', days: 7, reason: 'já estamos ligando para elas' }, { session: mgr, tenant: t() });
    expect(new Date(s.snoozedUntil).getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
    expect(byKey((await list()).items, 'churn_risk').snoozedUntil).toBe(s.snoozedUntil);
    const brief = await call<{ items: { kind: string; href: string; source: string }[] }>(h, 'briefing.daily', { clinicId: c.clinicId }, { session: c.owner, tenant: t() });
    const mine = brief.items.filter((i) => i.kind.startsWith('marketing.'));
    expect(mine.map((i) => i.kind).sort()).toEqual(['marketing.maintenance_due', 'marketing.no_show_trend']);
    expect(mine.find((i) => i.kind === 'marketing.maintenance_due')!.href).toBe('/marketing?insight=maintenance_due%3Atoxin');
    await call(h, 'marketing.insights.restore', { key: 'churn_risk' }, { session: mgr, tenant: t() });
    expect(byKey((await list()).items, 'churn_risk').snoozedUntil).toBeNull();
    await expectCode(call(h, 'marketing.insights.restore', { key: 'churn_risk' }, { session: mgr, tenant: t() }), 'not_found');
    expect(await auditCount(h, { action: 'marketing.insights.snooze', outcome: 'success' })).toBe(1);
    expect(await auditCount(h, { action: 'marketing.insights.restore', outcome: 'success' })).toBe(1);
  });
});

describe('the AI explains and drafts only when asked, after the maximum cost is shown (laws 8 and 15)', () => {
  it('estimates the maximum cost; a person without marketing.ai.use cannot run it', async () => {
    const e = await call<{ maxAmountCents: number; currency: string; priced: boolean; available: boolean }>(h, 'marketing.narrative.estimate', {}, { session: mgr, tenant: t() });
    expect(e).toMatchObject({ currency: 'BRL', priced: true, available: true });
    expect(e.maxAmountCents).toBeGreaterThan(0);
    await expectCode(call(h, 'marketing.narrative.create', { acceptedMaxCents: e.maxAmountCents }, { session: rec, tenant: t() }), 'permission_denied');
    expect(h.ai.requests).toHaveLength(0);
  });

  it('refuses when the cost grew past what the person accepted; nothing is spent', async () => {
    const r = await expectCode(call(h, 'marketing.narrative.create', { acceptedMaxCents: 0 }, { session: mgr, tenant: t() }), 'conflict');
    expect(r.details.reason).toBe('estimate_changed');
    expect(h.ai.requests).toHaveLength(0);
  });

  it('explains the numbers (insight keys only, no patient data), metered; the narrative is kept encrypted', async () => {
    const e = await call<{ maxAmountCents: number }>(h, 'marketing.narrative.estimate', {}, { session: mgr, tenant: t() });
    h.ai.push(() => ({
      content: [toolUse('present_narrative', { headline: 'Manutenções pendentes', summary: 'Uma paciente está no prazo da toxina.', priorities: [{ insightKey: 'maintenance_due:toxin', why: 'Prazo vencido.' }, { insightKey: 'inventado', why: 'Uma chave que não existe.' }] })],
    }));
    const r = await call<{ status: string; costCents: number; narrative: { priorities: { insightKey: string }[] } | null }>(h, 'marketing.narrative.create', { acceptedMaxCents: e.maxAmountCents }, { session: mgr, tenant: t() });
    expect(r.status).toBe('completed');
    expect(r.narrative!.priorities.map((p) => p.insightKey)).toEqual(['maintenance_due:toxin']);
    const prompt = JSON.stringify(h.ai.requests.at(-1));
    expect(prompt).not.toContain('Débora');
    expect(prompt).not.toContain('@example.com');
    const row = await db((tx) => tx.execute<{ output_ciphertext: string }>(sql`select output_ciphertext from marketing_ai_runs where kind = 'narrative'`));
    expect(row.rows[0]!.output_ciphertext).not.toContain('Manutenções');
    const ledger = await db((tx) => tx.execute(sql`select 1 from spend_ledger where organization_id = ${c.orgId} and meter_key like 'ai.tokens.%'`));
    expect(ledger.rows.length).toBeGreaterThan(0);
    const latest = await call<{ run: { narrative: { headline: string } } | null }>(h, 'marketing.narrative.latest', {}, { session: rec, tenant: t() });
    expect(latest.run!.narrative.headline).toBe('Manutenções pendentes');
  });

  it("the Founder's kill switch stops AI calls", async () => {
    await call(h, 'platform.kill_switch.activate', { scopeType: 'organization', organizationId: c.orgId, reason: 'pausa geral' }, { session: c.founder });
    await expectCode(call(h, 'marketing.narrative.create', { acceptedMaxCents: 1_000_000 }, { session: mgr, tenant: t() }), 'spend_paused');
    await call(h, 'platform.kill_switch.release', { scopeType: 'organization', organizationId: c.orgId }, { session: c.founder });
  });

  it('drafts a campaign for a person to edit; invalid drafts are discarded; using one marks the campaign as AI-assisted', async () => {
    const segment = (await call<{ id: string }>(h, 'marketing.segments.create', { name: 'Toxina vencida', clinicId: c.clinicId, filters: { procedureCategories: ['toxin'], dueForMaintenance: true } }, { session: mgr, tenant: t() })).id;
    const req = { segmentId: segment, channel: 'email', goal: 'Lembrar da manutenção da toxina' };
    const e = await call<{ maxAmountCents: number }>(h, 'marketing.ai_draft.estimate', req, { session: mgr, tenant: t() });
    h.ai.push(() => ({ content: [toolUse('present_campaign_draft', { name: 'Hora da manutenção', emailSubject: 'Oi {apelido}', emailBody: 'x', rationale: 'r' })] }));
    const bad = await call<{ status: string; errorCode: string; draft: unknown }>(h, 'marketing.ai_draft.create', { ...req, acceptedMaxCents: e.maxAmountCents }, { session: mgr, tenant: t() });
    expect(bad).toMatchObject({ status: 'failed', errorCode: 'invalid_answer', draft: null });
    h.ai.push(() => ({ content: [toolUse('present_campaign_draft', { name: 'Hora da manutenção', emailSubject: '{primeiro_nome}, sua manutenção', emailBody: 'Olá, {primeiro_nome}! Já faz uns meses. A {clinica} tem horários.', rationale: 'Lembrete gentil.' })] }));
    const ok = await call<{ id: string; status: string; draft: { emailSubject: string; emailBody: string; name: string } }>(h, 'marketing.ai_draft.create', { ...req, acceptedMaxCents: e.maxAmountCents }, { session: mgr, tenant: t() });
    expect(ok.status).toBe('completed');
    const campaign = await call<{ aiAssisted: boolean; status: string }>(h, 'marketing.campaigns.create', { name: ok.draft.name, segmentId: segment, channel: 'email', emailSubject: ok.draft.emailSubject, emailBody: ok.draft.emailBody, aiRunId: ok.id }, { session: mgr, tenant: t() });
    expect(campaign).toMatchObject({ aiAssisted: true, status: 'draft' });
    expect(await auditCount(h, { action: 'marketing.ai_draft.create', outcome: 'success' })).toBe(2);
  });
});

describe('settings', () => {
  it('only the owner level configures intervals and the send window; changes are audited', async () => {
    const input = { categoryIntervals: { toxin: 150 }, procedureIntervals: {}, sendDays: [1, 2, 3, 4, 5], sendFrom: '09:00', sendUntil: '19:00', ratePerMinute: 20, frequencyCapDays: 10, attributionDays: 21 };
    await expectCode(call(h, 'marketing.settings.update', input, { session: mgr, tenant: { orgId: c.orgId } }), 'permission_denied');
    await expectCode(call(h, 'marketing.settings.update', { ...input, sendUntil: '08:00' }, { session: c.owner, tenant: { orgId: c.orgId } }), 'validation_failed');
    const s = await call<{ categoryIntervals: Record<string, number> }>(h, 'marketing.settings.update', input, { session: c.owner, tenant: { orgId: c.orgId } });
    expect(s.categoryIntervals).toEqual({ toxin: 150 });
    // 130 days ago is no longer due with a 150-day rhythm; filler is no longer tracked.
    const items = (await list()).items;
    expect(byKey(items, 'maintenance_due:toxin').params.count).toBe(0);
    expect(items.find((i) => i.key === 'maintenance_due:filler')).toBeUndefined();
    expect(await auditCount(h, { action: 'marketing.settings.update', outcome: 'success' })).toBe(1);
  });
});
