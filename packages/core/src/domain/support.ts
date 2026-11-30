import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, helpTourProgress, newId, supportCategories, supportMessages, supportTickets, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import type { Locale } from '../i18n/index';
import { publishedArticle, publishedCount, searchArticles } from '../support/kb';
import { resolveSupportAttachments, supportAttachmentsOut } from '../support/files';
import { bodyAad, commentAad, createTicket, customerReply, userNames } from '../support/service';
import { notifyNetwork } from '../network/notify';
import { S, iso, isoOrNull, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zLocale, zPageInput } from './shared';

const TAGS = ['support'];
const org = { auth: 'session' as const, tenant: 'organization' as const, tags: TAGS };
const orgScope = (ctx: { tenant: { orgId: string | null; clinicId: string | null } }) =>
  ctx.tenant.clinicId ? { kind: 'clinic' as const, orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId } : { kind: 'organization' as const, orgId: ctx.tenant.orgId as string };

export const zPriority = z.enum(['low', 'normal', 'high', 'urgent']);
export const zTicketStatus = z.enum(['open', 'pending_customer', 'pending_internal', 'resolved', 'closed']);
/** An attachment as shown: the file's state and a short-lived signed URL (null until it is available). */
export const zAttachment = z.object({
  objectId: zId().nullable(),
  name: z.string(),
  size: z.number().int(),
  type: z.string(),
  status: z.enum(['processing', 'available', 'quarantined', 'rejected', 'missing']),
  url: z.string().nullable(),
});
/** A file uploaded through the platform's uploads (kind `support_attachment`) by the same person. */
export const zAttachmentRef = z.object({ objectId: zId() });
const zBody = () => z.string().trim().min(1).max(20_000);

const zCategory = z.object({ id: zId(), key: z.string(), name: z.string(), description: z.string().nullable(), defaultPriority: zPriority });

export async function categoriesOut(tx: Tx, locale: Locale) {
  const rows = await tx
    .select()
    .from(supportCategories)
    .where(and(isNull(supportCategories.deletedAt), eq(supportCategories.active, true)))
    .orderBy(asc(supportCategories.displayOrder), asc(supportCategories.id));
  return rows.map((c) => ({ id: c.id, key: c.key, name: c.name[locale] ?? c.name['pt-BR'], description: c.description ? (c.description[locale] ?? c.description['pt-BR']) : null, defaultPriority: c.defaultPriority }));
}

export const zPublicMessage = z.object({
  id: zId(),
  authorType: z.enum(['customer', 'agent', 'system']),
  authorName: z.string().nullable(),
  body: z.string(),
  attachments: z.array(zAttachment),
  createdAt: zIso(),
});

const zClinicTicket = z.object({
  id: zId(),
  number: z.number().int(),
  subject: z.string(),
  status: zTicketStatus,
  priority: zPriority,
  channel: z.string(),
  category: z.object({ id: zId(), name: z.string() }).nullable(),
  clinicId: zId().nullable(),
  requesterName: z.string().nullable(),
  assigneeName: z.string().nullable(),
  awaiting: z.enum(['agent', 'customer', 'none']),
  firstRespondedAt: zIso().nullable(),
  resolvedAt: zIso().nullable(),
  satisfactionScore: z.number().int().nullable(),
  canRate: z.boolean(),
  canReply: z.boolean(),
  createdAt: zIso(),
  updatedAt: zIso(),
});

type TicketRow = typeof supportTickets.$inferSelect;

async function clinicTicketsOut(ctx: ActionContext, rows: TicketRow[]) {
  const names = await userNames(ctx.tx, rows.flatMap((r) => [r.requesterUserId, r.assigneeUserId]));
  const cats = new Map((await categoriesOut(ctx.tx, ctx.locale)).map((c) => [c.id, c]));
  return rows.map((t) => ({
    id: t.id,
    number: t.number,
    subject: t.subject,
    status: t.status,
    priority: t.priority,
    channel: t.channel,
    category: t.categoryId && cats.get(t.categoryId) ? { id: t.categoryId, name: cats.get(t.categoryId)!.name } : null,
    clinicId: t.clinicId,
    requesterName: t.requesterUserId ? (names.get(t.requesterUserId) ?? null) : null,
    // The clinic sees the first name of the person who handles the ticket.
    assigneeName: t.assigneeUserId ? (names.get(t.assigneeUserId)?.split(' ')[0] ?? null) : null,
    awaiting: t.awaiting,
    firstRespondedAt: isoOrNull(t.firstRespondedAt),
    resolvedAt: isoOrNull(t.resolvedAt),
    satisfactionScore: t.satisfactionScore,
    canRate: t.status === 'resolved' || t.status === 'closed' ? t.satisfactionScore === null : false,
    canReply: t.status !== 'closed',
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
  }));
}

