import { createHash } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { aiProposals, encodeCursor, newId, withContext } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext, AnyAction } from '../actions/types';
import { executeAction, auditDetached } from '../actions/executor';
import { buildAiTools } from '../actions/openapi';
import type { ActionRegistry } from '../actions/registry';
import { AppError, isAppError } from '../errors';
import { permissionDefinition } from '../permissions/catalog';
import { defaultTarget } from '../actions/executor';
import { S, iso, isoOrNull, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput } from './shared';

/**
 * Law 8: the AI never takes decisions. It reads (actions with ai: 'read'), explains, and
 * proposes (actions with ai: 'propose'). A proposal executes nothing. A permitted human
 * confirms it; the backend then runs the action through the normal executor *as that
 * human* (their permissions, step-up and spend guard apply), and both steps are audited.
 */
let registryRef: ActionRegistry | null = null;
export function bindAiRegistry(registry: ActionRegistry): void {
  registryRef = registry;
}
function registry(): ActionRegistry {
  if (!registryRef) throw new Error('AI proposals need the action registry (bindAiRegistry)');
  return registryRef;
}

const TAGS = ['ai'];

const zProposal = z.object({
  id: zId(),
  actionId: z.string(),
  actionSummary: z.string(),
  input: z.unknown(),
  rationale: z.string(),
  status: z.enum(['pending', 'rejected', 'expired', 'executed', 'failed']),
  organizationId: zId().nullable(),
  clinicId: zId().nullable(),
  requestedBy: zId(),
  model: z.string().nullable(),
  decidedBy: zId().nullable(),
  decidedAt: zIso().nullable(),
  decisionNote: z.string().nullable(),
  result: z.unknown(),
  errorCode: z.string().nullable(),
  expiresAt: zIso(),
  createdAt: zIso(),
});

function proposalOut(ctx: ActionContext, p: typeof aiProposals.$inferSelect) {
  const action = registry().get(p.actionId);
  const expired = p.status === 'pending' && p.expiresAt <= ctx.services.now();
  return {
    id: p.id,
    actionId: p.actionId,
    actionSummary: action ? action.summary[ctx.locale] : p.actionId,
    input: p.input,
    rationale: p.rationale,
    status: expired ? ('expired' as const) : p.status,
    organizationId: p.organizationId,
    clinicId: p.clinicId,
    requestedBy: p.requestedBy,
    model: p.model,
    decidedBy: p.decidedBy,
    decidedAt: isoOrNull(p.decidedAt),
    decisionNote: p.decisionNote,
    result: p.result ?? null,
    errorCode: p.errorCode,
    expiresAt: iso(p.expiresAt),
    createdAt: iso(p.createdAt),
  };
}

