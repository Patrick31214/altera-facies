import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  newId,
  settings,
  supportAgents,
  supportCategories,
  supportMacros,
  supportReplySuggestions,
  supportSlaPolicies,
  supportTickets,
  users,
  withContext,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { articlesForTicket, publishedCount } from '../support/kb';
import {
  DEFAULT_SUPPORT_CONFIG,
  SUPPORT_CONFIG_KEY,
  assignTicket,
  clinicNames,
  commentAad,
  createTicket,
  escalateTicket,
  orgNames,
  slaPolicy,
  suggestionAad,
  supportConfig,
  teamReply,
  userNames,
} from '../support/service';
import { DEFAULT_SLA, PRIORITIES, addSlaMinutes, slaState } from '../support/sla';
import { AI_METERS } from '../ai/engine';
import { supportAttachmentsOut } from '../support/files';
import { supportReplySuggester, supportSuggestionsAvailable } from '../support/suggester';
import { categoriesOut, publicMessages, zAttachment, zPriority, zTicketStatus } from './support';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';

const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'support'] };
const zChannel = z.enum(['app', 'whatsapp', 'chat', 'email', 'phone']);
const zSla = z.enum(['ok', 'at_risk', 'breached', 'met']);

type TicketRow = typeof supportTickets.$inferSelect;

const zTicketRow = z.object({
  id: zId(),
  number: z.number().int(),
  subject: z.string(),
  status: zTicketStatus,
  priority: zPriority,
  channel: zChannel,
  organizationId: zId().nullable(),
  organizationName: z.string().nullable(),
  clinicName: z.string().nullable(),
  planName: z.string().nullable(),
  assigneeUserId: zId().nullable(),
  assigneeName: z.string().nullable(),
  escalationLevel: z.number().int(),
  awaiting: z.enum(['agent', 'customer', 'none']),
  firstResponseSla: zSla,
  resolutionSla: zSla,
  firstResponseDueAt: zIso(),
  resolutionDueAt: zIso(),
  lastActivityAt: zIso(),
  createdAt: zIso(),
});

async function rowsOut(ctx: ActionContext, rows: TicketRow[]): Promise<z.input<typeof zTicketRow>[]> {
  const now = ctx.services.now();
  const names = await userNames(ctx.tx, rows.map((r) => r.assigneeUserId));
  const orgs = await orgNames(ctx.tx, rows.map((r) => r.organizationId));
  const units = await clinicNames(ctx.tx, rows.map((r) => r.clinicId));
  return rows.map((t) => ({
    id: t.id,
    number: t.number,
    subject: t.subject,
    status: t.status,
    priority: t.priority,
    channel: t.channel,
    organizationId: t.organizationId,
    organizationName: t.organizationId ? (orgs.get(t.organizationId) ?? null) : null,
    clinicName: t.clinicId ? (units.get(t.clinicId) ?? null) : null,
    planName: typeof t.context.planName === 'string' ? t.context.planName : null,
    assigneeUserId: t.assigneeUserId,
    assigneeName: t.assigneeUserId ? (names.get(t.assigneeUserId) ?? null) : null,
    escalationLevel: t.escalationLevel,
    awaiting: t.awaiting,
    firstResponseSla: t.firstResponseBreachedAt ? 'breached' : slaState(t.createdAt, t.firstResponseDueAt, t.firstRespondedAt, now),
    resolutionSla: t.resolutionBreachedAt ? 'breached' : t.status === 'pending_customer' ? 'ok' : slaState(t.createdAt, t.resolutionDueAt, t.resolvedAt, now),
    firstResponseDueAt: iso(t.firstResponseDueAt),
    resolutionDueAt: iso(t.resolutionDueAt),
    lastActivityAt: iso(new Date(Math.max(t.createdAt.getTime(), t.lastCustomerMessageAt?.getTime() ?? 0, t.lastAgentMessageAt?.getTime() ?? 0))),
    createdAt: iso(t.createdAt),
  }));
}

async function ticketFor(ctx: ActionContext, id: string, lock = false): Promise<TicketRow> {
  const q = ctx.tx.select().from(supportTickets).where(and(eq(supportTickets.id, id), isNull(supportTickets.deletedAt)));
  const [t] = lock ? await q.for('update') : await q;
  if (!t) throw new AppError('not_found', { details: { resource: 'ticket' } });
  return t;
}

