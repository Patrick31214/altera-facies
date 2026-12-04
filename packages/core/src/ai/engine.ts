import type Anthropic from '@anthropic-ai/sdk';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { aiConversations, aiMessages, newId, withContext, type Tx } from '@af/db';
import { executeAction, type ExecutionBase } from '../actions/executor';
import { buildAiTools, actionIdOfTool, toolNameOf } from '../actions/openapi';
import type { ActionRegistry } from '../actions/registry';
import type { AnyAction } from '../actions/types';
import { aadFor } from '../crypto/fields';
import { AppError, isAppError } from '../errors';
import { permissionDefinition } from '../permissions/catalog';
import { currentUsagePrice, type UsagePrice } from '../spend/guard';
import { userChannel } from '../platform/realtime';
import type { AiUsage } from './model';
import { minimise, Pseudonymiser } from './minimise';

/**
 * The AI engine (law 8: the AI never takes decisions; law 15: nothing that spends money starts
 * by itself, every cost is metered and stoppable).
 *
 * One `runAi` call = one explicit request from a signed-in person. Claude may call the action
 * registry as tools *under that person's permissions*:
 * - `read` actions run through the normal executor as the person (permission, tenant, audit);
 * - `propose` actions only create an AI proposal (contracts §3) that a permitted human confirms;
 * - nothing else is reachable.
 * Before every model call the spend guard checks the Founder's kill switch and limits; after it
 * the usage is recorded in the spend ledger (input, output, cache read and cache write tokens).
 * Tool outputs are minimised (identifiers removed, patient names pseudonymised) before the model
 * sees them. Conversations are private to the person and encrypted at rest.
 */

export const AI_METERS = {
  input: 'ai.tokens.input',
  output: 'ai.tokens.output',
  cacheRead: 'ai.tokens.cache_read',
  cacheWrite: 'ai.tokens.cache_write',
} as const;

const zMoney = z.object({ amountCents: z.number().int(), currency: z.string().length(3) });

/** Structured answer cards (the iPhone Copilot's `CopilotBlock`, also rendered on the web). */
export const zAiBlock = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stock_check'),
    title: z.string().max(200),
    lines: z.array(z.object({ label: z.string().max(200), needed: z.string().max(100), available: z.number().int(), sufficient: z.boolean() })).max(30),
  }),
  z.object({
    type: z.literal('metrics'),
    title: z.string().max(200),
    primary: z.object({ label: z.string().max(200), value: zMoney, caption: z.string().max(200).nullable() }),
    secondary: z.object({ label: z.string().max(200), value: zMoney, caption: z.string().max(200).nullable() }).nullable().optional(),
  }),
  z.object({
    type: z.literal('list'),
    title: z.string().max(200),
    items: z.array(z.object({ title: z.string().max(200), subtitle: z.string().max(300).nullable(), link: z.string().max(500).nullable() })).max(50),
  }),
]);
export type AiBlock = z.infer<typeof zAiBlock>;

const PRESENT_TOOL = 'present_answer';
const zPresent = z.object({ blocks: z.array(zAiBlock).max(8).default([]), suggestions: z.array(z.string().max(120)).max(4).default([]) });

export type AiStreamEvent =
  | { readonly type: 'text'; readonly delta: string }
  | { readonly type: 'tool'; readonly name: string; readonly actionId: string; readonly status: 'started' | 'done' | 'failed' }
  | { readonly type: 'proposal'; readonly proposalId: string; readonly actionId: string }
  | { readonly type: 'done' };

export interface AiRunOptions {
  readonly base: ExecutionBase;
  readonly registry: ActionRegistry;
  readonly purpose: string;
  readonly conversationId?: string | null;
  readonly userText: string;
  readonly inputMode?: 'text' | 'voice';
  /** Static instructions for this purpose (cached). Never put volatile data here. */
  readonly systemPrompt: string;
  /** Volatile context (date, clinic, page) sent after the cache breakpoint. */
  readonly context?: string;
  /** Narrows the tools (e.g. by tag). Permissions always apply on top. */
  readonly toolFilter?: (action: AnyAction) => boolean;
  readonly allowProposals?: boolean;
  /** Lets the model return structured cards and follow-up suggestions. */
  readonly structuredAnswer?: boolean;
  readonly maxRounds?: number;
  readonly maxTokens?: number;
  readonly effort?: 'low' | 'medium' | 'high';
  /** Streams to the person's realtime channel (`user:<id>`) with this correlation id. */
  readonly streamId?: string | null;
}