const aiScope = (_input: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) =>
  ctx.tenant.orgId
    ? ({ kind: 'own', orgId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' } as const)
    : ({ kind: 'platform' } as const);

export const createProposal = defineAction({
  id: 'ai.proposal.create',
  method: 'POST',
  path: '/ai/proposals',
  summary: S('A IA propõe uma ação (nada é executado)', 'The AI proposes an action (nothing runs)', 'La IA propone una acción (nada se ejecuta)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'ai.proposal.create',
  scope: aiScope,
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    actionId: z.string().max(120),
    input: z.record(z.string(), z.unknown()),
    rationale: z.string().trim().min(3).max(4000),
    model: z.string().max(100).optional(),
    conversationRef: z.string().max(200).optional(),
  }),
  output: zProposal,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const action = registry().get(input.actionId);
    if (!action || action.ai !== 'propose') throw new AppError('ai_not_allowed', { details: { actionId: input.actionId } });
    // Validate now so a human never sees an impossible proposal.
    const parsed = action.input.safeParse(input.input);
    if (!parsed.success) throw new AppError('validation_failed', { details: { fields: Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.') || '_', i.message])) } });
    const id = newId();
    const [row] = await ctx.tx
      .insert(aiProposals)
      .values({
        id,
        organizationId: ctx.tenant.orgId,
        clinicId: ctx.tenant.clinicId,
        actionId: action.id,
        input: input.input,
        inputHash: createHash('sha256').update(JSON.stringify(input.input)).digest(),
        rationale: input.rationale,
        requestedBy: actor.userId,
        model: input.model ?? null,
        conversationRef: input.conversationRef ?? null,
        expiresAt: new Date(ctx.services.now().getTime() + ctx.services.config.aiProposalTtlHours * 3_600_000),
      })
      .returning();
    await ctx.audit({ action: 'ai.proposal.create', actorType: 'ai', targetType: 'ai_proposal', targetId: id, after: { actionId: action.id, input: input.input, rationale: input.rationale } } as never);
    return proposalOut(ctx, row!);
  },
});

export const listProposals = defineAction({
  id: 'ai.proposal.list',
  method: 'GET',
  path: '/ai/proposals',
  summary: S('Propostas da IA', 'AI proposals', 'Propuestas de la IA'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'ai.proposal.read',
  scope: aiScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, status: z.enum(['pending', 'rejected', 'expired', 'executed', 'failed']).optional() }),
  output: pageOutput(zProposal),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const perms = ctx.perms!;
    // Organization-wide readers see every proposal of the organization; others only their own.
    const wide = ctx.tenant.orgId ? perms.can('ai.proposal.read', { kind: 'organization', orgId: ctx.tenant.orgId }) : perms.can('ai.proposal.read', { kind: 'platform' });
    const rows = await ctx.tx
      .select()
      .from(aiProposals)
      .where(
        and(
          ctx.tenant.orgId ? eq(aiProposals.organizationId, ctx.tenant.orgId) : sql`${aiProposals.organizationId} is null`,
          wide ? undefined : eq(aiProposals.requestedBy, actor.userId),
          input.status === 'expired'
            ? sql`(${aiProposals.status} = 'expired' or (${aiProposals.status} = 'pending' and ${aiProposals.expiresAt} <= now()))`
            : input.status === 'pending'
              ? and(eq(aiProposals.status, 'pending'), sql`${aiProposals.expiresAt} > now()`)
              : input.status
                ? eq(aiProposals.status, input.status)
                : undefined,
          cursor ? sql`(${aiProposals.createdAt}, ${aiProposals.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(aiProposals.createdAt), desc(aiProposals.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((p) => proposalOut(ctx, p)), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

async function loadPending(ctx: ActionContext, id: string) {
  const [p] = await ctx.tx.select().from(aiProposals).where(eq(aiProposals.id, id)).for('update');
  if (!p) throw new AppError('not_found', { details: { resource: 'ai_proposal' } });
  if (p.organizationId !== ctx.tenant.orgId) throw new AppError('tenant_invalid');
  if (p.status !== 'pending' || p.expiresAt <= ctx.services.now()) throw new AppError('proposal_not_pending');
  return p;
}

/** The confirming human must hold the proposed action's own permission (checked again on execution). */
function assertMayDecide(ctx: ActionContext, action: AnyAction): void {
  if (!action.permission) throw new AppError('ai_not_allowed');
  const target = defaultTarget(action, ctx.tenant);
  if (!ctx.perms!.can(action.permission, action.scope ? action.scope({}, ctx) : target)) {
    throw new AppError('permission_denied', { details: { permission: action.permission } });
  }
}

export const confirmProposal = defineAction({
  id: 'ai.proposal.confirm',
  method: 'POST',
  path: '/ai/proposals/{proposalId}/confirm',
  summary: S('Confirmar e executar uma proposta da IA', 'Confirm and run an AI proposal', 'Confirmar y ejecutar una propuesta de la IA'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'ai.proposal.read',
  scope: aiScope,
  audit: 'none',
  ai: 'never',
  successStatus: 200,
  input: z.object({ proposalId: zId(), note: z.string().trim().max(1000).optional() }),
  output: zProposal,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPending(ctx, input.proposalId);
    const action = registry().get(p.actionId);
    if (!action || action.ai !== 'propose') throw new AppError('ai_not_allowed');
    assertMayDecide(ctx, action);
    const now = ctx.services.now();
    // Claim the proposal first (so it can never run twice), then execute as the human.
    await ctx.tx.update(aiProposals).set({ decidedBy: actor.userId, decidedAt: now, decisionNote: input.note ?? null }).where(eq(aiProposals.id, p.id));
    await ctx.audit({ action: 'ai.proposal.confirm', targetType: 'ai_proposal', targetId: p.id, metadata: { actionId: p.actionId } });
    let status: 'executed' | 'failed' = 'executed';
    let result: unknown = null;
    let errorCode: string | null = null;
    try {
      const out = await executeAction(action, p.input, {
        services: ctx.services,
        actor,
        tenant: ctx.tenant,
        request: ctx.request,
        locale: ctx.locale,
        aiProposalId: p.id,
      });
      result = out.output;
    } catch (error) {
      if (!isAppError(error)) throw error;
      if (error.code === 'step_up_required') throw error; // the human re-authenticates and confirms again
      status = 'failed';
      errorCode = error.code;
    }
    const [row] = await ctx.tx
      .update(aiProposals)
      .set({ status, executedAt: status === 'executed' ? ctx.services.now() : null, result: result, errorCode })
      .where(eq(aiProposals.id, p.id))
      .returning();
    return proposalOut(ctx, row!);
  },
});

export const rejectProposal = defineAction({
  id: 'ai.proposal.reject',
  method: 'POST',
  path: '/ai/proposals/{proposalId}/reject',
  summary: S('Recusar uma proposta da IA', 'Reject an AI proposal', 'Rechazar una propuesta de la IA'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'ai.proposal.read',
  scope: aiScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ proposalId: zId(), note: z.string().trim().max(1000).optional() }),
  output: zProposal,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPending(ctx, input.proposalId);
    const action = registry().get(p.actionId);
    if (action && p.requestedBy !== actor.userId) assertMayDecide(ctx, action);
    const [row] = await ctx.tx
      .update(aiProposals)
      .set({ status: 'rejected', decidedBy: actor.userId, decidedAt: ctx.services.now(), decisionNote: input.note ?? null })
      .where(eq(aiProposals.id, p.id))
      .returning();
    await ctx.audit({ action: 'ai.proposal.reject', targetType: 'ai_proposal', targetId: p.id, reason: input.note ?? null });
    return proposalOut(ctx, row!);
  },
});

export const listAiTools = defineAction({
  id: 'ai.tool.list',
  method: 'GET',
  path: '/ai/tools',
  summary: S('Ferramentas que a IA pode usar para quem está conectado', 'Tools the AI may use for the signed-in person', 'Herramientas que la IA puede usar para quien está conectado'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'ai.proposal.create',
  scope: aiScope,
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: z.object({
    tools: z.array(z.object({ name: z.string(), actionId: z.string(), policy: z.enum(['read', 'propose']), description: z.string(), input_schema: z.record(z.string(), z.unknown()) })),
  }),
  handler: (ctx) => {
    const perms = ctx.perms!;
    const tools = buildAiTools(registry(), (a) => {
      if (!a.permission) return false;
      const def = permissionDefinition(a.permission);
      if (def?.selfService) return true;
      return perms.holdsAnywhere(a.permission);
    });
    return Promise.resolve({ tools: tools.map((t) => ({ ...t, input_schema: t.input_schema })) });
  },
});

/** Marks pending proposals past their expiry as expired (run by the worker). */
export async function expireProposals(ctx: Pick<ActionContext, 'services'>): Promise<number> {
  const r = await withContext(ctx.services.db, { scope: 'system' }, (tx) =>
    tx.update(aiProposals).set({ status: 'expired' }).where(and(eq(aiProposals.status, 'pending'), sql`${aiProposals.expiresAt} <= now()`)).returning({ id: aiProposals.id }),
  );
  for (const p of r) {
    await auditDetached(ctx.services, { action: 'ai.proposal.expire', outcome: 'success', actorType: 'system', targetType: 'ai_proposal', targetId: p.id });
  }
  return r.length;
}

export const aiActions = [createProposal, listProposals, confirmProposal, rejectProposal, listAiTools];
