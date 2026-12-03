import type Anthropic from '@anthropic-ai/sdk';
import { withContext } from '@af/db';
import type { Services } from '../../actions/types';
import { AI_METERS } from '../../ai/engine';
import { AppError } from '../../errors';

/**
 * One model call that runs on a rule a human configured (Secretary AI drafts, Care AI triage) —
 * there is no person behind the request, so the engine's conversation and tool loop do not apply.
 * Law 15 still does: the Founder's kill switch and limits are checked before the call and the
 * tokens are recorded in the spend ledger after it (idempotent by `key`). The model answers only
 * through the given tool; its input is validated by the caller. Health data reaching the prompt
 * is minimised by the caller (no identifiers, pseudonymised names).
 */
export interface StructuredCall {
  readonly orgId: string;
  readonly clinicId: string | null;
  readonly actorUserId: string | null;
  /** Idempotency key of this call in the spend ledger. */
  readonly key: string;
  readonly system: string;
  readonly user: string;
  readonly tool: Anthropic.Tool;
  readonly maxTokens?: number;
}

export interface StructuredResult {
  readonly input: unknown;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costCents: number;
}

export async function callStructured(services: Services, call: StructuredCall): Promise<StructuredResult> {
  if (!services.ai.configured)
    throw new AppError('ai_unavailable', { details: { reason: 'not_configured' } });
  await services.spend.assertAllowed({ orgId: call.orgId, meter: AI_METERS.input });
  await services.spend.assertAllowed({ orgId: call.orgId, meter: AI_METERS.output });
  const response = await services.ai.create({
    system: [{ type: 'text', text: call.system, cache_control: { type: 'ephemeral' } }],
    tools: [{ ...call.tool, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: [{ type: 'text', text: call.user }] }],
    maxTokens: call.maxTokens ?? 2_000,
    effort: 'low',
  });
  let cost = 0;
  await withContext(services.db, { scope: 'system' }, async (tx) => {
    const entries: [string, number][] = [
      [AI_METERS.input, response.usage.inputTokens],
      [AI_METERS.output, response.usage.outputTokens],
      [AI_METERS.cacheRead, response.usage.cacheReadTokens],
      [AI_METERS.cacheWrite, response.usage.cacheWriteTokens],
    ];
    for (const [meter, quantity] of entries) {
      if (quantity <= 0) continue;
      const e = await services.spend.record(tx, {
        orgId: call.orgId,
        clinicId: call.clinicId,
        meter,
        quantity,
        idempotencyKey: `ai:${call.key}:${meter}`,
        sourceType: 'job',
        sourceId: null,
        actorUserId: call.actorUserId,
      });
      cost += e.amountCents;
    }
  });
  if (response.stopReason === 'refusal') throw new AppError('ai_refused');
  const use = response.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === call.tool.name,
  );
  return {
    input: use?.input ?? null,
    model: response.model,
    inputTokens: response.usage.inputTokens,
    outputTokens: response.usage.outputTokens,
    costCents: cost,
  };
}