export interface AiRunResult {
  readonly conversationId: string;
  readonly messageId: string;
  readonly text: string | null;
  readonly blocks: AiBlock[];
  readonly suggestions: string[];
  readonly proposalIds: string[];
  readonly usage: AiUsage;
  readonly cost: { amountCents: number; currency: string };
  readonly model: string;
  readonly stopReason: string | null;
}

interface StoredContent {
  readonly content: Anthropic.ContentBlockParam[] | string;
  readonly pseudonyms?: Record<string, string>;
  readonly display?: { text: string | null; blocks: AiBlock[]; suggestions: string[] };
}

const MAX_TOOL_RESULT_CHARS = 24_000;

/** The tools offered to the model for this person in this tenant (sorted, so the cache prefix is stable). */
export function toolsFor(registry: ActionRegistry, base: ExecutionBase, perms: { holdsAnywhere(key: string): boolean }, opts: { filter?: (a: AnyAction) => boolean; allowProposals: boolean }) {
  const allowed = (a: AnyAction) => {
    if (!a.permission) return false;
    if (a.ai === 'propose' && !opts.allowProposals) return false;
    if (a.tenant === 'clinic' && !base.tenant.clinicId) return false;
    if (a.tenant === 'organization' && !base.tenant.orgId) return false;
    if (opts.filter && !opts.filter(a)) return false;
    const def = permissionDefinition(a.permission);
    return !!def && (def.selfService || perms.holdsAnywhere(a.permission));
  };
  return buildAiTools(registry, allowed).map((t): Anthropic.Tool => {
    if (t.policy === 'read') return { name: t.name, description: t.description, input_schema: t.input_schema as Anthropic.Tool.InputSchema };
    return {
      name: t.name,
      description: `${t.description} Provide the action input and a short rationale the person will read before confirming.`,
      input_schema: {
        type: 'object',
        properties: { input: t.input_schema, rationale: { type: 'string', minLength: 3, maxLength: 2000 } },
        required: ['input', 'rationale'],
        additionalProperties: false,
      },
    };
  });
}

function presentTool(): Anthropic.Tool {
  return {
    name: PRESENT_TOOL,
    description:
      'Show the final answer as cards (stock checks, money metrics, lists with links to the exact place in the app) and up to 4 short follow-up suggestions. Call it at most once, at the end, when cards help.',
    input_schema: z.toJSONSchema(zPresent, { io: 'input' }) as Anthropic.Tool.InputSchema,
  };
}

const ENGINE_RULES = [
  'You are the assistant inside a facial-aesthetics clinic platform. You read, explain and propose; you never decide.',
  'Use the tools to read real data. Never invent numbers, names, dates or stock: if a tool cannot answer, say so.',
  'Actions that change anything are proposals: they run only after a permitted person confirms them in the app. Never say something was done when you only proposed it.',
  'Patient names may appear as pseudonyms like "Paciente·7F3A"; use them exactly as given.',
  'Simulations are always "simulação ilustrativa"; anatomy content is estimated and educational. You do not diagnose or prescribe.',
  'Answer in the language of the person (default Brazilian Portuguese), briefly and precisely.',
].join('\n');

/** Tokens the API adds around a request (roles, message and system framing): a generous fixed allowance. */
const FRAMING_TOKENS = 64;

