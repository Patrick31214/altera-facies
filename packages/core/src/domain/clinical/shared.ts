import { and, eq, isNull, sql } from 'drizzle-orm';
import { patients } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import type { ScopeTarget } from '../../permissions/scope';

/**
 * Scope helpers for clinical actions. Clinical permissions may be held over the organization,
 * one unit, or only over the person's own records ("own"). The action checks the own target
 * (which every broader grant also covers); the handler then narrows lists and reads to the
 * person's own patients/sessions when only an own grant applies.
 */
export const ownScope = (_i: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>): ScopeTarget => {
  const orgId = ctx.tenant.orgId;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  return { kind: 'own', orgId, clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' };
};

export const unitScope = (_i: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget => {
  const { orgId, clinicId } = ctx.tenant;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  return clinicId ? { kind: 'clinic', orgId, clinicId } : { kind: 'organization', orgId };
};

export function orgOf(ctx: Pick<ActionContext, 'tenant'>): string {
  if (!ctx.tenant.orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  return ctx.tenant.orgId;
}

export function clinicOf(ctx: Pick<ActionContext, 'tenant'>): string {
  if (!ctx.tenant.clinicId) throw new AppError('tenant_invalid', { details: { header: 'X-Clinic-Id' } });
  return ctx.tenant.clinicId;
}

/** True when the person holds `key` beyond their own records (unit or organization). */
export function wide(ctx: ActionContext, key: string, clinicId: string | null = ctx.tenant.clinicId): boolean {
  const orgId = orgOf(ctx);
  const perms = ctx.perms;
  if (!perms) return false;
  return clinicId ? perms.can(key, { kind: 'clinic', orgId, clinicId }) : perms.can(key, { kind: 'organization', orgId });
}

/** Can the person act with `key` on a record that belongs to `clinicId` (and owner)? */
export function canOn(ctx: ActionContext, key: string, clinicId: string | null, ownerUserId: string | null): boolean {
  const orgId = orgOf(ctx);
  const perms = ctx.perms;
  if (!perms) return false;
  if (clinicId ? perms.can(key, { kind: 'clinic', orgId, clinicId }) : perms.can(key, { kind: 'organization', orgId })) return true;
  return !!ownerUserId && perms.can(key, { kind: 'own', orgId, clinicId, ownerUserId });
}

export function requireOn(ctx: ActionContext, key: string, clinicId: string | null, ownerUserId: string | null): void {
  if (!canOn(ctx, key, clinicId, ownerUserId)) throw new AppError('permission_denied', { details: { permission: key } });
}

/** SQL condition: the patient is one of the person's own (responsible for, or treated by them). */
export function ownPatientSql(userId: string) {
  return sql`(${patients.responsibleProfessionalId} = ${userId} or exists (select 1 from treatment_sessions s where s.patient_id = ${patients.id} and s.professional_id = ${userId} and s.deleted_at is null))`;
}

/** Loads a patient of this organization (not archived unless asked) or throws not_found. */
export async function loadPatient(ctx: ActionContext, patientId: string, opts: { includeArchived?: boolean; lock?: boolean } = {}) {
  const q = ctx.tx
    .select()
    .from(patients)
    .where(and(eq(patients.id, patientId), eq(patients.organizationId, orgOf(ctx)), opts.includeArchived ? undefined : isNull(patients.deletedAt)));
  const [p] = opts.lock ? await q.for('update') : await q;
  if (!p) throw new AppError('not_found', { details: { resource: 'patient' } });
  return p;
}

/** Whether the person may see this patient with `key` (wide, or own patient). */
export async function assertPatientAccess(ctx: ActionContext, key: string, patient: typeof patients.$inferSelect): Promise<void> {
  if (wide(ctx, key, null) || (patient.primaryClinicId && wide(ctx, key, patient.primaryClinicId)) || (ctx.tenant.clinicId && wide(ctx, key))) return;
  const userId = ctx.actor?.userId;
  if (!userId) throw new AppError('unauthenticated');
  const own = await ctx.tx.execute(sql`select 1 from patients where patients.id = ${patient.id} and ${ownPatientSql(userId)}`);
  if (own.rows.length === 0) throw new AppError('permission_denied', { details: { permission: key } });
}

export const age = (birth: string | null, now: Date): number | null => {
  if (!birth) return null;
  const [y, m, d] = birth.split('-').map(Number);
  if (!y || !m || !d) return null;
  let a = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d)) a--;
  return a;
};