// ── Queue ─────────────────────────────────────────────────────────────────────────
export const platformListTickets = defineAction({
  ...platform,
  id: 'platform.ticket.list',
  method: 'GET',
  path: '/founder/support/tickets',
  summary: S('Fila de atendimento', 'Support queue', 'Cola de atención'),
  permission: 'platform.ticket.read',
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    view: z.enum(['open', 'mine', 'unassigned', 'breached', 'resolved', 'all']).default('open'),
    channel: zChannel.optional(),
    priority: zPriority.optional(),
    organizationId: zId().optional(),
    q: z.string().trim().min(1).max(100).optional(),
  }),
  output: pageOutput(zTicketRow).extend({ counts: z.object({ open: z.number().int(), byChannel: z.record(z.string(), z.number().int()) }) }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const me = requireActor(ctx).userId;
    const open = inArray(supportTickets.status, ['open', 'pending_customer', 'pending_internal']);
    const viewCond = {
      open,
      mine: and(open, eq(supportTickets.assigneeUserId, me)),
      unassigned: and(open, isNull(supportTickets.assigneeUserId)),
      breached: and(open, sql`(${supportTickets.firstResponseBreachedAt} is not null or ${supportTickets.resolutionBreachedAt} is not null or (${supportTickets.firstRespondedAt} is null and ${supportTickets.firstResponseDueAt} < now()))`),
      resolved: inArray(supportTickets.status, ['resolved', 'closed']),
      all: undefined,
    }[input.view];
    const number = input.q && /^#?\d{1,12}$/.test(input.q) ? Number(input.q.replace('#', '')) : null;
    const rows = await ctx.tx
      .select()
      .from(supportTickets)
      .where(
        and(
          isNull(supportTickets.deletedAt),
          viewCond,
          input.channel ? eq(supportTickets.channel, input.channel) : undefined,
          input.priority ? eq(supportTickets.priority, input.priority) : undefined,
          input.organizationId ? eq(supportTickets.organizationId, input.organizationId) : undefined,
          number !== null ? eq(supportTickets.number, number) : input.q ? sql`to_tsvector('simple', ${supportTickets.subject}) @@ plainto_tsquery('simple', ${input.q})` : undefined,
          cursor ? sql`(${supportTickets.createdAt}, ${supportTickets.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(supportTickets.createdAt), desc(supportTickets.id))
      .limit(limit + 1);
    const counts = await ctx.tx.execute<{ channel: string; n: number }>(sql`
      select channel, count(*)::int as n from support_tickets
      where deleted_at is null and status in ('open', 'pending_customer', 'pending_internal') group by channel`);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await rowsOut(ctx, page),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
      counts: { open: counts.rows.reduce((n, r) => n + Number(r.n), 0), byChannel: Object.fromEntries(counts.rows.map((r) => [r.channel, Number(r.n)])) },
    };
  },
});

const zSuggestion = z.object({
  id: zId(),
  status: z.enum(['requested', 'suggested', 'approved', 'edited', 'discarded', 'failed']),
  trigger: z.enum(['human', 'rule']),
  body: z.string().nullable(),
  article: z.object({ id: zId(), slug: z.string(), title: z.string(), ref: z.string() }).nullable(),
  failureCode: z.string().nullable(),
  createdAt: zIso(),
});

const zTicketDetail = zTicketRow.extend({
  locale: z.string(),
  clinicId: zId().nullable(),
  requester: z.object({ id: zId(), name: z.string() }).nullable(),
  category: z.object({ id: zId(), name: z.string() }).nullable(),
  context: z.record(z.string(), z.unknown()),
  diagnostics: z.array(z.string()),
  attachments: z.array(zAttachment),
  firstRespondedAt: zIso().nullable(),
  resolvedAt: zIso().nullable(),
  satisfaction: z.object({ score: z.number().int(), comment: z.string().nullable(), ratedAt: zIso().nullable() }).nullable(),
  messages: z.array(
    z.object({ id: zId(), authorType: z.enum(['customer', 'agent', 'system']), authorName: z.string().nullable(), visibility: z.enum(['public', 'internal']), body: z.string(), attachments: z.array(zAttachment), createdAt: zIso(), suggestionId: zId().nullable() }),
  ),
  suggestions: z.array(zSuggestion),
  suggestionsAvailable: z.boolean(),
  relatedArticles: z.array(z.object({ id: zId(), slug: z.string(), title: z.string(), ref: z.string() })),
});

async function ticketDetail(ctx: ActionContext, id: string): Promise<z.input<typeof zTicketDetail>> {
  const t = await ticketFor(ctx, id);
  const [row] = await rowsOut(ctx, [t]);
  const names = await userNames(ctx.tx, [t.requesterUserId]);
  const cats = await categoriesOut(ctx.tx, ctx.locale);
  const messages = await publicMessages(ctx, t.id, true);
  const sugRows = await ctx.tx.select().from(supportReplySuggestions).where(and(eq(supportReplySuggestions.ticketId, t.id), isNull(supportReplySuggestions.deletedAt))).orderBy(desc(supportReplySuggestions.createdAt)).limit(10);
  const customerText = messages.filter((m) => m.authorType === 'customer').map((m) => m.body).join(' ');
  const related = await articlesForTicket(ctx.tx, { locale: t.locale, text: `${t.subject} ${customerText}`.slice(0, 2000), limit: 3 });
  const articleIds = sugRows.map((s) => s.articleId).filter((x): x is string => !!x);
  const articleMap = new Map<string, { id: string; slug: string; title: string; ref: string }>();
  if (articleIds.length) {
    const r = await ctx.tx.execute<{ id: string; slug: string; title: string; ref: string }>(sql`
      with ranks as (select id, row_number() over (order by display_order, id)::int as rank from support_categories where deleted_at is null)
      select a.id, a.slug, coalesce((select v.title from help_article_versions v where v.article_id = a.id and v.status = 'published' order by (v.locale = ${t.locale}) desc limit 1), a.slug) as title,
        coalesce(r.rank, 0)::text || '.' || a.position::text as ref
      from help_articles a left join ranks r on r.id = a.category_id where a.id in ${articleIds}`);
    for (const a of r.rows) articleMap.set(a.id, a);
  }
  const cat = t.categoryId ? cats.find((c) => c.id === t.categoryId) : null;
  return {
    ...row!,
    locale: t.locale,
    clinicId: t.clinicId,
    requester: t.requesterUserId ? { id: t.requesterUserId, name: names.get(t.requesterUserId) ?? '' } : null,
    category: cat ? { id: cat.id, name: cat.name } : null,
    context: t.context,
    diagnostics: t.diagnostics,
    attachments: (await supportAttachmentsOut(ctx, [t.attachments]))[0]!,
    firstRespondedAt: isoOrNull(t.firstRespondedAt),
    resolvedAt: isoOrNull(t.resolvedAt),
    satisfaction:
      t.satisfactionScore !== null
        ? { score: t.satisfactionScore, comment: t.satisfactionCommentCiphertext ? await ctx.services.crypto.decrypt(t.satisfactionCommentCiphertext, commentAad(t.id)) : null, ratedAt: isoOrNull(t.ratedAt) }
        : null,
    messages: messages.map((m) => ({ id: m.id, authorType: m.authorType, authorName: m.authorName, visibility: m.visibility, body: m.body, attachments: m.attachments, createdAt: m.createdAt, suggestionId: m.suggestionId })),
    suggestions: await Promise.all(
      sugRows.map(async (s) => ({
        id: s.id,
        status: s.status,
        trigger: s.trigger,
        body: s.bodyCiphertext ? await ctx.services.crypto.decrypt(s.bodyCiphertext, suggestionAad(s.id)) : null,
        article: s.articleId ? (articleMap.get(s.articleId) ?? null) : null,
        failureCode: s.failureCode,
        createdAt: iso(s.createdAt),
      })),
    ),
    suggestionsAvailable: supportSuggestionsAvailable(ctx.services),
    relatedArticles: related.map((a) => ({ id: a.id, slug: a.slug, title: a.title, ref: a.ref })),
  };
}

export const platformGetTicket = defineAction({
  ...platform,
  id: 'platform.ticket.get',
  method: 'GET',
  path: '/founder/support/tickets/{ticketId}',
  summary: S('Um chamado: conversa, notas internas, contexto e sugestões', 'A ticket: conversation, internal notes, context and suggestions', 'Una solicitud: conversación, notas internas, contexto y sugerencias'),
  permission: 'platform.ticket.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ ticketId: zId() }),
  output: zTicketDetail,
  handler: async (ctx, input) => ticketDetail(ctx, input.ticketId),
});

export const platformCreateTicket = defineAction({
  ...platform,
  id: 'platform.ticket.create',
  method: 'POST',
  path: '/founder/support/tickets',
  summary: S('Abrir um chamado em nome de uma clínica (telefone, WhatsApp, e-mail)', 'Open a ticket on a clinic’s behalf (phone, WhatsApp, e-mail)', 'Abrir una solicitud en nombre de una clínica (teléfono, WhatsApp, correo)'),
  permission: 'platform.ticket.reply',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    organizationId: zId().nullable(),
    clinicId: zId().optional(),
    requesterUserId: zId().optional(),
    channel: zChannel.default('phone'),
    categoryId: zId().optional(),
    priority: zPriority.optional(),
    subject: z.string().trim().min(3).max(200),
    body: z.string().trim().min(1).max(20_000),
    locale: z.enum(['pt-BR', 'en', 'es']).optional(),
  }),
  output: zTicketDetail,
  handler: async (ctx, input) => {
    const t = await createTicket(ctx.tx, ctx.services, {
      organizationId: input.organizationId,
      clinicId: input.clinicId ?? null,
      requesterUserId: input.requesterUserId ?? null,
      channel: input.channel,
      categoryId: input.categoryId ?? null,
      priority: input.priority ?? null,
      subject: input.subject,
      body: input.body,
      locale: input.locale ?? ctx.locale,
      authorType: 'agent',
      authorUserId: requireActor(ctx).userId,
    });
    await ctx.audit({ action: 'platform.ticket.create', organizationId: input.organizationId, targetType: 'support_ticket', targetId: t.id, after: { number: t.number, channel: t.channel } });
    return ticketDetail(ctx, t.id);
  },
});

/** Variables a macro can use. */
function renderMacro(body: string, vars: Record<string, string>): string {
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => vars[k] ?? m);
}

export const platformReply = defineAction({
  ...platform,
  id: 'platform.ticket.reply',
  method: 'POST',
  path: '/founder/support/tickets/{ticketId}/messages',
  summary: S('Responder à clínica ou deixar uma nota interna', 'Reply to the clinic or leave an internal note', 'Responder a la clínica o dejar una nota interna'),
  permission: 'platform.ticket.reply',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    ticketId: zId(),
    body: z.string().trim().min(1).max(20_000).optional(),
    macroId: zId().optional(),
    visibility: z.enum(['public', 'internal']).default('public'),
    status: z.enum(['pending_customer', 'pending_internal', 'resolved']).optional(),
  }),
  output: zTicketDetail,
  handler: async (ctx, input) => {
    const t = await ticketFor(ctx, input.ticketId, true);
    const actor = requireActor(ctx);
    let body = input.body ?? null;
    let status = input.status ?? null;
    if (input.macroId) {
      const [macro] = await ctx.tx.select().from(supportMacros).where(and(eq(supportMacros.id, input.macroId), isNull(supportMacros.deletedAt)));
      if (!macro) throw new AppError('not_found', { details: { resource: 'macro' } });
      const names = await userNames(ctx.tx, [t.requesterUserId, actor.userId]);
      body ??= renderMacro(macro.body, {
        customer_name: (t.requesterUserId ? names.get(t.requesterUserId) : null)?.split(' ')[0] ?? '',
        clinic_name: typeof t.context.clinicName === 'string' ? t.context.clinicName : typeof t.context.organizationName === 'string' ? t.context.organizationName : '',
        ticket_number: String(t.number),
        agent_name: names.get(actor.userId)?.split(' ')[0] ?? '',
      });
      status ??= macro.setStatus;
      await ctx.tx.update(supportMacros).set({ usageCount: sql`${supportMacros.usageCount} + 1` }).where(eq(supportMacros.id, macro.id));
    }
    if (!body && !status) throw new AppError('validation_failed', { details: { fields: { body: 'validation.required' } } });
    const after = await teamReply(ctx.tx, ctx.services, t, { body, visibility: input.visibility, authorUserId: actor.userId, status, macroId: input.macroId ?? null });
    await ctx.audit({ action: 'platform.ticket.reply', organizationId: t.organizationId, targetType: 'support_ticket', targetId: t.id, before: { status: t.status }, after: { status: after.status, visibility: input.visibility } });
    return ticketDetail(ctx, t.id);
  },
});

export const platformUpdateTicket = defineAction({
  ...platform,
  id: 'platform.ticket.update',
  method: 'PATCH',
  path: '/founder/support/tickets/{ticketId}',
  summary: S('Mudar prioridade, categoria ou estado de um chamado', 'Change a ticket’s priority, category or status', 'Cambiar prioridad, categoría o estado de una solicitud'),
  permission: 'platform.ticket.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ ticketId: zId(), priority: zPriority.optional(), categoryId: zId().nullable().optional(), status: z.enum(['open', 'pending_internal', 'resolved', 'closed']).optional() }),
  output: zTicketDetail,
  handler: async (ctx, input) => {
    const t = await ticketFor(ctx, input.ticketId, true);
    const now = ctx.services.now();
    const patch: Partial<typeof supportTickets.$inferInsert> = {};
    if (input.priority && input.priority !== t.priority) {
      const policy = await slaPolicy(ctx.tx, input.priority);
      patch.priority = input.priority;
      if (!t.firstRespondedAt) patch.firstResponseDueAt = addSlaMinutes(t.createdAt, policy.firstResponseMinutes, policy.businessHours);
      patch.resolutionDueAt = addSlaMinutes(t.createdAt, policy.resolutionMinutes, policy.businessHours);
    }
    if (input.categoryId !== undefined) patch.categoryId = input.categoryId;
    if (input.status && input.status !== t.status) {
      patch.status = input.status;
      if (input.status === 'resolved') Object.assign(patch, { resolvedAt: now, awaiting: 'none' });
      if (input.status === 'closed') Object.assign(patch, { closedAt: now, awaiting: 'none' });
      if (input.status === 'open' || input.status === 'pending_internal') Object.assign(patch, { awaiting: 'agent', resolvedAt: null, closedAt: null });
    }
    if (Object.keys(patch).length) await ctx.tx.update(supportTickets).set(patch).where(eq(supportTickets.id, t.id));
    await ctx.audit({ action: 'platform.ticket.update', organizationId: t.organizationId, targetType: 'support_ticket', targetId: t.id, before: { priority: t.priority, status: t.status, categoryId: t.categoryId }, after: patch });
    return ticketDetail(ctx, t.id);
  },
});

export const platformAssign = defineAction({
  ...platform,
  id: 'platform.ticket.assign',
  method: 'POST',
  path: '/founder/support/tickets/{ticketId}/assign',
  summary: S('Atribuir um chamado (ou distribuir automaticamente)', 'Assign a ticket (or distribute automatically)', 'Asignar una solicitud (o distribuir automáticamente)'),
  permission: 'platform.ticket.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ticketId: zId(), userId: zId().nullable() }),
  output: zTicketDetail,
  handler: async (ctx, input) => {
    const t = await ticketFor(ctx, input.ticketId, true);
    if (input.userId) {
      const perms = await ctx.services.permissions.forUser(input.userId);
      if (!perms.can('platform.ticket.reply', { kind: 'platform' })) throw new AppError('validation_failed', { details: { fields: { userId: 'validation.assignee' } } });
    }
    const to = await assignTicket(ctx.tx, ctx.services, t, input.userId, requireActor(ctx).userId);
    await ctx.audit({ action: 'platform.ticket.assign', organizationId: t.organizationId, targetType: 'support_ticket', targetId: t.id, before: { assignee: t.assigneeUserId }, after: { assignee: to } });
    return ticketDetail(ctx, t.id);
  },
});

export const platformEscalate = defineAction({
  ...platform,
  id: 'platform.ticket.escalate',
  method: 'POST',
  path: '/founder/support/tickets/{ticketId}/escalate',
  summary: S('Escalar para o líder', 'Escalate to the lead', 'Escalar al líder'),
  permission: 'platform.ticket.reply',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ticketId: zId(), reason: zReason() }),
  output: zTicketDetail,
  handler: async (ctx, input) => {
    const t = await ticketFor(ctx, input.ticketId, true);
    if (t.status === 'resolved' || t.status === 'closed') throw new AppError('invalid_state', { details: { status: t.status } });
    const actor = requireActor(ctx);
    const to = await escalateTicket(ctx.tx, ctx.services, t, actor.userId, 'manual');
    if (!to) throw new AppError('invalid_state', { details: { reason: 'no_escalation_target' } });
    const [fresh] = await ctx.tx.select().from(supportTickets).where(eq(supportTickets.id, t.id));
    await teamReply(ctx.tx, ctx.services, fresh!, { body: input.reason, visibility: 'internal', authorUserId: actor.userId });
    await ctx.audit({ action: 'platform.ticket.escalate', organizationId: t.organizationId, targetType: 'support_ticket', targetId: t.id, reason: input.reason, before: { assignee: t.assigneeUserId, level: t.escalationLevel }, after: { assignee: to } });
    return ticketDetail(ctx, t.id);
  },
});

// ── AI-suggested replies (a human decides) ────────────────────────────────────────
export const platformSuggest = defineAction({
  ...platform,
  id: 'platform.ticket.suggest',
  method: 'POST',
  path: '/founder/support/tickets/{ticketId}/suggestions',
  summary: S('Pedir à IA uma sugestão de resposta (uma pessoa aprova)', 'Ask the AI for a suggested reply (a person approves)', 'Pedir a la IA una sugerencia de respuesta (una persona aprueba)'),
  permission: 'platform.ticket.reply',
  audit: 'mutation',
  ai: 'never',
  spend: { meter: AI_METERS.output },
  input: z.object({ ticketId: zId() }),
  output: zTicketDetail,
  handler: async (ctx, input) => {
    const t = await ticketFor(ctx, input.ticketId, true);
    await requestSuggestion(ctx, t, 'human', requireActor(ctx).userId);
    return ticketDetail(ctx, t.id);
  },
});

/** Creates and fills one suggestion through the bound AI engine, metered and stoppable (law 15). */
export async function requestSuggestion(ctx: Pick<ActionContext, 'tx' | 'services'>, t: TicketRow, trigger: 'human' | 'rule', requestedBy: string | null): Promise<string> {
  const suggester = supportReplySuggester();
  if (!suggester) throw new AppError('unsupported', { details: { reason: 'ai_engine_not_connected' } });
  if (!ctx.services.ai.configured) throw new AppError('ai_unavailable', { details: { reason: 'not_configured' } });
  // The Founder's kill switch and limits (and the clinic's own) are checked before the model is called.
  await ctx.services.spend.assertAllowed({ orgId: t.organizationId, meter: AI_METERS.input });
  await ctx.services.spend.assertAllowed({ orgId: t.organizationId, meter: AI_METERS.output });
  const id = newId();
  await ctx.tx.insert(supportReplySuggestions).values({ id, ticketId: t.id, organizationId: t.organizationId, status: 'requested', trigger, requestedBy });
  const messages = await publicMessages(ctx, t.id, true);
  const articles = await articlesForTicket(ctx.tx, { locale: t.locale, text: `${t.subject} ${messages.filter((m) => m.authorType === 'customer').map((m) => m.body).join(' ')}`.slice(0, 2000), limit: 3 });
  try {
    const s = await suggester(
      {
        ticketId: t.id,
        ticketNumber: t.number,
        locale: t.locale,
        subject: t.subject,
        messages: messages.map((m) => ({ author: m.authorType, internal: m.visibility === 'internal', body: m.body })),
        articles: articles.map((a) => ({ id: a.id, ref: a.ref, title: a.title, summary: a.summary, body: a.body })),
        organizationId: t.organizationId,
        requestedBy,
      },
      ctx.services,
    );
    const articleId = s.articleId && articles.some((a) => a.id === s.articleId) ? s.articleId : null;
    await ctx.tx
      .update(supportReplySuggestions)
      .set({ status: 'suggested', bodyCiphertext: ctx.services.crypto.encrypt(s.body, suggestionAad(id)), articleId, model: s.model, credits: Math.max(0, Math.trunc(s.credits ?? 0)) })
      .where(eq(supportReplySuggestions.id, id));
    // Token usage is metered under the platform AI meters, exactly like the copilot's calls.
    const tokens: [string, number][] = s.usage
      ? [
          [AI_METERS.input, s.usage.inputTokens],
          [AI_METERS.output, s.usage.outputTokens],
          [AI_METERS.cacheRead, s.usage.cacheReadTokens],
          [AI_METERS.cacheWrite, s.usage.cacheWriteTokens],
        ]
      : [];
    for (const [meter, quantity] of tokens) {
      if (quantity <= 0) continue;
      await ctx.services.spend.record(ctx.tx, {
        orgId: t.organizationId,
        meter,
        quantity,
        idempotencyKey: `support.suggestion:${id}:${meter}`,
        sourceType: trigger === 'human' ? 'action' : 'job',
        sourceId: id,
        actorUserId: requestedBy,
        note: `support ticket #${t.number}`,
      });
    }
    if (s.credits && s.credits > 0) {
      await ctx.services.spend.record(ctx.tx, {
        orgId: t.organizationId,
        meter: 'ai.credit',
        quantity: Math.max(1, Math.trunc(s.credits)),
        idempotencyKey: `support.suggestion:${id}`,
        sourceType: trigger === 'human' ? 'action' : 'job',
        sourceId: id,
        actorUserId: requestedBy,
        note: `support ticket #${t.number}`,
      });
    }
  } catch (error) {
    await ctx.tx
      .update(supportReplySuggestions)
      .set({ status: 'failed', failureCode: error instanceof AppError ? error.code : 'engine_error' })
      .where(eq(supportReplySuggestions.id, id));
  }
  return id;
}

