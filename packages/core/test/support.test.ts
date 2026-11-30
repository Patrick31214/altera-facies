import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import type Anthropic from '@anthropic-ai/sdk';
import { NotConfiguredAiClient, addSlaMinutes, bindNetworkNotifier, bindSupportReplySuggester, createTicketFromChannel, platformReplySuggester, scanSupport, slaState, autoSuggestNewTickets, type NetworkNotification, type Services } from '../src/index';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let owner: Session;
let otherOwner: Session;
let carla: Session;
let tiago: Session;
let orgId: string;
let otherOrgId: string;
let categoryId: string;
const notes: NetworkNotification[] = [];

type Ticket = { id: string; number: number; status: string; priority: string; assigneeName: string | null; canRate: boolean; canReply: boolean; messages: { authorType: string; body: string }[] };
type Detail = {
  id: string;
  status: string;
  assigneeUserId: string | null;
  escalationLevel: number;
  firstResponseSla: string;
  context: Record<string, unknown>;
  diagnostics: string[];
  messages: { visibility: string; body: string; authorType: string }[];
  suggestions: { id: string; status: string; body: string | null; article: { ref: string } | null }[];
  suggestionsAvailable: boolean;
  relatedArticles: { slug: string }[];
};

const accept = async (link: string, name: string) =>
  call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(link)![1]!, displayName: name, password: STRONG_PASSWORD });

async function platformMember(email: string, name: string, keys: string[]): Promise<Session> {
  const inv = await call<{ link: string }>(h, 'team.invitation.create', { email, displayName: name, grants: keys.map((permissionKey) => ({ permissionKey, scopeType: 'platform' })) }, { session: founder });
  await accept(inv.link, name);
  return signIn(h, email);
}

async function clinicOwner(name: string, email: string): Promise<{ orgId: string; session: Session }> {
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(h, 'platform.organization.create', { name, clinics: [{ name: `${name} Centro`, city: 'São Paulo', region: 'SP' }], owner: { email, displayName: `Dona ${name}` } }, { session: founder });
  await accept(o.ownerInvitationLink, `Dona ${name}`);
  return { orgId: o.organizationId, session: await signIn(h, email) };
}

beforeAll(async () => {
  h = await createHarness('support');
  bindNetworkNotifier((_tx, _s, n) => {
    notes.push(n);
    return Promise.resolve();
  });
  founder = await makeFounder(h);
  ({ orgId, session: owner } = await clinicOwner('Aurora', 'owner@aurora.com.br'));
  ({ orgId: otherOrgId, session: otherOwner } = await clinicOwner('Sorriso', 'owner@sorriso.com.br'));
  carla = await platformMember('carla@altera.local', 'Carla Nunes', ['platform.ticket.read', 'platform.ticket.reply', 'platform.ticket.manage']);
  tiago = await platformMember('tiago@altera.local', 'Tiago Lima', ['platform.ticket.read', 'platform.ticket.reply']);
  await stepUp(h, founder);
  const cat = await call<{ id: string }>(h, 'platform.support_category.save', { key: 'whatsapp', name: { 'pt-BR': 'WhatsApp', en: 'WhatsApp', es: 'WhatsApp' }, defaultPriority: 'high', displayOrder: 4 }, { session: founder });
  categoryId = cat.id;
  await call(h, 'platform.support_agent.set', { userId: carla.userId, level: 'lead' }, { session: founder });
  await call(h, 'platform.support_agent.set', { userId: tiago.userId, level: 'agent', leadUserId: carla.userId }, { session: founder });
});
afterAll(() => h.close());

describe('SLA calendar', () => {
  it('counts business hours in the support time zone and classifies targets', () => {
    // Friday 17:30 São Paulo + 60 business minutes → Monday 09:30.
    const fri = new Date('2026-12-04T20:30:00Z');
    expect(addSlaMinutes(fri, 60, true).toISOString()).toBe('2026-12-07T12:30:00.000Z');
    expect(addSlaMinutes(fri, 60, false).toISOString()).toBe('2026-12-04T21:30:00.000Z');
    // Sunday morning starts on Monday at 09:00.
    expect(addSlaMinutes(new Date('2026-12-06T12:00:00Z'), 30, true).toISOString()).toBe('2026-12-07T12:30:00.000Z');
    const c = new Date('2026-12-01T12:00:00Z');
    const due = new Date('2026-12-01T13:00:00Z');
    expect(slaState(c, due, null, new Date('2026-12-01T12:10:00Z'))).toBe('ok');
    expect(slaState(c, due, null, new Date('2026-12-01T12:50:00Z'))).toBe('at_risk');
    expect(slaState(c, due, null, new Date('2026-12-01T13:10:00Z'))).toBe('breached');
    expect(slaState(c, due, new Date('2026-12-01T12:30:00Z'), new Date())).toBe('met');
    expect(slaState(c, due, new Date('2026-12-01T13:30:00Z'), new Date())).toBe('breached');
  });
});