/**
 * The most a single-round request without tools and without history can cost (law 15: the price is shown before
 * the tap), in the organisation's usage prices. A token always covers at least one byte of text, so the input is
 * at most its UTF-8 bytes plus the framing allowance, billed at the dearest of the input, cache-write and
 * cache-read prices; the output is at most `maxTokens`. Each ledger entry is rounded on its own (≤ ½ cent each,
 * four meters), hence the 2 cents. Null when none of the AI meters has a price (the call is then not charged).
 */
export async function maxSingleAiRunCost(
  tx: Tx,
  orgId: string | null,
  request: { readonly systemPrompt: string; readonly context?: string; readonly userText: string; readonly maxTokens: number },
): Promise<{ amountCents: number; currency: string } | null> {
  const prices = await Promise.all(Object.values(AI_METERS).map((m) => currentUsagePrice(tx, m, orgId)));
  const [input, output, cacheRead, cacheWrite] = prices;
  if (prices.every((p) => p === null)) return null;
  const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
  const inputTokens =
    bytes(`${ENGINE_RULES}\n\n${request.systemPrompt}`) + (request.context ? bytes(`<context>\n${request.context}\n</context>`) : 0) + bytes(request.userText) + FRAMING_TOKENS;
  const perToken = (p: UsagePrice | null | undefined) => (p ? p.unitPriceCents / p.perQuantity : 0);
  const exact = inputTokens * Math.max(perToken(input), perToken(cacheRead), perToken(cacheWrite)) + request.maxTokens * perToken(output);
  const currency = prices.find((p) => p !== null)!.currency;
  return { amountCents: Math.ceil(exact) + 2, currency };
}