export const platformDecideSuggestion = defineAction({
  ...platform,
  id: 'platform.ticket.suggestion_decide',
  method: 'POST',
  path: '/founder/support/tickets/{ticketId}/suggestions/{suggestionId}/decide',
  summary: S('Enviar, editar ou descartar a resposta sugerida', 'Send, edit or discard the suggested reply', 'Enviar, editar o descartar la respuesta sugerida'),
  permission: 'platform.ticket.reply',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ ticketId: zId(), suggestionId: zId(), decision: z.enum(['send', 'edit', 'discard']), body: z.string().trim().min(1).max(20_000).optional() }),
  output: zTicketDetail,
  handler: async (ctx, input) => {
    const t = await ticketFor(ctx, input.ticketId, true);
    const [s] = await ctx.tx.select().from(supportReplySuggestions).where(and(eq(supportReplySuggestions.id, input.suggestionId), eq(supportReplySuggestions.ticketId, t.id))).for('update');
    if (!s) throw new AppError('not_found', { details: { resource: 'suggestion' } });
    if (s.status !== 'suggested') throw new AppError('invalid_state', { details: { status: s.status } });
    const actor = requireActor(ctx);
    const now = ctx.services.now();
    if (input.decision === 'discard') {
      await ctx.tx.update(supportReplySuggestions).set({ status: 'discarded', decidedBy: actor.userId, decidedAt: now }).where(eq(supportReplySuggestions.id, s.id));
    } else {
      if (input.decision === 'edit' && !input.body) throw new AppError('validation_failed', { details: { fields: { body: 'validation.required' } } });
      const body = input.decision === 'edit' ? input.body! : await ctx.services.crypto.decrypt(s.bodyCiphertext as string, suggestionAad(s.id));
      await teamReply(ctx.tx, ctx.services, t, { body, visibility: 'public', authorUserId: actor.userId, suggestionId: s.id });
      const [msg] = await ctx.tx.execute<{ id: string }>(sql`select id from support_messages where suggestion_id = ${s.id} order by created_at desc limit 1`).then((r) => r.rows);
      await ctx.tx
        .update(supportReplySuggestions)
        .set({ status: input.decision === 'edit' ? 'edited' : 'approved', decidedBy: actor.userId, decidedAt: now, messageId: msg?.id ?? null })
        .where(eq(supportReplySuggestions.id, s.id));
    }
    await ctx.audit({ action: 'platform.ticket.suggestion_decide', organizationId: t.organizationId, targetType: 'support_suggestion', targetId: s.id, after: { decision: input.decision } });
    return ticketDetail(ctx, t.id);
  },
});

