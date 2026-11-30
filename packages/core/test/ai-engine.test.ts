import { sql } from 'drizzle-orm';
import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { maskText, minimise, Pseudonymiser, toolNameOf } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, type Harness, type Session } from './harness';

let h: Harness;
let c: ClinicFixture;
let rec: Session;

type Reply = {
  conversationId: string;
  messageId: string;
  text: string | null;
  blocks: { type: string; title: string }[];
  proposals: { id: string; actionId: string; status: string; summary: string }[];
  suggestions: string[];
  cost: { amountCents: number; currency: string } | null;
};

const toolUse = (id: string, name: string, input: unknown): Anthropic.ToolUseBlock => ({ type: 'tool_use', id, name, input, caller: { type: 'direct' } }) as unknown as Anthropic.ToolUseBlock;
const text = (t: string): Anthropic.TextBlock => ({ type: 'text', text: t, citations: null }) as Anthropic.TextBlock;

beforeAll(async () => {
  h = await createHarness('aiengine');
  c = await clinicFixture(h);
  rec = await c.member('reception', 'rec@ai.test', 'Rita');
  // Founder prices for the AI meters (per 1M tokens).
  for (const [meterKey, unitPriceCents] of [['ai.tokens.input', 2000], ['ai.tokens.output', 10_000]] as const) {
    await call(h, 'platform.usage_price.set', { meterKey, unitPriceCents, unitCostCents: unitPriceCents / 2, perQuantity: 1_000_000 }, { session: c.founder });
  }
});
afterAll(() => h.close());