async function clinicTicket(ctx: ActionContext, id: string, lock = false) {
  const q = ctx.tx
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.id, id), eq(supportTickets.organizationId, ctx.tenant.orgId as string), isNull(supportTickets.deletedAt)));
  const [t] = lock ? await q.for('update') : await q;
  if (!t || (ctx.tenant.clinicId && t.clinicId && t.clinicId !== ctx.tenant.clinicId)) throw new AppError('not_found', { details: { resource: 'ticket' } });
  return t;
}

/** Public messages of a ticket, decrypted (internal notes never leave the platform team). */
export async function publicMessages(ctx: Pick<ActionContext, 'tx' | 'services'>, ticketId: string, includeInternal = false) {
  const rows = await ctx.tx
    .select()
    .from(supportMessages)
    .where(and(eq(supportMessages.ticketId, ticketId), isNull(supportMessages.deletedAt), includeInternal ? undefined : eq(supportMessages.visibility, 'public')))
    .orderBy(asc(supportMessages.createdAt), asc(supportMessages.id));
  const names = await userNames(ctx.tx, rows.map((r) => r.authorUserId));
  const files = await supportAttachmentsOut(ctx, rows.map((r) => r.attachments));
  return Promise.all(
    rows.map(async (m, i) => ({
      id: m.id,
      authorType: m.authorType,
      authorUserId: m.authorUserId,
      authorName: m.authorUserId ? (names.get(m.authorUserId) ?? null) : null,
      visibility: m.visibility,
      body: await ctx.services.crypto.decrypt(m.bodyCiphertext, bodyAad(m.id)),
      attachments: files[i]!,
      macroId: m.macroId,
      suggestionId: m.suggestionId,
      createdAt: iso(m.createdAt),
    })),
  );
}

export const listCategories = defineAction({
  ...org,
  id: 'support.category.list',
  method: 'GET',
  path: '/org/support/categories',
  summary: S('Categorias de suporte', 'Support categories', 'Categorías de soporte'),
  permission: 'support.ticket.read',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ items: z.array(zCategory) }),
  handler: async (ctx) => ({ items: await categoriesOut(ctx.tx, ctx.locale) }),
});

export const createClinicTicket = defineAction({
  ...org,
  id: 'support.ticket.create',
  method: 'POST',
  path: '/org/support/tickets',
  summary: S('Abrir um chamado de suporte', 'Open a support ticket', 'Abrir una solicitud de soporte'),
  permission: 'support.ticket.create',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    categoryId: zId().optional(),
    priority: zPriority.optional(),
    subject: z.string().trim().min(3).max(200),
    body: zBody(),
    /** Files uploaded first through the platform's uploads (kind `support_attachment`). */
    attachments: z.array(zAttachmentRef).max(10).default([]),
  }),
  output: zClinicTicket.extend({ messages: z.array(zPublicMessage) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const attachments = await resolveSupportAttachments(ctx.tx, ctx.tenant.orgId, actor.userId, input.attachments);
    const t = await createTicket(ctx.tx, ctx.services, {
      organizationId: ctx.tenant.orgId,
      clinicId: ctx.tenant.clinicId,
      requesterUserId: actor.userId,
      channel: 'app',
      categoryId: input.categoryId ?? null,
      priority: input.priority ?? null,
      subject: input.subject,
      body: input.body,
      locale: ctx.locale,
      attachments,
    });
    const [out] = await clinicTicketsOut(ctx, [t]);
    await ctx.audit({ action: 'support.ticket.create', targetType: 'support_ticket', targetId: t.id, after: { number: t.number, priority: t.priority, categoryId: t.categoryId } });
    return { ...out!, messages: (await publicMessages(ctx, t.id)).map(stripInternal) };
  },
});

const stripInternal = (m: Awaited<ReturnType<typeof publicMessages>>[number]) => ({ id: m.id, authorType: m.authorType, authorName: m.authorName, body: m.body, attachments: m.attachments, createdAt: m.createdAt });