// ── Overview: metrics, team, help center (right column of screen 18) ──────────────
export const platformSupportOverview = defineAction({
  ...platform,
  id: 'platform.support.overview',
  method: 'GET',
  path: '/founder/support',
  summary: S('Atendimento: métricas, equipe e central de ajuda', 'Support: metrics, team and help center', 'Atención: métricas, equipo y centro de ayuda'),
  permission: 'platform.ticket.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    open: z.number().int(),
    unassigned: z.number().int(),
    breachedOpen: z.number().int(),
    metrics30d: z.object({
      firstResponseAvgSeconds: z.number().int().nullable(),
      satisfactionAvg: z.number().nullable(),
      ratings: z.number().int(),
      resolvedBp: z.number().int().nullable(),
      slaOnTimeBp: z.number().int().nullable(),
      tickets: z.number().int(),
    }),
    team: z.array(z.object({ userId: zId(), name: z.string(), level: z.enum(['agent', 'lead', 'manager']), status: z.enum(['available', 'paused', 'offline']), open: z.number().int(), leadUserId: zId().nullable(), maxOpen: z.number().int() })),
    helpCenter: z.object({ articles: z.number().int(), locale: z.string() }),
    everyoneAnswered: z.boolean(),
    suggestionsAvailable: z.boolean(),
  }),
  handler: async (ctx) => {
    const c = await ctx.tx.execute<{ open: number; unassigned: number; breached: number }>(sql`
      select count(*) filter (where true)::int as open,
             count(*) filter (where assignee_user_id is null)::int as unassigned,
             count(*) filter (where first_response_breached_at is not null or resolution_breached_at is not null
                              or (first_responded_at is null and first_response_due_at < now()))::int as breached
      from support_tickets where deleted_at is null and status in ('open', 'pending_customer', 'pending_internal')`);
    const m = await ctx.tx.execute<{ fr: number | null; sat: number | null; ratings: number; total: number; done: number; on_time: number }>(sql`
      select avg(extract(epoch from first_responded_at - created_at)) filter (where first_responded_at is not null and channel <> 'phone') as fr,
             avg(satisfaction_score) filter (where satisfaction_score is not null) as sat,
             count(satisfaction_score)::int as ratings,
             count(*)::int as total,
             count(*) filter (where status in ('resolved', 'closed'))::int as done,
             count(*) filter (where first_response_breached_at is null and resolution_breached_at is null)::int as on_time
      from support_tickets where deleted_at is null and created_at > now() - interval '30 days'`);
    const team = await ctx.tx.execute<{ user_id: string; name: string; level: 'agent' | 'lead' | 'manager'; status: 'available' | 'paused' | 'offline'; open: number; lead_user_id: string | null; max_open: number }>(sql`
      select a.user_id, u.display_name as name, a.level, a.status, a.lead_user_id, a.max_open,
        (select count(*)::int from support_tickets t where t.assignee_user_id = a.user_id and t.deleted_at is null and t.status in ('open', 'pending_customer', 'pending_internal')) as open
      from support_agents a join users u on u.id = a.user_id where a.deleted_at is null
      order by case a.level when 'manager' then 0 when 'lead' then 1 else 2 end, u.display_name`);
    const counts = c.rows[0];
    const mm = m.rows[0];
    const total = Number(mm?.total ?? 0);
    return {
      open: Number(counts?.open ?? 0),
      unassigned: Number(counts?.unassigned ?? 0),
      breachedOpen: Number(counts?.breached ?? 0),
      metrics30d: {
        firstResponseAvgSeconds: mm?.fr === null || mm?.fr === undefined ? null : Math.round(Number(mm.fr)),
        satisfactionAvg: mm?.sat === null || mm?.sat === undefined ? null : Math.round(Number(mm.sat) * 10) / 10,
        ratings: Number(mm?.ratings ?? 0),
        resolvedBp: total ? Math.round((Number(mm?.done ?? 0) * 10_000) / total) : null,
        slaOnTimeBp: total ? Math.round((Number(mm?.on_time ?? 0) * 10_000) / total) : null,
        tickets: total,
      },
      team: team.rows.map((r) => ({ userId: r.user_id, name: r.name, level: r.level, status: r.status, open: Number(r.open), leadUserId: r.lead_user_id, maxOpen: Number(r.max_open) })),
      helpCenter: { articles: await publishedCount(ctx.tx, ctx.locale), locale: ctx.locale },
      everyoneAnswered: Number(counts?.unassigned ?? 0) === 0,
      suggestionsAvailable: supportSuggestionsAvailable(ctx.services),
    };
  },
});