describe('AI engine (laws 8, 15, 17)', () => {
  it('reads as the person, proposes without executing, shows cards, meters every call', async () => {
    let toolsSeen: string[] = [];
    h.ai
      .push((req) => {
        toolsSeen = req.tools.map((t) => t.name);
        expect(req.system[0]?.cache_control).toEqual({ type: 'ephemeral' });
        expect(req.tools[req.tools.length - 1]?.cache_control).toEqual({ type: 'ephemeral' });
        return { content: [text('Vou verificar.'), toolUse('t1', toolNameOf('notifications.list'), { limit: 5 }), toolUse('t2', toolNameOf('org.clinic.update'), { input: { clinicId: c.clinicId, name: 'Hack' }, rationale: 'teste' })] };
      })
      .push((req) => {
        const results = (req.messages[req.messages.length - 1]!.content as Anthropic.ToolResultBlockParam[]);
        expect(results[0]?.is_error).toBeUndefined();
        expect(results[1]?.is_error).toBe(true); // reception may not touch units: the tool is not even offered
        return { content: [toolUse('t3', toolNameOf('platform.usage_price.set'), { input: { meterKey: 'ai.credit', unitPriceCents: 1 }, rationale: 'x' })] };
      })
      .push(() => ({ content: [text('Tudo certo.'), toolUse('t4', 'present_answer', { blocks: [{ type: 'list', title: 'Retornos', items: [{ title: 'Helena', subtitle: null, link: '/pacientes/1' }] }], suggestions: ['Estoque de amanhã?'] })] }))
      .push(() => ({ content: [text('Pronto.')], usage: { inputTokens: 500_000, outputTokens: 100_000, cacheReadTokens: 10, cacheWriteTokens: 0 } }));
    const reply = await call<Reply>(h, 'copilot.messages.create', { message: 'Quais notificações tenho?', streamId: 'stream-123456' }, { session: rec, tenant: c.tenant });
    expect(toolsSeen).toContain(toolNameOf('notifications.list'));
    expect(toolsSeen).not.toContain(toolNameOf('org.clinic.update'));
    expect(toolsSeen).not.toContain(toolNameOf('platform.kill_switch.activate'));
    expect(toolsSeen).toContain('present_answer');
    expect(reply.text).toBe('Pronto.');
    expect(reply.blocks).toEqual([{ type: 'list', title: 'Retornos', items: [{ title: 'Helena', subtitle: null, link: '/pacientes/1' }] }]);
    expect(reply.suggestions).toEqual(['Estoque de amanhã?']);
    expect(reply.proposals).toEqual([]);
    // 4 calls metered: 3×(1000 in, 200 out) + (500k in, 100k out) at the Founder's prices.
    const ledger = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ meter_key: string; q: string; a: string }>(sql`select meter_key, sum(quantity)::text q, sum(amount_cents)::text a from spend_ledger where organization_id = ${c.orgId} group by meter_key order by meter_key`),
    );
    expect(ledger.rows).toEqual([
      { meter_key: 'ai.tokens.cache_read', q: '10', a: '0' },
      { meter_key: 'ai.tokens.input', q: '503000', a: expect.any(String) as string },
      { meter_key: 'ai.tokens.output', q: '100600', a: expect.any(String) as string },
    ]);
    expect(reply.cost?.amountCents).toBeGreaterThan(0);
    expect(h.realtime.published.some((p) => p.event.type === 'ai.stream' && (p.event.data as { streamId: string }).streamId === 'stream-123456')).toBe(true);
  });

  it('creates proposals that wait for a human; a conversation continues and reads back', async () => {
    const owner = c.owner;
    h.ai
      .push(() => ({ content: [toolUse('p1', toolNameOf('org.clinic.update'), { input: { clinicId: c.clinicId, name: 'Aurora Centro' }, rationale: 'Nome incompleto.' })] }))
      .push((req) => {
        const r = req.messages[req.messages.length - 1]!.content as Anthropic.ToolResultBlockParam[];
        expect(String(r[0]?.content)).toContain('NOT been executed');
        return { content: [text('Preparei a alteração para você confirmar.')] };
      });
    const reply = await call<Reply>(h, 'copilot.messages.create', { message: 'Renomeie a unidade', inputMode: 'voice' }, { session: owner, tenant: c.tenant });
    expect(reply.proposals).toHaveLength(1);
    expect(reply.proposals[0]).toMatchObject({ actionId: 'org.clinic.update', status: 'pending' });
    const clinic = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ name: string }>(sql`select name from clinics where id = ${c.clinicId}`));
    expect(clinic.rows[0]?.name).toBe('Centro'); // nothing executed

    h.ai.push((req) => {
      expect(req.messages.length).toBe(5); // user, assistant(tool), user(result), assistant, user
      return { content: [text('Sim, é a unidade Centro.')] };
    });
    const second = await call<Reply>(h, 'copilot.messages.create', { conversationId: reply.conversationId, message: 'É a Centro?' }, { session: owner, tenant: c.tenant });
    expect(second.conversationId).toBe(reply.conversationId);
    const conv = await call<{ messages: { role: string; text: string | null; proposals: unknown[] }[] }>(h, 'copilot.conversations.get', { conversationId: reply.conversationId }, { session: owner, tenant: c.tenant });
    expect(conv.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Renomeie a unidade'],
      ['assistant', 'Preparei a alteração para você confirmar.'],
      ['user', 'É a Centro?'],
      ['assistant', 'Sim, é a unidade Centro.'],
    ]);
    expect(conv.messages[1]?.proposals).toHaveLength(1);
    // Private: another person cannot read or continue it.
    await expectCode(call(h, 'copilot.conversations.get', { conversationId: reply.conversationId }, { session: rec, tenant: c.tenant }), 'not_found');
    await expectCode(call(h, 'copilot.messages.create', { conversationId: reply.conversationId, message: 'oi' }, { session: rec, tenant: c.tenant }), 'not_found');
    const list = await call<{ items: { id: string }[] }>(h, 'copilot.conversations.list', {}, { session: owner, tenant: c.tenant });
    expect(list.items.map((i) => i.id)).toContain(reply.conversationId);
    // The content is encrypted at rest.
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ c: string }>(sql`select content_ciphertext c from ai_messages where conversation_id = ${reply.conversationId} limit 1`));
    expect(raw.rows[0]?.c).toMatch(/^v1\./);
  });

  it('the Founder\'s kill switch stops the AI before any model call (law 15)', async () => {
    await call(h, 'platform.kill_switch.activate', { scopeType: 'organization', organizationId: c.orgId, reason: 'Teste de pausa' }, { session: c.founder });
    const before = h.ai.requests.length;
    await expectCode(call(h, 'copilot.messages.create', { message: 'oi' }, { session: rec, tenant: c.tenant }), 'spend_paused');
    expect(h.ai.requests.length).toBe(before);
    await call(h, 'platform.kill_switch.release', { scopeType: 'organization', organizationId: c.orgId, reason: 'Fim do teste' }, { session: c.founder });
  });

  it('refusals and an unconfigured model never fake an answer', async () => {
    h.ai.push(() => ({ content: [], stopReason: 'refusal' }));
    await expectCode(call(h, 'copilot.messages.create', { message: 'x' }, { session: rec, tenant: c.tenant }), 'ai_refused');
    await expectCode(call(h, 'copilot.messages.create', { message: 'x' }, { session: rec, tenant: c.tenant }), 'ai_unavailable'); // script exhausted
  });

  it('stops after the tool budget', async () => {
    for (let i = 0; i < 6; i++) h.ai.push(() => ({ content: [toolUse(`l${i}`, toolNameOf('notifications.list'), {})] }));
    const reply = await call<Reply>(h, 'copilot.messages.create', { message: 'loop' }, { session: rec, tenant: c.tenant });
    expect(reply.text).toBeNull();
  });
});

describe('prompt minimisation', () => {
  it('drops identifiers, masks patterns and pseudonymises patient names reversibly', () => {
    const p = new Pseudonymiser(Buffer.alloc(32, 1), 'conv-1');
    const out = minimise({ patient: { displayName: 'Helena Duarte', cpf: '123.456.789-09', phone: '+5511999998888', age: 42 }, note: 'ligar 11 99999-8888 ou helena@ex.com, CPF 123.456.789-09', professional: { displayName: 'Dra. Marina' } }, p) as Record<string, Record<string, unknown>>;
    expect(out.patient).toEqual({ displayName: expect.stringMatching(/^Paciente·[0-9A-F]{4}$/) as string, age: 42 });
    expect(out.note).toBe('ligar [telefone] ou [e-mail], CPF [CPF]');
    expect(out.professional).toEqual({ displayName: 'Dra. Marina' });
    const token = out.patient!.displayName as string;
    expect(p.reidentify(`Retorno de ${token} amanhã`)).toBe('Retorno de Helena Duarte amanhã');
    expect(new Pseudonymiser(Buffer.alloc(32, 1), 'conv-1').token('helena duarte')).toBe(token);
    expect(minimise({ items: [{ id: 'x', displayName: 'Ana' }] }, p, '', true)).toEqual({ items: [{ id: 'x', displayName: expect.stringMatching(/^Paciente·/) as string }] });
    expect(maskText('CEP 01310-100')).toBe('CEP [CEP]');
  });
});