export const listClinicTickets = defineAction({
  ...org,
  id: 'support.ticket.list',
  method: 'GET',
  path: '/org/support/tickets',
  summary: S('Chamados de suporte da clínica', 'The clinic’s support tickets', 'Solicitudes de soporte de la clínica'),
  permission: 'support.ticket.read',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, view: z.enum(['open', 'all']).default('all') }),
  output: pageOutput(zClinicTicket),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(supportTickets)
      .where(
        and(
          eq(supportTickets.organizationId, ctx.tenant.orgId as string),
          isNull(supportTickets.deletedAt),
          ctx.tenant.clinicId ? eq(supportTickets.clinicId, ctx.tenant.clinicId) : undefined,
          input.view === 'open' ? inArray(supportTickets.status, ['open', 'pending_customer', 'pending_internal']) : undefined,
          cursor ? sql`(${supportTickets.createdAt}, ${supportTickets.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(supportTickets.createdAt), desc(supportTickets.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: await clinicTicketsOut(ctx, page), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

export const getClinicTicket = defineAction({
  ...org,
  id: 'support.ticket.get',
  method: 'GET',
  path: '/org/support/tickets/{ticketId}',
  summary: S('Um chamado de suporte e a conversa', 'A support ticket and its conversation', 'Una solicitud de soporte y la conversación'),
  permission: 'support.ticket.read',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'read',
  ai: 'read',
  input: z.object({ ticketId: zId() }),
  output: zClinicTicket.extend({ messages: z.array(zPublicMessage) }),
  handler: async (ctx, input) => {
    const t = await clinicTicket(ctx, input.ticketId);
    const [out] = await clinicTicketsOut(ctx, [t]);
    return { ...out!, messages: (await publicMessages(ctx, t.id)).map(stripInternal) };
  },
});

export const replyClinicTicket = defineAction({
  ...org,
  id: 'support.ticket.reply',
  method: 'POST',
  path: '/org/support/tickets/{ticketId}/messages',
  summary: S('Responder ao suporte (reabre um chamado resolvido)', 'Reply to support (reopens a resolved ticket)', 'Responder al soporte (reabre una solicitud resuelta)'),
  permission: 'support.ticket.create',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ ticketId: zId(), body: zBody(), attachments: z.array(zAttachmentRef).max(10).default([]) }),
  output: zClinicTicket.extend({ messages: z.array(zPublicMessage) }),
  handler: async (ctx, input) => {
    const t = await clinicTicket(ctx, input.ticketId, true);
    const actor = requireActor(ctx);
    const attachments = await resolveSupportAttachments(ctx.tx, t.organizationId, actor.userId, input.attachments);
    const after = await customerReply(ctx.tx, ctx.services, t, { body: input.body, authorUserId: actor.userId, attachments });
    await ctx.audit({ action: 'support.ticket.reply', targetType: 'support_ticket', targetId: t.id, before: { status: t.status }, after: { status: after.status } });
    const [out] = await clinicTicketsOut(ctx, [after]);
    return { ...out!, messages: (await publicMessages(ctx, t.id)).map(stripInternal) };
  },
});

export const resolveClinicTicket = defineAction({
  ...org,
  id: 'support.ticket.resolve',
  method: 'POST',
  path: '/org/support/tickets/{ticketId}/resolve',
  summary: S('Marcar o chamado como resolvido', 'Mark the ticket as resolved', 'Marcar la solicitud como resuelta'),
  permission: 'support.ticket.create',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ticketId: zId() }),
  output: zClinicTicket,
  handler: async (ctx, input) => {
    const t = await clinicTicket(ctx, input.ticketId, true);
    if (t.status === 'resolved' || t.status === 'closed') throw new AppError('invalid_state', { details: { status: t.status } });
    const [after] = await ctx.tx.update(supportTickets).set({ status: 'resolved', resolvedAt: ctx.services.now(), awaiting: 'none' }).where(eq(supportTickets.id, t.id)).returning();
    const [out] = await clinicTicketsOut(ctx, [after!]);
    return out!;
  },
});

export const rateClinicTicket = defineAction({
  ...org,
  id: 'support.ticket.rate',
  method: 'POST',
  path: '/org/support/tickets/{ticketId}/rating',
  summary: S('Avaliar o atendimento', 'Rate the support', 'Valorar la atención'),
  permission: 'support.ticket.create',
  scope: (_i, ctx) => orgScope(ctx),
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ ticketId: zId(), score: z.number().int().min(1).max(5), comment: z.string().trim().max(2000).optional() }),
  output: zClinicTicket,
  handler: async (ctx, input) => {
    const t = await clinicTicket(ctx, input.ticketId, true);
    if (t.status !== 'resolved' && t.status !== 'closed') throw new AppError('invalid_state', { details: { reason: 'not_resolved' } });
    if (t.satisfactionScore !== null) throw new AppError('conflict', { details: { reason: 'already_rated' } });
    const [after] = await ctx.tx
      .update(supportTickets)
      .set({ satisfactionScore: input.score, satisfactionCommentCiphertext: input.comment ? ctx.services.crypto.encrypt(input.comment, commentAad(t.id)) : null, ratedAt: ctx.services.now() })
      .where(eq(supportTickets.id, t.id))
      .returning();
    if (t.assigneeUserId && input.score <= 2) {
      await notifyNetwork(ctx.tx, ctx.services, {
        userIds: [t.assigneeUserId],
        category: 'support',
        kind: 'ticket.low_rating',
        title: { 'pt-BR': 'Avaliação baixa no atendimento', en: 'Low support rating', es: 'Valoración baja de la atención' },
        body: { 'pt-BR': `#${t.number} · nota ${input.score}`, en: `#${t.number} · score ${input.score}`, es: `#${t.number} · nota ${input.score}` },
        link: `/founder/suporte?chamado=${t.id}`,
        organizationId: t.organizationId,
        dedupeKey: `ticket.rating:${t.id}`,
      });
    }
    await ctx.audit({ action: 'support.ticket.rate', targetType: 'support_ticket', targetId: t.id, after: { score: input.score } });
    const [out] = await clinicTicketsOut(ctx, [after!]);
    return out!;
  },
});