// ── Team roster ───────────────────────────────────────────────────────────────────
export const platformSetAgent = defineAction({
  ...platform,
  id: 'platform.support_agent.set',
  method: 'PUT',
  path: '/founder/support/team/{userId}',
  summary: S('Incluir ou ajustar uma pessoa na equipe de atendimento', 'Add or adjust a person in the support team', 'Incluir o ajustar a una persona en el equipo de atención'),
  permission: 'platform.ticket.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    userId: zId(),
    status: z.enum(['available', 'paused', 'offline']).default('available'),
    level: z.enum(['agent', 'lead', 'manager']).default('agent'),
    leadUserId: zId().nullable().default(null),
    maxOpen: z.number().int().min(1).max(500).default(20),
  }),
  output: okOutput,
  handler: async (ctx, input) => {
    const perms = await ctx.services.permissions.forUser(input.userId);
    if (!perms.can('platform.ticket.reply', { kind: 'platform' })) throw new AppError('validation_failed', { details: { fields: { userId: 'validation.assignee' } } });
    if (input.leadUserId === input.userId) throw new AppError('validation_failed', { details: { fields: { leadUserId: 'self_reference' } } });
    const [u] = await ctx.tx.select({ id: users.id }).from(users).where(and(eq(users.id, input.userId), isNull(users.deletedAt)));
    if (!u) throw new AppError('not_found', { details: { resource: 'user' } });
    const [existing] = await ctx.tx.select().from(supportAgents).where(and(eq(supportAgents.userId, input.userId), isNull(supportAgents.deletedAt)));
    const values = { status: input.status, level: input.level, leadUserId: input.leadUserId, maxOpen: input.maxOpen };
    if (existing) await ctx.tx.update(supportAgents).set(values).where(eq(supportAgents.id, existing.id));
    else await ctx.tx.insert(supportAgents).values({ id: newId(), userId: input.userId, ...values });
    await ctx.audit({ action: 'platform.support_agent.set', targetType: 'user', targetId: input.userId, before: existing ? { status: existing.status, level: existing.level } : null, after: values });
    return OK;
  },
});