describe('a clinic opens a ticket from the help page', () => {
  let ticket: Ticket;

  it('creates it with the category’s priority, context, diagnostics and a named owner', async () => {
    const cats = await call<{ items: { id: string; name: string }[] }>(h, 'support.category.list', {}, { session: owner, tenant: { orgId } });
    expect(cats.items.map((c) => c.name)).toContain('WhatsApp');
    ticket = await call<Ticket>(h, 'support.ticket.create', { categoryId, subject: 'Conexão do WhatsApp pendente', body: 'Queremos usar nosso próprio número no WhatsApp, mas a conexão fica "pendente".' }, { session: owner, tenant: { orgId } });
    expect(ticket).toMatchObject({ status: 'open', priority: 'high', canReply: true, canRate: false });
    expect(ticket.assigneeName).not.toBeNull();
    const d = await call<Detail>(h, 'platform.ticket.get', { ticketId: ticket.id }, { session: carla });
    expect(d.context).toMatchObject({ organizationName: 'Aurora', city: 'São Paulo' });
    expect(d.diagnostics).toContain('no_subscription');
    expect([carla.userId, tiago.userId]).toContain(d.assigneeUserId);
    expect(notes.some((n) => n.kind === 'ticket.created' || n.kind === 'ticket.assigned')).toBe(true);
    // The body is encrypted at rest.
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ b: string }>(sql`select body_ciphertext as b from support_messages where ticket_id = ${ticket.id}`));
    expect(raw.rows[0]!.b).toMatch(/^v1\./);
  });

  it('is isolated per clinic (and per row-level security)', async () => {
    await expectCode(call(h, 'support.ticket.get', { ticketId: ticket.id }, { session: otherOwner, tenant: { orgId: otherOrgId } }), 'not_found');
    const theirs = await call<{ items: unknown[] }>(h, 'support.ticket.list', {}, { session: otherOwner, tenant: { orgId: otherOrgId } });
    expect(theirs.items).toHaveLength(0);
    const visible = await withContext(h.services.db, { scope: 'tenant', orgId: otherOrgId }, (tx) => tx.execute(sql`select 1 from support_tickets where id = ${ticket.id}`));
    expect(visible.rows).toHaveLength(0);
    await expectCode(call(h, 'platform.ticket.list', {}, { session: owner }), 'permission_denied');
  });

  it('the team answers with a macro and an internal note the clinic never sees', async () => {
    const macro = await call<{ id: string }>(h, 'platform.macro.save', { name: 'Meta pendente', body: 'Olá {{customer_name}}! O número fica pendente até a Meta verificar a empresa (chamado #{{ticket_number}}). — {{agent_name}}', setStatus: 'pending_customer' }, { session: founder });
    await call(h, 'platform.ticket.reply', { ticketId: ticket.id, body: 'Cliente já tentou duas vezes; verificar a Meta.', visibility: 'internal' }, { session: carla });
    const d = await call<Detail>(h, 'platform.ticket.reply', { ticketId: ticket.id, macroId: macro.id }, { session: carla });
    expect(d.status).toBe('pending_customer');
    expect(d.firstResponseSla).toBe('met');
    expect(d.messages.map((m) => m.visibility)).toEqual(['public', 'internal', 'public']);
    expect(d.messages[2]!.body).toBe(`Olá Dona! O número fica pendente até a Meta verificar a empresa (chamado #${ticket.number}). — Carla`);
    const seen = await call<Ticket>(h, 'support.ticket.get', { ticketId: ticket.id }, { session: owner, tenant: { orgId } });
    expect(seen.messages.map((m) => m.authorType)).toEqual(['customer', 'agent']);
    expect(JSON.stringify(seen)).not.toContain('duas vezes');
    // Even with direct database access in the clinic's context, internal notes stay hidden.
    const rows = await withContext(h.services.db, { scope: 'tenant', orgId }, (tx) => tx.execute<{ visibility: string }>(sql`select visibility from support_messages where ticket_id = ${ticket.id}`));
    expect(rows.rows.map((r) => r.visibility)).toEqual(['public', 'public']);
    expect(notes.some((n) => n.kind === 'ticket.answered' && n.link === `/ajuda/chamados/${ticket.id}` && n.userIds.includes(owner.userId))).toBe(true);
  });

  it('resolves, reopens on the clinic’s reply, and is rated once', async () => {
    await call(h, 'platform.ticket.reply', { ticketId: ticket.id, body: 'Resolvido: verificação concluída.', status: 'resolved' }, { session: carla });
    let mine = await call<Ticket>(h, 'support.ticket.get', { ticketId: ticket.id }, { session: owner, tenant: { orgId } });
    expect(mine).toMatchObject({ status: 'resolved', canRate: true });
    mine = await call<Ticket>(h, 'support.ticket.reply', { ticketId: ticket.id, body: 'Voltou a ficar pendente.' }, { session: owner, tenant: { orgId } });
    expect(mine.status).toBe('open');
    await expectCode(call(h, 'support.ticket.rate', { ticketId: ticket.id, score: 5 }, { session: owner, tenant: { orgId } }), 'invalid_state');
    await call(h, 'support.ticket.resolve', { ticketId: ticket.id }, { session: owner, tenant: { orgId } });
    const rated = await call<{ satisfactionScore: number; canRate: boolean }>(h, 'support.ticket.rate', { ticketId: ticket.id, score: 2, comment: 'Demorou' }, { session: owner, tenant: { orgId } });
    expect(rated).toMatchObject({ satisfactionScore: 2, canRate: false });
    await expectCode(call(h, 'support.ticket.rate', { ticketId: ticket.id, score: 5 }, { session: owner, tenant: { orgId } }), 'conflict');
    expect(notes.some((n) => n.kind === 'ticket.low_rating')).toBe(true);
    const o = await call<{ metrics30d: { satisfactionAvg: number; ratings: number; firstResponseAvgSeconds: number | null } }>(h, 'platform.support.overview', {}, { session: carla });
    expect(o.metrics30d).toMatchObject({ satisfactionAvg: 2, ratings: 1 });
    expect(o.metrics30d.firstResponseAvgSeconds).not.toBeNull();
  });
});

