import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { aiConversations, aiProposals, encodeCursor } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import type { ActionRegistry } from '../actions/registry';
import type { ScopeTarget } from '../permissions/scope';
import { proposalEffects } from '../ai/effects';
import { readConversation, runAi, zAiBlock } from '../ai/engine';
import { AppError } from '../errors';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput } from './shared';

/**
 * Copilot (screen 13, web and phone): natural-language access to the whole system through the
 * AI engine. `POST /copilot/messages` is exactly what the iPhone app calls (CopilotReply).
 * Each message is one explicit, metered AI request; nothing runs by itself.
 */
let registryRef: ActionRegistry | null = null;
export function bindCopilotRegistry(registry: ActionRegistry): void {
  registryRef = registry;
}

const TAGS = ['copilot'];

/** Everyone uses the Copilot over their own conversations (own scope inside the organization). */
export const ownScope = (_i: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>): ScopeTarget =>
  ctx.tenant.orgId ? { kind: 'own', orgId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' } : { kind: 'platform' };
const zMoney = z.object({ amountCents: z.number().int(), currency: z.string().length(3) });

/** The iPhone app's AIProposal. */
export const zAppProposal = z.object({
  id: zId(),
  actionId: z.string(),
  input: z.unknown(),
  rationale: z.string(),
  summary: z.string(),
  effects: z.array(z.string()),
  cost: zMoney.nullable(),
  status: z.enum(['pending', 'confirmed', 'rejected', 'executed', 'failed', 'expired']),
  createdAt: zIso(),
});

export async function appProposals(ctx: ActionContext, ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await ctx.tx.select().from(aiProposals).where(inArray(aiProposals.id, ids));
  const now = ctx.services.now();
  return ids
    .map((id) => rows.find((r) => r.id === id))
    .filter((r): r is typeof aiProposals.$inferSelect => !!r)
    .map((p) => ({
      id: p.id,
      actionId: p.actionId,
      input: p.input,
      rationale: p.rationale,
      summary: registryRef?.get(p.actionId)?.summary[ctx.locale] ?? p.actionId,
      effects: proposalEffects(p.actionId, p.input as Record<string, unknown>, ctx.locale),
      cost: null,
      status: p.status === 'pending' && p.expiresAt <= now ? ('expired' as const) : p.status,
      createdAt: iso(p.createdAt),
    }));
}

const SYSTEM = [
  'You are the Copilot of the clinic. People ask about their agenda, patients, records, stock, finance, messages and the business.',
  'Prefer one precise answer over many. When listing things, call present_answer with a "list" card whose items link to the exact place in the app (e.g. "/pacientes/<patientId>", "/agenda?dia=YYYY-MM-DD&agendamento=<id>", "/estoque/lotes/<lotId>", "/mensagens/<conversationId>").',
  'For stock questions use a "stock_check" card; for money use a "metrics" card with amounts in minor units and their currency.',
  'Suggest at most 4 short follow-up questions in present_answer.suggestions.',
].join('\n');

export const copilotMessage = defineAction({
  id: 'copilot.messages.create',
  method: 'POST',
  path: '/copilot/messages',
  summary: S('Perguntar ao Copilot', 'Ask the Copilot', 'Preguntar al Copilot'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'copilot.conversation.use',
  scope: ownScope,
  audit: 'mutation',
  spend: { meter: 'ai.tokens.output' },
  ai: 'never',
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'user' },
  input: z.object({
    conversationId: zId().nullish(),
    message: z.string().trim().min(1).max(4000),
    inputMode: z.enum(['text', 'voice']).default('text'),
    locale: z.enum(['pt-BR', 'en', 'es']).optional(),
    /** Optional: stream the answer to the person's realtime channel with this id. */
    streamId: z.string().regex(/^[\w-]{8,64}$/).optional(),
    /** Optional: the page the person is on (helps the answer; never stored with names). */
    page: z.string().max(300).optional(),
  }),
  output: z.object({
    conversationId: zId(),
    messageId: zId(),
    text: z.string().nullable(),
    blocks: z.array(zAiBlock),
    proposals: z.array(zAppProposal),
    suggestions: z.array(z.string()),
    cost: zMoney.nullable(),
  }),
  handler: async (ctx, input) => {
    if (!registryRef) throw new Error('copilot needs the registry (bindCopilotRegistry)');
    const actor = requireActor(ctx);
    const now = ctx.services.now();
    const result = await runAi({
      base: { services: ctx.services, actor, tenant: ctx.tenant, request: ctx.request, locale: input.locale ?? ctx.locale },
      registry: registryRef,
      purpose: 'copilot',
      conversationId: input.conversationId ?? null,
      userText: input.message,
      inputMode: input.inputMode,
      systemPrompt: SYSTEM,
      context: [`now: ${now.toISOString()}`, `language: ${input.locale ?? ctx.locale}`, ctx.tenant.clinicId ? `clinicId: ${ctx.tenant.clinicId}` : null, input.page ? `page: ${input.page}` : null].filter(Boolean).join('\n'),
      allowProposals: true,
      structuredAnswer: true,
      streamId: input.streamId ?? null,
    });
    await ctx.audit({
      action: 'copilot.messages.create',
      targetType: 'ai_conversation',
      targetId: result.conversationId,
      metadata: { messageId: result.messageId, model: result.model, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, costCents: result.cost.amountCents, proposals: result.proposalIds },
    });
    return {
      conversationId: result.conversationId,
      messageId: result.messageId,
      text: result.text,
      blocks: result.blocks,
      proposals: await appProposals(ctx, result.proposalIds),
      suggestions: result.suggestions,
      cost: result.cost,
    };
  },
});

const zConversation = z.object({ id: zId(), purpose: z.string(), title: z.string().nullable(), messageCount: z.number().int(), lastMessageAt: zIso().nullable(), cost: zMoney, createdAt: zIso() });

export const listConversations = defineAction({
  id: 'copilot.conversations.list',
  method: 'GET',
  path: '/copilot/conversations',
  summary: S('Minhas conversas com o Copilot', 'My Copilot conversations', 'Mis conversaciones con el Copilot'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'copilot.conversation.use',
  scope: ownScope,
  audit: 'none',
  ai: 'never',
  input: z.object({ ...zPageInput }),
  output: z.object({ items: z.array(zConversation), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(aiConversations)
      .where(
        and(
          eq(aiConversations.userId, actor.userId),
          ctx.tenant.orgId ? eq(aiConversations.organizationId, ctx.tenant.orgId) : isNull(aiConversations.organizationId),
          eq(aiConversations.purpose, 'copilot'),
          isNull(aiConversations.deletedAt),
          cursor ? sql`(${aiConversations.createdAt}, ${aiConversations.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(aiConversations.createdAt), desc(aiConversations.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((c) => ({ id: c.id, purpose: c.purpose, title: c.title, messageCount: c.messageCount, lastMessageAt: isoOrNull(c.lastMessageAt), cost: { amountCents: c.costCents, currency: c.currency }, createdAt: iso(c.createdAt) })),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
    };
  },
});

export const getConversation = defineAction({
  id: 'copilot.conversations.get',
  method: 'GET',
  path: '/copilot/conversations/{conversationId}',
  summary: S('Uma conversa com o Copilot', 'A Copilot conversation', 'Una conversación con el Copilot'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'copilot.conversation.use',
  scope: ownScope,
  audit: 'none',
  ai: 'never',
  input: z.object({ conversationId: zId() }),
  output: z.object({
    id: zId(),
    title: z.string().nullable(),
    messages: z.array(z.object({ id: zId(), role: z.enum(['user', 'assistant']), text: z.string().nullable(), blocks: z.array(zAiBlock), suggestions: z.array(z.string()), proposals: z.array(zAppProposal), createdAt: zIso() })),
  }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [c] = await ctx.tx.select().from(aiConversations).where(and(eq(aiConversations.id, input.conversationId), eq(aiConversations.userId, actor.userId), isNull(aiConversations.deletedAt)));
    if (!c || c.organizationId !== ctx.tenant.orgId) throw new AppError('not_found', { details: { resource: 'ai_conversation' } });
    const messages = await readConversation({ services: ctx.services, actor, tenant: ctx.tenant, request: ctx.request, locale: ctx.locale }, c.id);
    const out = [];
    for (const m of messages) out.push({ ...m, proposals: await appProposals(ctx, m.proposalIds) });
    return { id: c.id, title: c.title, messages: out.map(({ proposalIds: _p, ...m }) => m) };
  },
});

export const copilotActions = [copilotMessage, listConversations, getConversation];