export const platformRemoveAgent = defineAction({
  ...platform,
  id: 'platform.support_agent.remove',
  method: 'POST',
  path: '/founder/support/team/{userId}/remove',
  summary: S('Tirar uma pessoa da equipe de atendimento (os chamados dela são redistribuídos)', 'Remove a person from the support team (their tickets are redistributed)', 'Quitar a una persona del equipo de atención (sus solicitudes se redistribuyen)'),
  permission: 'platform.ticket.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ userId: zId(), reason: zReason() }),
  output: z.object({ reassigned: z.number().int() }),
  handler: async (ctx, input) => {
    const [a] = await ctx.tx.select().from(supportAgents).where(and(eq(supportAgents.userId, input.userId), isNull(supportAgents.deletedAt))).for('update');
    if (!a) throw new AppError('not_found', { details: { resource: 'support_agent' } });
    await ctx.tx.update(supportAgents).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(supportAgents.id, a.id));
    const open = await ctx.tx.select().from(supportTickets).where(and(eq(supportTickets.assigneeUserId, input.userId), inArray(supportTickets.status, ['open', 'pending_customer', 'pending_internal']), isNull(supportTickets.deletedAt))).for('update');
    for (const t of open) {
      await ctx.tx.update(supportTickets).set({ assigneeUserId: null }).where(eq(supportTickets.id, t.id));
      await assignTicket(ctx.tx, ctx.services, { ...t, assigneeUserId: null }, null, requireActor(ctx).userId);
    }
    await ctx.audit({ action: 'platform.support_agent.remove', targetType: 'user', targetId: input.userId, reason: input.reason, after: { reassigned: open.length } });
    return { reassigned: open.length };
  },
});