describe('nobody is left unanswered', () => {
  it('assigns, detects breaches and escalates to the lead, then to the Founder', async () => {
    const t = await call<Ticket>(h, 'support.ticket.create', { subject: 'Erro no Estúdio 3D', body: 'Não abre.', priority: 'urgent' }, { session: owner, tenant: { orgId } });
    let d = await call<Detail>(h, 'platform.ticket.get', { ticketId: t.id }, { session: founder });
    // Make Tiago the owner, then let the 15-minute first-response target pass.
    d = await call<Detail>(h, 'platform.ticket.assign', { ticketId: t.id, userId: tiago.userId }, { session: carla });
    expect(d.assigneeUserId).toBe(tiago.userId);
    h.advance(20 * 60_000);
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update support_tickets set first_response_due_at = now() - interval '1 minute' where id = ${t.id}`));
    const r = await scanSupport(h.services);
    expect(r.firstResponseBreaches).toBeGreaterThanOrEqual(1);
    d = await call<Detail>(h, 'platform.ticket.get', { ticketId: t.id }, { session: founder });
    expect(d).toMatchObject({ assigneeUserId: carla.userId, escalationLevel: 1, firstResponseSla: 'breached' });
    expect(notes.some((n) => n.kind === 'ticket.sla_breached' && n.userIds.includes(carla.userId))).toBe(true);
    // "Escalar para líder" by Carla: no lead above her and no manager → the Founder.
    d = await call<Detail>(h, 'platform.ticket.escalate', { ticketId: t.id, reason: 'Precisa de decisão do Founder' }, { session: carla });
    expect(d.assigneeUserId).toBe(founder.userId);
    expect(d.messages.at(-1)).toMatchObject({ visibility: 'internal', body: 'Precisa de decisão do Founder' });
    const breached = await call<{ items: { id: string }[] }>(h, 'platform.ticket.list', { view: 'breached' }, { session: founder });
    expect(breached.items.map((x) => x.id)).toContain(t.id);
  });

  it('an unassigned ticket (nobody available) still gets a named owner', async () => {
    await call(h, 'platform.support_agent.set', { userId: tiago.userId, status: 'paused', leadUserId: carla.userId }, { session: founder });
    await call(h, 'platform.support_agent.set', { userId: carla.userId, status: 'offline', level: 'lead' }, { session: founder });
    const t = await call<Ticket>(h, 'support.ticket.create', { subject: 'Dúvida de cobrança', body: 'Como troco o cartão?' }, { session: owner, tenant: { orgId } });
    const d = await call<Detail>(h, 'platform.ticket.get', { ticketId: t.id }, { session: founder });
    expect(d.assigneeUserId).toBe(founder.userId);
    const o = await call<{ everyoneAnswered: boolean; team: { name: string; status: string }[] }>(h, 'platform.support.overview', {}, { session: founder });
    expect(o.everyoneAnswered).toBe(true);
    expect(o.team.map((x) => x.status).sort()).toEqual(['offline', 'paused']);
    await call(h, 'platform.support_agent.set', { userId: carla.userId, status: 'available', level: 'lead' }, { session: founder });
    await call(h, 'platform.support_agent.set', { userId: tiago.userId, status: 'available', leadUserId: carla.userId }, { session: founder });
    await expectCode(call(h, 'platform.support_agent.set', { userId: owner.userId }, { session: founder }), 'validation_failed');
    const removed = await call<{ reassigned: number }>(h, 'platform.support_agent.remove', { userId: tiago.userId, reason: 'saiu da equipe' }, { session: founder });
    expect(removed.reassigned).toBeGreaterThanOrEqual(0);
  });

  it('inbound channels create a ticket once per thread and append replies (Build 2 hook)', async () => {
    const a = await createTicketFromChannel(h.services, { organizationId: orgId, channel: 'whatsapp', subject: 'Mensagem no WhatsApp', body: 'Oi, preciso de ajuda', threadRef: 'wa:5511912345678' });
    const b = await createTicketFromChannel(h.services, { organizationId: orgId, channel: 'whatsapp', subject: 'Mensagem no WhatsApp', body: 'Alguém aí?', threadRef: 'wa:5511912345678' });
    expect(a.created).toBe(true);
    expect(b).toMatchObject({ created: false, ticketId: a.ticketId });
    const list = await call<{ items: { id: string }[]; counts: { byChannel: Record<string, number> } }>(h, 'platform.ticket.list', { channel: 'whatsapp' }, { session: founder });
    expect(list.items.map((x) => x.id)).toEqual([a.ticketId]);
    expect(list.counts.byChannel.whatsapp).toBe(1);
    const found = await call<{ items: { id: string }[] }>(h, 'platform.ticket.list', { q: `#${a.number}`, view: 'all' }, { session: founder });
    expect(found.items.map((x) => x.id)).toEqual([a.ticketId]);
  });
});