// ── Help center (every signed-in person, in-app articles) ─────────────────────────
const zArticleSummary = z.object({ id: zId(), slug: z.string(), ref: z.string(), categoryId: zId().nullable(), categoryKey: z.string().nullable(), locale: zLocale(), title: z.string(), summary: z.string(), publishedAt: zIso().nullable() });
const zArticle = zArticleSummary.extend({ body: z.string(), locales: z.array(zLocale()) });
const self = { auth: 'session' as const, tenant: 'none' as const, tags: ['help'] };

export const helpArticles = defineAction({
  ...self,
  id: 'help.article.list',
  method: 'GET',
  path: '/help/articles',
  summary: S('Central de ajuda: artigos e busca', 'Help center: articles and search', 'Centro de ayuda: artículos y búsqueda'),
  permission: 'help.article.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ q: z.string().trim().max(200).optional(), locale: zLocale().optional(), categoryId: zId().optional() }),
  output: z.object({ items: z.array(zArticleSummary), total: z.number().int(), categories: z.array(zCategory) }),
  handler: async (ctx, input) => {
    const locale = input.locale ?? ctx.locale;
    return {
      items: await searchArticles(ctx.tx, { locale, audience: 'in_app', q: input.q ?? null, categoryId: input.categoryId ?? null, limit: 100 }),
      total: await publishedCount(ctx.tx, locale),
      categories: await categoriesOut(ctx.tx, locale),
    };
  },
});

export const helpArticle = defineAction({
  ...self,
  id: 'help.article.get',
  method: 'GET',
  path: '/help/articles/{slug}',
  summary: S('Um artigo da central de ajuda', 'A help-center article', 'Un artículo del centro de ayuda'),
  permission: 'help.article.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120), locale: zLocale().optional() }),
  output: zArticle,
  handler: async (ctx, input) => {
    const a = await publishedArticle(ctx.tx, { slug: input.slug, locale: input.locale ?? ctx.locale, audience: 'in_app', countView: true });
    if (!a) throw new AppError('not_found', { details: { resource: 'article' } });
    return { ...a, locales: [...a.locales] };
  },
});

// ── Guided tour of the help page (skip and resume) ────────────────────────────────
export const TOUR_STEPS = 4;
const zTour = z.object({ tourKey: z.string(), step: z.number().int(), steps: z.number().int(), state: z.enum(['not_started', 'in_progress', 'skipped', 'completed']) });

async function tourOut(tx: Tx, userId: string, key: string) {
  const [row] = await tx.select().from(helpTourProgress).where(and(eq(helpTourProgress.userId, userId), eq(helpTourProgress.tourKey, key), isNull(helpTourProgress.deletedAt)));
  const state = !row ? 'not_started' : row.completedAt ? 'completed' : row.skippedAt ? 'skipped' : 'in_progress';
  return { tourKey: key, step: row?.step ?? 0, steps: TOUR_STEPS, state } as const;
}