// ── Macros ────────────────────────────────────────────────────────────────────────
const zMacro = z.object({ id: zId(), name: z.string(), locale: z.string(), body: z.string(), categoryId: zId().nullable(), setStatus: z.enum(['pending_customer', 'resolved']).nullable(), usageCount: z.number().int(), deleted: z.boolean() });
const macroOut = (m: typeof supportMacros.$inferSelect): z.input<typeof zMacro> => ({ id: m.id, name: m.name, locale: m.locale, body: m.body, categoryId: m.categoryId, setStatus: m.setStatus, usageCount: m.usageCount, deleted: m.deletedAt !== null });
const zMacroFields = {
  name: z.string().trim().min(2).max(120),
  locale: z.enum(['pt-BR', 'en', 'es']).default('pt-BR'),
  body: z.string().trim().min(1).max(10_000),
  categoryId: zId().nullable().default(null),
  setStatus: z.enum(['pending_customer', 'resolved']).nullable().default(null),
};

export const listMacros = defineAction({
  ...platform,
  id: 'platform.macro.list',
  method: 'GET',
  path: '/founder/support/macros',
  summary: S('Macros de atendimento', 'Support macros', 'Macros de atención'),
  permission: 'platform.ticket.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ view: z.enum(['current', 'deleted']).default('current') }),
  output: z.object({ items: z.array(zMacro) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(supportMacros)
      .where(input.view === 'deleted' ? isNotNull(supportMacros.deletedAt) : isNull(supportMacros.deletedAt))
      .orderBy(desc(supportMacros.usageCount), asc(supportMacros.name))
      .limit(500);
    return { items: rows.map(macroOut) };
  },
});

export const saveMacro = defineAction({
  ...platform,
  id: 'platform.macro.save',
  method: 'POST',
  path: '/founder/support/macros',
  summary: S('Criar ou editar uma macro', 'Create or edit a macro', 'Crear o editar una macro'),
  permission: 'platform.macro.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ macroId: zId().optional(), ...zMacroFields }),
  output: zMacro,
  handler: async (ctx, input) => {
    const values = { name: input.name, locale: input.locale, body: input.body, categoryId: input.categoryId, setStatus: input.setStatus };
    let row: typeof supportMacros.$inferSelect | undefined;
    if (input.macroId) {
      [row] = await ctx.tx.update(supportMacros).set(values).where(and(eq(supportMacros.id, input.macroId), isNull(supportMacros.deletedAt))).returning();
      if (!row) throw new AppError('not_found', { details: { resource: 'macro' } });
    } else {
      [row] = await ctx.tx.insert(supportMacros).values({ id: newId(), ...values }).returning();
    }
    await ctx.audit({ action: 'platform.macro.save', targetType: 'support_macro', targetId: row!.id, after: values });
    return macroOut(row!);
  },
});

export const deleteMacro = defineAction({
  ...platform,
  id: 'platform.macro.delete',
  method: 'POST',
  path: '/founder/support/macros/{macroId}/delete',
  summary: S('Mover uma macro para a lixeira (recuperável)', 'Move a macro to the trash (restorable)', 'Mover una macro a la papelera (recuperable)'),
  permission: 'platform.macro.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ macroId: zId(), restore: z.boolean().default(false), reason: z.string().trim().max(300).optional() }),
  output: zMacro,
  handler: async (ctx, input) => {
    const [row] = await ctx.tx
      .update(supportMacros)
      .set(input.restore ? { deletedAt: null } : { deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason ?? 'deleted' })
      .where(and(eq(supportMacros.id, input.macroId), input.restore ? isNotNull(supportMacros.deletedAt) : isNull(supportMacros.deletedAt)))
      .returning();
    if (!row) throw new AppError('not_found', { details: { resource: 'macro' } });
    return macroOut(row);
  },
});

// ── Categories, SLAs and configuration ────────────────────────────────────────────
const zLocalized = z.object({ 'pt-BR': z.string().trim().min(1).max(120), en: z.string().trim().min(1).max(120), es: z.string().trim().min(1).max(120) });

export const saveCategory = defineAction({
  ...platform,
  id: 'platform.support_category.save',
  method: 'POST',
  path: '/founder/support/categories',
  summary: S('Criar ou editar uma categoria de suporte', 'Create or edit a support category', 'Crear o editar una categoría de soporte'),
  permission: 'platform.macro.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    categoryId: zId().optional(),
    key: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(60),
    name: zLocalized,
    defaultPriority: zPriority.default('normal'),
    displayOrder: z.number().int().min(0).max(1000).default(0),
    active: z.boolean().default(true),
  }),
  output: z.object({ id: zId() }),
  handler: async (ctx, input) => {
    const values = { key: input.key, name: input.name, defaultPriority: input.defaultPriority, displayOrder: input.displayOrder, active: input.active };
    let id = input.categoryId;
    if (id) {
      const r = await ctx.tx.update(supportCategories).set(values).where(and(eq(supportCategories.id, id), isNull(supportCategories.deletedAt))).returning({ id: supportCategories.id });
      if (!r.length) throw new AppError('not_found', { details: { resource: 'category' } });
    } else {
      id = newId();
      await ctx.tx.insert(supportCategories).values({ id, ...values });
    }
    await ctx.audit({ action: 'platform.support_category.save', targetType: 'support_category', targetId: id, after: values });
    return { id };
  },
});