describe('knowledge base', () => {
  let articleId: string;
  it('drafts, publishes per locale, keeps history and searches in each language', async () => {
    const a = await call<{ id: string; ref: string }>(h, 'platform.kb.create', { slug: 'whatsapp-numero-pendente', categoryId, position: 2, title: 'Número do WhatsApp pendente', summary: 'Por que o número fica pendente', body: 'A Meta precisa verificar a empresa antes de ativar o número.' }, { session: founder });
    articleId = a.id;
    expect(a.ref).toBe('1.2');
    let list = await call<{ items: unknown[] }>(h, 'help.article.list', { q: 'pendente' }, { session: owner });
    expect(list.items).toHaveLength(0);
    await call(h, 'platform.kb.publish', { articleId, locale: 'pt-BR' }, { session: founder });
    await expectCode(call(h, 'platform.kb.publish', { articleId, locale: 'pt-BR' }, { session: founder }), 'invalid_state');
    await call(h, 'platform.kb.save_draft', { articleId, locale: 'en', title: 'WhatsApp number pending', summary: 'Why it stays pending', body: 'Meta must verify the business first.' }, { session: founder });
    await call(h, 'platform.kb.publish', { articleId, locale: 'en' }, { session: founder });
    await call(h, 'platform.kb.save_draft', { articleId, locale: 'pt-BR', title: 'Número do WhatsApp pendente', summary: 'Atualizado', body: 'A Meta precisa verificar a empresa; leva até 10 minutos.' }, { session: founder });
    await call(h, 'platform.kb.publish', { articleId, locale: 'pt-BR' }, { session: founder });
    const full = await call<{ history: { status: string; version: number }[] }>(h, 'platform.kb.get', { articleId }, { session: founder });
    expect(full.history.filter((v) => v.status === 'superseded')).toHaveLength(1);
    list = await call<{ items: { slug: string }[] }>(h, 'help.article.list', { q: 'verificar empresas' }, { session: owner });
    expect(list.items.map((x) => (x as { slug: string }).slug)).toEqual(['whatsapp-numero-pendente']);
    const en = await call<{ items: { title: string }[] }>(h, 'help.article.list', { q: 'verify business', locale: 'en' }, { session: owner });
    expect(en.items[0]!.title).toBe('WhatsApp number pending');
    const es = await call<{ title: string; locale: string; locales: string[] }>(h, 'help.article.get', { slug: 'whatsapp-numero-pendente', locale: 'es' }, { session: owner });
    expect(es).toMatchObject({ locale: 'pt-BR', locales: ['en', 'pt-BR'] });
    const pub = await call<{ items: { slug: string }[] }>(h, 'public.help.article_list', { locale: 'pt-BR' });
    expect(pub.items.map((x) => x.slug)).toContain('whatsapp-numero-pendente');
    await call(h, 'platform.kb.update', { articleId, audience: 'in_app' }, { session: founder });
    await expectCode(call(h, 'public.help.article_get', { slug: 'whatsapp-numero-pendente' }), 'not_found');
    await expectCode(call(h, 'platform.kb.create', { slug: 'x-y', title: 'Nope', body: 'x' }, { session: carla }), 'permission_denied');
  });

  it('unpublishes, trashes and restores', async () => {
    await call(h, 'platform.kb.unpublish', { articleId, locale: 'en', reason: 'texto antigo' }, { session: founder });
    await call(h, 'platform.kb.delete', { articleId, reason: 'reescrever' }, { session: founder });
    const trash = await call<{ items: { id: string }[] }>(h, 'platform.kb.list', { view: 'deleted' }, { session: founder });
    expect(trash.items.map((x) => x.id)).toEqual([articleId]);
    await call(h, 'platform.kb.restore', { articleId }, { session: founder });
  });

  it('keeps the guided tour state per person (skip and resume)', async () => {
    let t = await call<{ state: string; step: number }>(h, 'help.tour.get', {}, { session: owner });
    expect(t).toMatchObject({ state: 'not_started', step: 0 });
    t = await call(h, 'help.tour.update', { action: 'advance' }, { session: owner });
    t = await call(h, 'help.tour.update', { action: 'skip' }, { session: owner });
    expect(t).toMatchObject({ state: 'skipped', step: 1 });
    t = await call(h, 'help.tour.update', { action: 'resume' }, { session: owner });
    t = await call(h, 'help.tour.update', { action: 'back' }, { session: owner });
    expect(t).toMatchObject({ state: 'in_progress', step: 0 });
    t = await call(h, 'help.tour.update', { action: 'complete' }, { session: owner });
    expect(t.state).toBe('completed');
    t = await call(h, 'help.tour.update', { action: 'restart' }, { session: owner });
    expect(t).toMatchObject({ state: 'in_progress', step: 0 });
    expect((await call<{ state: string }>(h, 'help.tour.get', {}, { session: otherOwner })).state).toBe('not_started');
  });
});