export const getTour = defineAction({
  ...self,
  id: 'help.tour.get',
  method: 'GET',
  path: '/help/tour',
  summary: S('Estado do tour guiado da ajuda', 'Help guided-tour state', 'Estado del recorrido guiado de la ayuda'),
  permission: 'help.article.read',
  audit: 'none',
  ai: 'never',
  input: z.object({ tourKey: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40).default('help_first_access') }),
  output: zTour,
  handler: async (ctx, input) => tourOut(ctx.tx, requireActor(ctx).userId, input.tourKey),
});

export const updateTour = defineAction({
  ...self,
  id: 'help.tour.update',
  method: 'POST',
  path: '/help/tour',
  summary: S('Avançar, pular, retomar ou concluir o tour guiado', 'Advance, skip, resume or finish the guided tour', 'Avanzar, omitir, retomar o concluir el recorrido guiado'),
  permission: 'help.article.read',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ tourKey: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40).default('help_first_access'), action: z.enum(['advance', 'back', 'skip', 'resume', 'complete', 'restart']) }),
  output: zTour,
  handler: async (ctx, input) => {
    const userId = requireActor(ctx).userId;
    const now = ctx.services.now();
    const [row] = await ctx.tx.select().from(helpTourProgress).where(and(eq(helpTourProgress.userId, userId), eq(helpTourProgress.tourKey, input.tourKey), isNull(helpTourProgress.deletedAt))).for('update');
    const current = row ?? { step: 0, skippedAt: null, completedAt: null };
    const next = { step: current.step, skippedAt: current.skippedAt, completedAt: current.completedAt };
    switch (input.action) {
      case 'advance':
        next.step = Math.min(TOUR_STEPS, current.step + 1);
        next.skippedAt = null;
        if (next.step >= TOUR_STEPS) next.completedAt = now;
        break;
      case 'back':
        next.step = Math.max(0, current.step - 1);
        break;
      case 'skip':
        next.skippedAt = now;
        break;
      case 'resume':
        next.skippedAt = null;
        break;
      case 'complete':
        next.step = TOUR_STEPS;
        next.completedAt = now;
        break;
      case 'restart':
        next.step = 0;
        next.skippedAt = null;
        next.completedAt = null;
        break;
    }
    if (row) await ctx.tx.update(helpTourProgress).set(next).where(eq(helpTourProgress.id, row.id));
    else await ctx.tx.insert(helpTourProgress).values({ id: newId(), userId, tourKey: input.tourKey, ...next });
    return tourOut(ctx.tx, userId, input.tourKey);
  },
});

// ── Public help center (the site) ─────────────────────────────────────────────────
const pub = { auth: 'public' as const, tenant: 'none' as const, tags: ['public'], permission: null, audit: 'none' as const, ai: 'never' as const };

export const publicHelpArticles = defineAction({
  ...pub,
  id: 'public.help.article_list',
  method: 'GET',
  path: '/public/help/articles',
  summary: S('Artigos públicos da central de ajuda', 'Public help-center articles', 'Artículos públicos del centro de ayuda'),
  rateLimit: { max: 120, windowSeconds: 60, by: 'ip' },
  input: z.object({ locale: zLocale().default('pt-BR'), q: z.string().trim().max(200).optional() }),
  output: z.object({ items: z.array(zArticleSummary) }),
  handler: async (ctx, input) => ({ items: await searchArticles(ctx.tx, { locale: input.locale, audience: 'public', q: input.q ?? null, limit: 100 }) }),
});

export const publicHelpArticle = defineAction({
  ...pub,
  id: 'public.help.article_get',
  method: 'GET',
  path: '/public/help/articles/{slug}',
  summary: S('Um artigo público da central de ajuda', 'A public help-center article', 'Un artículo público del centro de ayuda'),
  rateLimit: { max: 120, windowSeconds: 60, by: 'ip' },
  input: z.object({ slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120), locale: zLocale().default('pt-BR') }),
  output: zArticle,
  handler: async (ctx, input) => {
    const a = await publishedArticle(ctx.tx, { slug: input.slug, locale: input.locale, audience: 'public', countView: true });
    if (!a) throw new AppError('not_found', { details: { resource: 'article' } });
    return { ...a, locales: [...a.locales] };
  },
});

export const supportClinicActions = [
  listCategories,
  createClinicTicket,
  listClinicTickets,
  getClinicTicket,
  replyClinicTicket,
  resolveClinicTicket,
  rateClinicTicket,
  helpArticles,
  helpArticle,
  getTour,
  updateTour,
  publicHelpArticles,
  publicHelpArticle,
];