/** Runs one AI request (see the module comment). Throws AppError('spend_paused' | 'spend_limit_reached' | 'ai_unavailable'). */
export async function runAi(opts: AiRunOptions): Promise<AiRunResult> {
  const { base, registry } = opts;
  const { services } = base;
  const actor = base.actor;
  if (!actor) throw new AppError('unauthenticated');
  if (!services.ai.configured) throw new AppError('ai_unavailable', { details: { reason: 'not_configured' } });
  const perms = await services.permissions.forUser(actor.userId);
  const orgId = base.tenant.orgId;
  const dbCtx = { scope: 'tenant' as const, userId: actor.userId, orgId };

  // Conversation (private to the person)
  const conversation = await withContext(services.db, dbCtx, async (tx) => {
    if (opts.conversationId) {
      const [c] = await tx
        .select()
        .from(aiConversations)
        .where(and(eq(aiConversations.id, opts.conversationId), eq(aiConversations.userId, actor.userId), isNull(aiConversations.deletedAt)));
      if (!c) throw new AppError('not_found', { details: { resource: 'ai_conversation' } });
      if (c.organizationId !== orgId) throw new AppError('tenant_invalid');
      return c;
    }
    const [c] = await tx
      .insert(aiConversations)
      .values({ id: newId(), organizationId: orgId, clinicId: base.tenant.clinicId, userId: actor.userId, purpose: opts.purpose, title: opts.userText.slice(0, 80), model: services.ai.defaultModel })
      .returning();
    return c!;
  });

  const history = await withContext(services.db, dbCtx, (tx) =>
    tx.select().from(aiMessages).where(and(eq(aiMessages.conversationId, conversation.id), isNull(aiMessages.deletedAt))).orderBy(asc(aiMessages.seq)),
  );
  const known: Record<string, string> = {};
  const messages: Anthropic.MessageParam[] = [];
  for (const m of history.slice(-40)) {
    const stored = JSON.parse(await services.crypto.decrypt(m.contentCiphertext, aadFor('ai_messages', 'content', m.id))) as StoredContent;
    Object.assign(known, stored.pseudonyms ?? {});
    messages.push({ role: m.role, content: stored.content });
  }
  // Keep the transcript well-formed: it must start with the person and alternate.
  while (messages.length && messages[0]!.role !== 'user') messages.shift();
  const pseudonyms = new Pseudonymiser(services.config.secretKey, conversation.id, known);
  const firstNewIndex = messages.length;
  const userContent: Anthropic.ContentBlockParam[] = [];
  if (opts.context) userContent.push({ type: 'text', text: `<context>\n${opts.context}\n</context>` });
  userContent.push({ type: 'text', text: opts.userText });
  messages.push({ role: 'user', content: userContent });

  const tools = toolsFor(registry, base, perms, { filter: opts.toolFilter, allowProposals: opts.allowProposals ?? true });
  if (opts.structuredAnswer) tools.push(presentTool());
  if (tools.length) tools[tools.length - 1] = { ...tools[tools.length - 1]!, cache_control: { type: 'ephemeral' } };
  const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: `${ENGINE_RULES}\n\n${opts.systemPrompt}`, cache_control: { type: 'ephemeral' } }];

  const messageId = newId();
  const emit = async (event: AiStreamEvent) => {
    if (!opts.streamId) return;
    await services.realtime
      .publish(userChannel(actor.userId), { type: 'ai.stream', data: { streamId: opts.streamId, conversationId: conversation.id, messageId, ...event } })
      .catch(() => undefined);
  };

  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let cost = 0;
  let currency = 'BRL';
  let model = services.ai.defaultModel;
  let stopReason: string | null = null;
  let finalText: string[] = [];
  let present: z.infer<typeof zPresent> = { blocks: [], suggestions: [] };
  const proposalIds: string[] = [];
  const maxRounds = opts.maxRounds ?? 6;

  for (let round = 0; ; round++) {
    // Law 15: the Founder's kill switch and limits are checked before every model call.
    await services.spend.assertAllowed({ orgId, meter: AI_METERS.input });
    await services.spend.assertAllowed({ orgId, meter: AI_METERS.output });
    let pending = '';
    const response = await services.ai.create({
      system,
      tools,
      messages,
      maxTokens: opts.maxTokens ?? 16_000,
      effort: opts.effort ?? 'medium',
      onText: (delta) => {
        pending += delta;
        if (pending.length >= 24 || delta.includes('\n')) {
          void emit({ type: 'text', delta: pseudonyms.reidentify(pending) });
          pending = '';
        }
      },
    });
    if (pending) await emit({ type: 'text', delta: pseudonyms.reidentify(pending) });
    model = response.model;
    stopReason = response.stopReason;
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    usage.cacheReadTokens += response.usage.cacheReadTokens;
    usage.cacheWriteTokens += response.usage.cacheWriteTokens;
    const metered = await meter(base, orgId, `${messageId}:${round}`, response.usage);
    cost += metered.amountCents;
    currency = metered.currency;

    messages.push({ role: 'assistant', content: response.content as unknown as Anthropic.ContentBlockParam[] });
    const texts = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text);
    if (texts.length) finalText = texts;
    const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
    if (response.stopReason === 'refusal') throw new AppError('ai_refused');
    if (response.stopReason !== 'tool_use' || toolUses.length === 0) break;
    if (round + 1 >= maxRounds) {
      // Close the open tool calls so the transcript stays valid, then stop.
      messages.push({ role: 'user', content: toolUses.map((t) => ({ type: 'tool_result' as const, tool_use_id: t.id, content: 'Tool budget for this request reached.', is_error: true })) });
      break;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const use of toolUses) {
      results.push(await runTool(use));
    }
    messages.push({ role: 'user', content: results });
  }

  async function runTool(use: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> {
    const fail = (message: string): Anthropic.ToolResultBlockParam => ({ type: 'tool_result', tool_use_id: use.id, content: message, is_error: true });
    if (use.name === PRESENT_TOOL && opts.structuredAnswer) {
      const parsed = zPresent.safeParse(use.input);
      if (!parsed.success) return fail(`Invalid cards: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      present = parsed.data;
      return { type: 'tool_result', tool_use_id: use.id, content: 'Shown to the person.' };
    }
    const actionId = actionIdOfTool(use.name);
    const action = registry.get(actionId);
    if (!action || action.ai === 'never' || !tools.some((t) => t.name === toolNameOf(actionId))) return fail('This tool is not available.');
    await emit({ type: 'tool', name: use.name, actionId, status: 'started' });
    try {
      if (action.ai === 'read') {
        const parsed = action.input.safeParse(use.input);
        if (!parsed.success) return fail(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
        const out = await executeAction(action, use.input, base);
        const patientContext = action.tags.some((t) => ['patients', 'clinical', 'records', 'agenda', 'care', 'passport', 'photos', 'consents'].includes(t));
        let json = JSON.stringify(minimise(out.output, pseudonyms, '', patientContext));
        if (json.length > MAX_TOOL_RESULT_CHARS) json = `${json.slice(0, MAX_TOOL_RESULT_CHARS)}… [truncated: ask for a narrower query or the next page]`;
        await emit({ type: 'tool', name: use.name, actionId, status: 'done' });
        return { type: 'tool_result', tool_use_id: use.id, content: json };
      }
      // propose: create a proposal; nothing runs until a permitted human confirms it.
      const wrapper = z.object({ input: z.record(z.string(), z.unknown()), rationale: z.string().min(3).max(2000) }).safeParse(use.input);
      if (!wrapper.success) return fail('Provide {"input": {...}, "rationale": "..."}.');
      const createProposal = registry.get('ai.proposal.create');
      if (!createProposal) return fail('Proposals are not available.');
      const out = await executeAction(createProposal, { actionId, input: wrapper.data.input, rationale: wrapper.data.rationale, model, conversationRef: conversation.id }, base);
      const proposal = out.output as { id: string; actionSummary: string };
      proposalIds.push(proposal.id);
      await emit({ type: 'proposal', proposalId: proposal.id, actionId });
      await emit({ type: 'tool', name: use.name, actionId, status: 'done' });
      return { type: 'tool_result', tool_use_id: use.id, content: `Proposal ${proposal.id} created ("${proposal.actionSummary}"). It waits for a permitted person to confirm it; it has NOT been executed.` };
    } catch (error) {
      await emit({ type: 'tool', name: use.name, actionId, status: 'failed' });
      if (isAppError(error)) {
        // Spending stops are not tool errors: they stop the whole request.
        if (error.code === 'spend_paused' || error.code === 'spend_limit_reached') throw error;
        return fail(`Error ${error.code}${Object.keys(error.details).length ? ` ${JSON.stringify(error.details)}` : ''}`);
      }
      throw error;
    }
  }

  const text = finalText.length ? pseudonyms.reidentify(finalText.join('\n\n')).trim() || null : null;
  const display = {
    text,
    blocks: present.blocks.map((b) => JSON.parse(pseudonyms.reidentify(JSON.stringify(b))) as AiBlock),
    suggestions: present.suggestions.map((s) => pseudonyms.reidentify(s)),
  };

  // Persist the new turns (encrypted) and the totals.
  await withContext(services.db, dbCtx, async (tx) => {
    const [{ maxSeq } = { maxSeq: -1 }] = await tx
      .select({ maxSeq: sql<number>`coalesce(max(${aiMessages.seq}), -1)::int` })
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conversation.id));
    let seq = maxSeq;
    const fresh = messages.slice(firstNewIndex);
    for (let i = 0; i < fresh.length; i++) {
      const m = fresh[i]!;
      const id = i === fresh.length - 1 && m.role === 'assistant' ? messageId : newId();
      const isLast = i === fresh.length - 1;
      const stored: StoredContent = { content: m.content, pseudonyms: pseudonyms.toJSON(), ...(isLast ? { display } : {}) };
      await insertMessage(tx, {
        id,
        conversationId: conversation.id,
        organizationId: orgId,
        userId: actor.userId,
        seq: ++seq,
        role: m.role === 'assistant' ? 'assistant' : 'user',
        contentCiphertext: services.crypto.encrypt(JSON.stringify(stored), aadFor('ai_messages', 'content', id)),
        inputMode: i === 0 ? (opts.inputMode ?? 'text') : null,
        model: m.role === 'assistant' ? model : null,
        stopReason: isLast ? stopReason : null,
        inputTokens: isLast ? usage.inputTokens : 0,
        outputTokens: isLast ? usage.outputTokens : 0,
        cacheReadTokens: isLast ? usage.cacheReadTokens : 0,
        cacheWriteTokens: isLast ? usage.cacheWriteTokens : 0,
        costCents: isLast ? cost : 0,
        currency,
        proposalIds: isLast ? proposalIds : [],
      });
    }
    await tx
      .update(aiConversations)
      .set({
        messageCount: sql`${aiConversations.messageCount} + ${fresh.length}`,
        inputTokens: sql`${aiConversations.inputTokens} + ${usage.inputTokens}`,
        outputTokens: sql`${aiConversations.outputTokens} + ${usage.outputTokens}`,
        costCents: sql`${aiConversations.costCents} + ${cost}`,
        currency,
        model,
        lastMessageAt: services.now(),
      })
      .where(eq(aiConversations.id, conversation.id));
  });
  await emit({ type: 'done' });
  return { conversationId: conversation.id, messageId, text, blocks: display.blocks, suggestions: display.suggestions, proposalIds, usage, cost: { amountCents: cost, currency }, model, stopReason };
}

async function insertMessage(tx: Tx, values: typeof aiMessages.$inferInsert) {
  await tx.insert(aiMessages).values(values);
}

/** Records one model call's usage in the spend ledger (idempotent by key). */
async function meter(base: ExecutionBase, orgId: string | null, key: string, u: AiUsage): Promise<{ amountCents: number; currency: string }> {
  const { services, actor, tenant } = base;
  let amount = 0;
  await withContext(services.db, { scope: 'system' }, async (tx) => {
    const entries: [string, number][] = [
      [AI_METERS.input, u.inputTokens],
      [AI_METERS.output, u.outputTokens],
      [AI_METERS.cacheRead, u.cacheReadTokens],
      [AI_METERS.cacheWrite, u.cacheWriteTokens],
    ];
    for (const [meterKey, quantity] of entries) {
      if (quantity <= 0) continue;
      const e = await services.spend.record(tx, {
        orgId,
        clinicId: tenant.clinicId,
        meter: meterKey,
        quantity,
        idempotencyKey: `ai:${key}:${meterKey}`,
        sourceType: 'action',
        sourceId: key,
        actorUserId: actor?.userId ?? null,
      });
      amount += e.amountCents;
    }
  });
  return { amountCents: amount, currency: 'BRL' };
}

/** Reads a conversation's turns as shown to the person (re-identified). */
export async function readConversation(base: ExecutionBase, conversationId: string) {
  const actor = base.actor;
  if (!actor) throw new AppError('unauthenticated');
  const rows = await withContext(base.services.db, { scope: 'tenant', userId: actor.userId, orgId: base.tenant.orgId }, (tx) =>
    tx.select().from(aiMessages).where(and(eq(aiMessages.conversationId, conversationId), eq(aiMessages.userId, actor.userId), isNull(aiMessages.deletedAt))).orderBy(asc(aiMessages.seq)),
  );
  const out: { id: string; role: 'user' | 'assistant'; text: string | null; blocks: AiBlock[]; suggestions: string[]; proposalIds: string[]; createdAt: string }[] = [];
  for (const m of rows) {
    const stored = JSON.parse(await base.services.crypto.decrypt(m.contentCiphertext, aadFor('ai_messages', 'content', m.id))) as StoredContent;
    if (m.role === 'user') {
      const content = typeof stored.content === 'string' ? stored.content : stored.content.filter((b) => b.type === 'text').map((b) => (b).text).filter((t) => !t.startsWith('<context>')).join('\n');
      if (content) out.push({ id: m.id, role: 'user', text: content, blocks: [], suggestions: [], proposalIds: [], createdAt: m.createdAt.toISOString() });
    } else if (stored.display) {
      out.push({ id: m.id, role: 'assistant', text: stored.display.text, blocks: stored.display.blocks, suggestions: stored.display.suggestions, proposalIds: m.proposalIds, createdAt: m.createdAt.toISOString() });
    }
  }
  return out;
}