describe('AI-suggested replies (a person decides)', () => {
  it('is unavailable while the platform AI is not configured (no API key)', async () => {
    const t = await call<Ticket>(h, 'support.ticket.create', { subject: 'Número pendente no WhatsApp', body: 'A Meta ainda não verificou a empresa?' }, { session: owner, tenant: { orgId } });
    const services = h.services as { -readonly [K in keyof Services]: Services[K] };
    const configured = services.ai;
    services.ai = new NotConfiguredAiClient();
    try {
      const d = await call<Detail>(h, 'platform.ticket.get', { ticketId: t.id }, { session: founder });
      expect(d.suggestionsAvailable).toBe(false);
      expect(d.relatedArticles.map((a) => a.slug)).toContain('whatsapp-numero-pendente');
      await expectCode(call(h, 'platform.ticket.suggest', { ticketId: t.id }, { session: founder }), 'ai_unavailable');
      expect(await autoSuggestNewTickets(h.services)).toBe(0);
    } finally {
      services.ai = configured;
    }
    bindSupportReplySuggester(null);
    const d = await call<Detail>(h, 'platform.ticket.get', { ticketId: t.id }, { session: founder });
    expect(d.suggestionsAvailable).toBe(false);
    await expectCode(call(h, 'platform.ticket.suggest', { ticketId: t.id }, { session: founder }), 'unsupported');
    bindSupportReplySuggester(platformReplySuggester);
  });

  it('drafts on the platform AI engine: identifiers masked, the article cited, tokens metered', async () => {
    await stepUp(h, founder);
    for (const [meterKey, unitPriceCents] of [['ai.tokens.input', 2000], ['ai.tokens.output', 10_000]] as const) {
      await call(h, 'platform.usage_price.set', { meterKey, unitPriceCents, unitCostCents: unitPriceCents / 2, perQuantity: 1_000_000 }, { session: founder });
    }
    const t = await call<Ticket>(h, 'support.ticket.create', { subject: 'WhatsApp pendente', body: 'Meu número 11 98765-4321 segue pendente; escrevam para ana@clinica.com.br' }, { session: owner, tenant: { orgId } });
    let prompt = '';
    h.ai.push((req) => {
      prompt = JSON.stringify(req.messages);
      const id = /article id=\\"([0-9a-f-]+)\\" ref=\\"1\.2\\"/.exec(prompt)?.[1] ?? null;
      return {
        content: [{ type: 'tool_use', id: 'r1', name: 'propose_reply', input: { body: 'Olá! A Meta ainda está verificando a empresa.', articleId: id }, caller: { type: 'direct' } } as unknown as Anthropic.ToolUseBlock],
        usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    });
    const d = await call<Detail>(h, 'platform.ticket.suggest', { ticketId: t.id }, { session: carla });
    expect(prompt).not.toContain('98765-4321');
    expect(prompt).not.toContain('ana@clinica.com.br');
    expect(prompt).toContain('[telefone]');
    const s = d.suggestions[0]!;
    expect(s).toMatchObject({ status: 'suggested', body: 'Olá! A Meta ainda está verificando a empresa.', article: { ref: '1.2' } });
    expect(d.messages.filter((m) => m.authorType === 'agent')).toHaveLength(0);
    const ledger = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ meter_key: string; q: number }>(sql`select meter_key, quantity as q from spend_ledger where idempotency_key like ${`support.suggestion:${s.id}:%`} order by meter_key`),
    );
    expect(ledger.rows).toEqual([
      { meter_key: 'ai.tokens.input', q: 1200 },
      { meter_key: 'ai.tokens.output', q: 300 },
    ]);
    // A model answer without the tool still becomes a draft; an empty one fails visibly.
    h.ai.push(() => ({ content: [{ type: 'text', text: '', citations: null }] }));
    const failed = await call<Detail>(h, 'platform.ticket.suggest', { ticketId: t.id }, { session: carla });
    expect(failed.suggestions[0]).toMatchObject({ status: 'failed', failureCode: 'ai_refused' });
  });

  it('suggests with the bound engine, meters credits, and only a person sends it', async () => {
    let seen: { articles: { ref: string }[] } | null = null;
    bindSupportReplySuggester((req) => {
      seen = req as never;
      return Promise.resolve({ body: `Olá! ${req.articles[0]?.title ?? ''}: a Meta precisa verificar a empresa.`, articleId: req.articles[0]?.id ?? null, model: 'test-model', credits: 3 });
    });
    await stepUp(h, founder);
    await call(h, 'platform.usage_price.set', { meterKey: 'ai.credit', unitPriceCents: 10, unitCostCents: 4 }, { session: founder });
    const t = await call<Ticket>(h, 'support.ticket.create', { subject: 'WhatsApp pendente de novo', body: 'O número segue pendente, a Meta verificou?' }, { session: owner, tenant: { orgId } });
    let d = await call<Detail>(h, 'platform.ticket.suggest', { ticketId: t.id }, { session: carla });
    expect(seen!.articles[0]!.ref).toBe('1.2');
    const s = d.suggestions[0]!;
    expect(s).toMatchObject({ status: 'suggested', article: { ref: '1.2' } });
    expect(d.messages.filter((m) => m.authorType === 'agent')).toHaveLength(0);
    const ledger = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ q: number; a: number }>(sql`select quantity as q, amount_cents as a from spend_ledger where idempotency_key = ${`support.suggestion:${s.id}`}`));
    expect(ledger.rows[0]).toMatchObject({ q: 3, a: 30 });
    d = await call<Detail>(h, 'platform.ticket.suggestion_decide', { ticketId: t.id, suggestionId: s.id, decision: 'edit', body: 'Olá! Já pedimos a verificação à Meta.' }, { session: carla });
    expect(d.messages.at(-1)).toMatchObject({ authorType: 'agent', body: 'Olá! Já pedimos a verificação à Meta.' });
    expect(d.suggestions[0]!.status).toBe('edited');
    await expectCode(call(h, 'platform.ticket.suggestion_decide', { ticketId: t.id, suggestionId: s.id, decision: 'send' }, { session: carla }), 'invalid_state');
    // A second suggestion, discarded.
    d = await call<Detail>(h, 'platform.ticket.suggest', { ticketId: t.id }, { session: carla });
    d = await call<Detail>(h, 'platform.ticket.suggestion_decide', { ticketId: t.id, suggestionId: d.suggestions[0]!.id, decision: 'discard' }, { session: carla });
    expect(d.suggestions[0]!.status).toBe('discarded');
  });

  it('the kill switch stops suggestions, and the Founder’s rule suggests only when on', async () => {
    const t = await call<Ticket>(h, 'support.ticket.create', { subject: 'Outra dúvida', body: 'WhatsApp pendente' }, { session: owner, tenant: { orgId } });
    expect(await autoSuggestNewTickets(h.services)).toBe(0);
    await call(h, 'platform.support.settings_save', { config: { assignment: 'round_robin', autoEscalate: true, autoSuggestOnNewTicket: true, reopenWindowDays: 7 } }, { session: founder });
    await stepUp(h, founder);
    await call(h, 'platform.kill_switch.activate', { scopeType: 'platform', reason: 'teste do kill switch' }, { session: founder });
    await expectCode(call(h, 'platform.ticket.suggest', { ticketId: t.id }, { session: founder }), 'spend_paused');
    expect(await autoSuggestNewTickets(h.services)).toBe(0);
    await call(h, 'platform.kill_switch.release', { scopeType: 'platform', reason: 'fim do teste' }, { session: founder });
    expect(await autoSuggestNewTickets(h.services)).toBeGreaterThanOrEqual(1);
    const d = await call<Detail>(h, 'platform.ticket.get', { ticketId: t.id }, { session: founder });
    expect(d.suggestions[0]).toMatchObject({ status: 'suggested' });
    bindSupportReplySuggester(platformReplySuggester);
  });

  it('settings: SLAs per priority and rules', async () => {
    await expectCode(call(h, 'platform.support.settings_save', { sla: [{ priority: 'low', firstResponseMinutes: 100, resolutionMinutes: 10, businessHours: true }] }, { session: founder }), 'validation_failed');
    await call(h, 'platform.support.settings_save', { sla: [{ priority: 'normal', firstResponseMinutes: 120, resolutionMinutes: 960, businessHours: false }] }, { session: founder });
    const s = await call<{ sla: { priority: string; firstResponseMinutes: number; configured: boolean }[]; config: { autoSuggestOnNewTicket: boolean } }>(h, 'platform.support.settings', {}, { session: carla });
    expect(s.sla.find((x) => x.priority === 'normal')).toMatchObject({ firstResponseMinutes: 120, configured: true });
    expect(s.sla.find((x) => x.priority === 'low')?.configured).toBe(false);
    expect(s.config.autoSuggestOnNewTicket).toBe(true);
    await expectCode(call(h, 'platform.support.settings_save', { sla: [] }, { session: tiago }), 'permission_denied');
  });
});

