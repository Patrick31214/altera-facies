import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, type EmergencyStep } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import type { ScopeTarget } from '../../permissions/scope';
import { orgOf } from '../clinical/shared';

export const TAGS = ['emergency'];

/** The unit named in the path (`/clinics/{clinicId}/…`) inside the caller's organization. */
export const pathClinicScope = (input: { clinicId: string }, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget => {
  const orgId = ctx.tenant.orgId;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  return { kind: 'clinic', orgId, clinicId: input.clinicId };
};

/** The unit of the tenant headers (X-Clinic-Id). */
export const tenantClinicScope = (_input: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget => {
  const { orgId, clinicId } = ctx.tenant;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  if (!clinicId) throw new AppError('tenant_invalid', { details: { header: 'X-Clinic-Id' } });
  return { kind: 'clinic', orgId, clinicId };
};

export async function requireClinic(ctx: ActionContext, clinicId: string) {
  const [c] = await ctx.tx.select().from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.organizationId, orgOf(ctx)), isNull(clinics.deletedAt)));
  if (!c) throw new AppError('not_found', { details: { resource: 'clinic' } });
  return c;
}

export const zStepKind = z.enum(['action', 'assessment', 'protocol_review', 'stock_check', 'referral_call']);

/** A protocol step: the iPhone app's `EmergencyProtocol.Step` plus optional extras the app ignores. */
export const zStep = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
  kind: zStepKind,
  title: z.string().trim().min(2).max(160),
  detail: z.string().trim().max(300).nullable(),
  instructions: z.array(z.string().trim().min(1).max(1000)).max(20),
  records: z.object({ kind: z.literal('dose'), productKind: z.string().regex(/^[a-z][a-z_]*$/) }).nullable().optional(),
  critical: z.boolean().optional(),
  repeatEverySeconds: z.number().int().min(60).max(24 * 3600).nullable().optional(),
});

export const zStepsInput = z
  .array(zStep)
  .min(1)
  .max(30)
  .refine((steps) => new Set(steps.map((s) => s.id)).size === steps.length, 'duplicate_step_id');

export function normaliseSteps(steps: z.output<typeof zStep>[]): EmergencyStep[] {
  return steps.map((s) => ({
    id: s.id,
    kind: s.kind,
    title: s.title,
    detail: s.detail || null,
    instructions: s.instructions,
    records: s.records ?? null,
    critical: s.critical ?? false,
    repeatEverySeconds: s.repeatEverySeconds ?? null,
  }));
}

/** SHA-256 of the clinical content of a version (what the medical lead approves). */
export function versionHash(v: { title: string; summary: string | null; steps: EmergencyStep[]; referencesText: string | null }): string {
  return createHash('sha256').update(JSON.stringify({ title: v.title, summary: v.summary, steps: v.steps, references: v.referencesText })).digest('hex');
}

export const zStepOut = z.object({
  id: z.string(),
  kind: zStepKind,
  title: z.string(),
  detail: z.string().nullable(),
  instructions: z.array(z.string()),
  records: z.object({ kind: z.literal('dose'), productKind: z.string() }).nullable(),
  critical: z.boolean(),
  repeatEverySeconds: z.number().int().nullable(),
});

export function stepsOut(steps: EmergencyStep[]): z.infer<typeof zStepOut>[] {
  return steps.map((s) => ({
    id: s.id,
    kind: s.kind,
    title: s.title,
    detail: s.detail ?? null,
    instructions: s.instructions ?? [],
    records: s.records ?? null,
    critical: s.critical ?? false,
    repeatEverySeconds: s.repeatEverySeconds ?? null,
  }));
}