export const listSupportSettings = defineAction({
  ...platform,
  id: 'platform.support.settings',
  method: 'GET',
  path: '/founder/support/settings',
  summary: S('Configuração do atendimento: categorias, SLAs e regras', 'Support settings: categories, SLAs and rules', 'Configuración de la atención: categorías, SLA y reglas'),
  permission: 'platform.ticket.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    categories: z.array(z.object({ id: zId(), key: z.string(), name: zLocalized, defaultPriority: zPriority, displayOrder: z.number().int(), active: z.boolean() })),
    sla: z.array(z.object({ priority: zPriority, firstResponseMinutes: z.number().int(), resolutionMinutes: z.number().int(), businessHours: z.boolean(), configured: z.boolean() })),
    config: z.object({ assignment: z.enum(['round_robin', 'manual']), autoEscalate: z.boolean(), autoSuggestOnNewTicket: z.boolean(), reopenWindowDays: z.number().int() }),
  }),
  handler: async (ctx) => {
    const cats = await ctx.tx.select().from(supportCategories).where(isNull(supportCategories.deletedAt)).orderBy(asc(supportCategories.displayOrder));
    const sla = await ctx.tx.select().from(supportSlaPolicies).where(isNull(supportSlaPolicies.deletedAt));
    return {
      categories: cats.map((c) => ({ id: c.id, key: c.key, name: c.name, defaultPriority: c.defaultPriority, displayOrder: c.displayOrder, active: c.active })),
      sla: PRIORITIES.map((p) => {
        const row = sla.find((s) => s.priority === p);
        return row ? { priority: p, firstResponseMinutes: row.firstResponseMinutes, resolutionMinutes: row.resolutionMinutes, businessHours: row.businessHours, configured: true } : { priority: p, ...DEFAULT_SLA[p], configured: false };
      }),
      config: await supportConfig(ctx.tx),
    };
  },
});

export const saveSupportSettings = defineAction({
  ...platform,
  id: 'platform.support.settings_save',
  method: 'PUT',
  path: '/founder/support/settings',
  summary: S('Definir SLAs e regras do atendimento', 'Set support SLAs and rules', 'Definir SLA y reglas de la atención'),
  permission: 'platform.ticket.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    sla: z
      .array(z.object({ priority: zPriority, firstResponseMinutes: z.number().int().min(1).max(43_200), resolutionMinutes: z.number().int().min(1).max(129_600), businessHours: z.boolean() }))
      .max(4)
      .optional(),
    config: z
      .object({ assignment: z.enum(['round_robin', 'manual']), autoEscalate: z.boolean(), autoSuggestOnNewTicket: z.boolean(), reopenWindowDays: z.number().int().min(1).max(90) })
      .optional(),
  }),
  output: okOutput,
  handler: async (ctx, input) => {
    for (const p of input.sla ?? []) {
      if (p.resolutionMinutes < p.firstResponseMinutes) throw new AppError('validation_failed', { details: { fields: { [`sla.${p.priority}.resolutionMinutes`]: 'must_be_after_first_response' } } });
      const [row] = await ctx.tx.select().from(supportSlaPolicies).where(and(eq(supportSlaPolicies.priority, p.priority), isNull(supportSlaPolicies.deletedAt)));
      if (row) await ctx.tx.update(supportSlaPolicies).set(p).where(eq(supportSlaPolicies.id, row.id));
      else await ctx.tx.insert(supportSlaPolicies).values({ id: newId(), ...p });
    }
    if (input.config) {
      const [row] = await ctx.tx.select().from(settings).where(and(eq(settings.scopeType, 'platform'), eq(settings.key, SUPPORT_CONFIG_KEY), isNull(settings.deletedAt)));
      const value = { ...DEFAULT_SUPPORT_CONFIG, ...input.config };
      if (row) await ctx.tx.update(settings).set({ value }).where(eq(settings.id, row.id));
      else await ctx.tx.insert(settings).values({ id: newId(), scopeType: 'platform', key: SUPPORT_CONFIG_KEY, value });
    }
    await ctx.audit({ action: 'platform.support.settings_save', targetType: 'support_settings', targetId: 'support', after: input });
    return OK;
  },
});

/**
 * The Founder's rule "suggest a reply for every new ticket": runs from the scan job, metered and
 * stopped by the kill switch like any AI call. Only tickets nobody has answered yet, once each.
 */
export async function autoSuggestNewTickets(services: ActionContext['services'], limit = 20): Promise<number> {
  if (!supportSuggestionsAvailable(services)) return 0;
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const config = await supportConfig(tx);
    if (!config.autoSuggestOnNewTicket) return 0;
    const rows = await tx
      .select()
      .from(supportTickets)
      .where(
        and(
          isNull(supportTickets.deletedAt),
          isNull(supportTickets.firstRespondedAt),
          eq(supportTickets.status, 'open'),
          sql`not exists (select 1 from support_reply_suggestions s where s.ticket_id = ${supportTickets.id})`,
        ),
      )
      .orderBy(asc(supportTickets.createdAt))
      .limit(limit);
    let n = 0;
    for (const t of rows) {
      try {
        await requestSuggestion({ tx, services }, t, 'rule', null);
        n++;
      } catch (error) {
        // Paused or over a limit: nothing more starts now (law 15).
        if (error instanceof AppError && (error.code === 'spend_paused' || error.code === 'spend_limit_reached')) break;
        throw error;
      }
    }
    return n;
  });
}

export const supportPlatformActions = [
  platformListTickets,
  platformGetTicket,
  platformCreateTicket,
  platformReply,
  platformUpdateTicket,
  platformAssign,
  platformEscalate,
  platformSuggest,
  platformDecideSuggestion,
  platformSupportOverview,
  platformSetAgent,
  platformRemoveAgent,
  listMacros,
  saveMacro,
  deleteMacro,
  saveCategory,
  listSupportSettings,
  saveSupportSettings,
];