describe('attachments are files of the platform storage', () => {
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(2000)]);
  type Att = { objectId: string | null; name: string; size: number; type: string; status: string; url: string | null };

  async function upload(s: Session, org: string, kind = 'support_attachment', name = 'print.png'): Promise<string> {
    const c = await call<{ uploadId: string }>(h, 'uploads.create', { kind, contentType: 'image/png', byteSize: PNG.length, sha256: sha(PNG), metadata: { name } }, { session: s, tenant: { orgId: org } });
    const part = await call<{ partNumber: number; etag: string; sha256: string }>(h, 'uploads.parts.put', { uploadId: c.uploadId, partNumber: 1, sha256: sha(PNG) }, { session: s, tenant: { orgId: org }, rawBody: PNG });
    const done = await call<{ objectId: string }>(h, 'uploads.complete', { uploadId: c.uploadId, parts: [part] }, { session: s, tenant: { orgId: org } });
    return done.objectId;
  }
  const markAvailable = (objectId: string) =>
    withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update stored_objects set status = 'available', content_type = 'image/png' where id = ${objectId}`));

  it('attaches an uploaded file to a ticket and a reply; the clinic and the Founder get signed links once it is scanned', async () => {
    const objectId = await upload(owner, orgId);
    const t = await call<Ticket & { messages: { attachments: Att[] }[] }>(h, 'support.ticket.create', { subject: 'Erro ao salvar', body: 'Segue o print.', attachments: [{ objectId }] }, { session: owner, tenant: { orgId } });
    expect(t.messages[0]!.attachments).toEqual([{ objectId, name: 'print.png', size: PNG.length, type: 'image/png', status: 'processing', url: null }]);
    await markAvailable(objectId);
    const again = await call<{ messages: { attachments: Att[] }[] }>(h, 'support.ticket.get', { ticketId: t.id }, { session: owner, tenant: { orgId } });
    expect(again.messages[0]!.attachments[0]!.status).toBe('available');
    expect(again.messages[0]!.attachments[0]!.url).toMatch(new RegExp(`^/v1/files/${objectId}/content\\?v=original&exp=\\d+&sig=[0-9a-f]{64}$`));
    const d = await call<{ attachments: Att[]; messages: { attachments: Att[] }[] }>(h, 'platform.ticket.get', { ticketId: t.id }, { session: carla });
    expect(d.attachments[0]).toMatchObject({ objectId, status: 'available' });
    expect(d.messages[0]!.attachments[0]!.url).toMatch(/^\/v1\/files\//);
    const second = await upload(owner, orgId, 'support_attachment', 'log.png');
    const replied = await call<{ messages: { attachments: Att[] }[] }>(h, 'support.ticket.reply', { ticketId: t.id, body: 'Mais um print.', attachments: [{ objectId: second }] }, { session: owner, tenant: { orgId } });
    expect(replied.messages.at(-1)!.attachments).toMatchObject([{ objectId: second, name: 'log.png', status: 'processing', url: null }]);
  });

  it('refuses another organization’s file, a file of another kind and another person’s file', async () => {
    const foreign = await upload(otherOwner, otherOrgId);
    await expectCode(call(h, 'support.ticket.create', { subject: 'Anexo alheio', body: 'x', attachments: [{ objectId: foreign }] }, { session: owner, tenant: { orgId } }), 'not_found');
    const logo = await upload(owner, orgId, 'clinic_asset');
    await expectCode(call(h, 'support.ticket.create', { subject: 'Tipo errado', body: 'x', attachments: [{ objectId: logo }] }, { session: owner, tenant: { orgId } }), 'validation_failed');
    // A colleague in the same organization cannot attach the owner's upload.
    const inv = await call<{ link: string }>(
      h,
      'team.invitation.create',
      {
        email: 'colega@aurora.com.br',
        clinicIds: [],
        grants: ['support.ticket.read', 'support.ticket.create', 'files.upload.start', 'files.support_attachment.upload'].map((permissionKey) => ({ permissionKey, scopeType: 'organization' })),
      },
      { session: owner, tenant: { orgId } },
    );
    await accept(inv.link, 'Colega Aurora');
    const colleague = await signIn(h, 'colega@aurora.com.br');
    const mine = await upload(owner, orgId);
    await expectCode(call(h, 'support.ticket.create', { subject: 'Anexo de outra pessoa', body: 'x', attachments: [{ objectId: mine }] }, { session: colleague, tenant: { orgId } }), 'not_found');
    const own = await upload(colleague, orgId);
    const ok = await call<{ messages: { attachments: Att[] }[] }>(h, 'support.ticket.create', { subject: 'Meu anexo', body: 'x', attachments: [{ objectId: own }] }, { session: colleague, tenant: { orgId } });
    expect(ok.messages[0]!.attachments[0]!.objectId).toBe(own);
  });
});
