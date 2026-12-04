import { applyContext, withContext, dbErrorCode, dbErrorConstraint, type Tx } from '@af/db';
import { z } from 'zod';
import { AppError } from '../errors';
import type { Locale } from '../i18n/index';
import { permissionDefinition } from '../permissions/catalog';
import type { UserPermissions } from '../permissions/engine';
import type { ScopeTarget } from '../permissions/scope';
import { writeAudit, type AuditEventInput } from '../audit/writer';
import type { ActionContext, Actor, AnyAction, AuditRecord, Effects, PatientPrincipal, RequestMeta, Services, Tenant } from './types';

export interface ExecutionBase {
  readonly services: Services;
  readonly actor: Actor | null;
  readonly tenant: Tenant;
  readonly request: RequestMeta;
  readonly locale: Locale;
  readonly aiProposalId?: string | null;
  /** Binary body for actions declared with `rawBody` (Build 2: upload parts). */
  readonly rawBody?: Buffer | null;
  /** Build 2: the signed-in patient for `auth: 'patient'` actions. */
  readonly patient?: PatientPrincipal | null;
}

export interface ExecutionResult<T = unknown> {
  readonly output: T;
  readonly effects: Effects;
}

/** Converts Zod issues into the stable error `details` shape: { fields: { "a.b": "message key" } }. */
export function validationError(error: z.ZodError): AppError {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.map(String).join('.') || '_';
    fields[path] ??= issue.message;
  }
  return new AppError('validation_failed', { details: { fields } });
}

export function defaultTarget(action: AnyAction, tenant: Tenant): ScopeTarget {
  const def = action.permission ? permissionDefinition(action.permission) : undefined;
  if (def?.selfService) return { kind: 'self' };
  switch (action.tenant) {
    case 'clinic':
      return { kind: 'clinic', orgId: tenant.orgId as string, clinicId: tenant.clinicId as string };
    case 'organization':
      return { kind: 'organization', orgId: tenant.orgId as string };
    case 'optional':
      if (tenant.orgId && tenant.clinicId) return { kind: 'clinic', orgId: tenant.orgId, clinicId: tenant.clinicId };
      if (tenant.orgId) return { kind: 'organization', orgId: tenant.orgId };
      return { kind: 'platform' };
    case 'none':
      return { kind: 'platform' };
  }
}

function targetOrg(target: ScopeTarget): string | null {
  return target.kind === 'organization' || target.kind === 'clinic' || target.kind === 'own' ? target.orgId : null;
}

function targetClinic(target: ScopeTarget): string | null {
  if (target.kind === 'clinic') return target.clinicId;
  if (target.kind === 'own') return target.clinicId ?? null;
  return null;
}

const MAX_SERIALIZATION_RETRIES = 2;

/**
 * Runs one action: validate → authenticate → authorise (default deny) → step-up → spend
 * guard → handler in a transaction with the RLS context → audit in the same transaction →
 * after-commit hooks. Denied attempts and failed mutations are audited separately so the
 * record survives the rollback.
 */
export async function executeAction(action: AnyAction, rawInput: unknown, base: ExecutionBase): Promise<ExecutionResult> {
  const { services, actor, tenant, request } = base;
  const parsed = action.input.safeParse(rawInput ?? {});
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;

  // Build 2: patient (portal) actions authenticate the patient principal, a separate realm.
  if (action.auth === 'patient') return executePatientAction(action, input, base);

  // Authentication
  if (action.auth !== 'public') {
    if (!actor) throw new AppError('unauthenticated');
    if (action.auth === 'session' && actor.sessionState !== 'active') {
      throw new AppError(actor.sessionState === 'pending_mfa_setup' ? 'mfa_setup_required' : 'mfa_required');
    }
  }

  // Tenant presence (memberships were validated by the transport layer)
  if ((action.tenant === 'organization' || action.tenant === 'clinic') && !tenant.orgId) {
    throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  }
  if (action.tenant === 'clinic' && !tenant.clinicId) {
    throw new AppError('tenant_invalid', { details: { header: 'X-Clinic-Id' } });
  }

  // Authorisation (law 4: every capability is permission-gated, default deny)
  let perms: UserPermissions | null = null;
  let target: ScopeTarget = { kind: 'platform' };
  let dbScope: ActionContext['dbScope'] = action.dbScope ?? 'tenant';
  if (actor) perms = await services.permissions.forUser(actor.userId);
  if (action.permission) {
    if (!actor || !perms) throw new AppError('unauthenticated');
    target = action.scope ? action.scope(input, { tenant, actor }) : defaultTarget(action, tenant);
    const grant = perms.authorizingGrant(action.permission, target);
    if (!grant) {
      await auditDetached(services, {
        action: action.id,
        outcome: 'denied',
        actorType: actor.isFounder ? 'founder' : 'user',
        actorUserId: actor.userId,
        organizationId: targetOrg(target) ?? tenant.orgId,
        clinicId: targetClinic(target) ?? tenant.clinicId,
        reason: 'permission_denied',
        metadata: { permission: action.permission, target },
        ...requestFields(request, actor),
        aiProposalId: base.aiProposalId ?? null,
      });
      throw new AppError('permission_denied', { details: { permission: action.permission } });
    }
    if (action.dbScope !== 'system') dbScope = target.kind === 'platform' ? 'platform' : 'tenant';
    const sensitive = action.stepUp ?? permissionDefinition(action.permission)?.sensitive ?? false;
    if (sensitive) {
      const windowMs = services.config.session.stepUpMinutes * 60_000;
      if (!actor.stepUpAt || services.now().getTime() - actor.stepUpAt.getTime() > windowMs) {
        throw new AppError('step_up_required');
      }
    }
  }

  // Money guard (law 15)
  if (action.spend) {
    await services.spend.assertAllowed({ orgId: targetOrg(target) ?? tenant.orgId, meter: action.spend.meter });
  }

  const effects: Effects = {};
  const afterCommit: (() => Promise<void>)[] = [];
  const orgForContext = targetOrg(target) ?? tenant.orgId;

  for (let attempt = 0; ; attempt++) {
    afterCommit.length = 0;
    try {
      const output = await withContext(
        services.db,
        { scope: dbScope, userId: actor?.userId ?? null, orgId: dbScope === 'tenant' ? orgForContext : null },
        async (tx: Tx) => {
          let audited = false;
          const ctx: ActionContext = {
            services,
            actor,
            perms,
            tenant,
            request,
            locale: base.locale,
            tx,
            dbScope,
            aiProposalId: base.aiProposalId ?? null,
            effects,
            rawBody: base.rawBody ?? null,
            audit: async (record: AuditRecord) => {
              audited = true;
              await writeAudit(tx, toAuditEvent(action, record, actor, request, base.aiProposalId ?? null, orgForContext, targetClinic(target) ?? tenant.clinicId));
            },
            afterCommit: (fn) => afterCommit.push(fn),
          };
          const result = await action.handler(ctx, input);
          const out = action.output.parse(result);
          if (!audited && (action.audit === 'mutation' || action.audit === 'read')) {
            await ctx.audit({ action: action.id, metadata: action.audit === 'mutation' ? { input } : null });
          }
          return out;
        },
      );
      for (const fn of afterCommit) {
        try {
          await fn();
        } catch (error) {
          console.error(`[action ${action.id}] after-commit hook failed`, error);
        }
      }
      return { output, effects };
    } catch (error) {
      const code = dbErrorCode(error);
      if (code === 'serialization_failure' && attempt < MAX_SERIALIZATION_RETRIES) continue;
      const appError = toAppError(error);
      if (appError && actor && action.audit === 'mutation' && appError.code !== 'validation_failed') {
        const denied = appError.code === 'founder_protected' || appError.code === 'permission_denied' || appError.code === 'cannot_grant' || appError.code === 'cannot_grant_self';
        await auditDetached(services, {
          action: action.id,
          outcome: denied ? 'denied' : 'failure',
          actorType: actor.isFounder ? 'founder' : 'user',
          actorUserId: actor.userId,
          organizationId: orgForContext,
          clinicId: targetClinic(target) ?? tenant.clinicId,
          reason: appError.code,
          metadata: { input, details: appError.details },
          ...requestFields(request, actor),
          aiProposalId: base.aiProposalId ?? null,
        });
      }
      throw appError ?? error;
    }
  }
}

function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (error instanceof z.ZodError) return new AppError('internal_error', { cause: error });
  switch (dbErrorCode(error)) {
    case 'founder_protected':
      return new AppError('founder_protected', { cause: error });
    case 'unique_violation':
      return new AppError('already_exists', { details: { constraint: dbErrorConstraint(error) }, cause: error });
    case 'insufficient_privilege':
      return new AppError('permission_denied', { cause: error });
    // Build 2: a signed clinical record is never changed (database trigger)
    case 'record_signed':
      return new AppError('record_signed', { cause: error });
    default:
      return null;
  }
}

function requestFields(request: RequestMeta, actor: Actor | null) {
  return { ip: request.ip, userAgent: request.userAgent, requestId: request.requestId, sessionId: actor?.sessionId ?? null };
}

function toAuditEvent(
  action: AnyAction,
  record: AuditRecord,
  actor: Actor | null,
  request: RequestMeta,
  aiProposalId: string | null,
  orgId: string | null,
  clinicId: string | null,
): AuditEventInput {
  return {
    organizationId: orgId,
    clinicId,
    ...record,
    action: record.action || action.id,
    outcome: record.outcome ?? 'success',
    actorType: actor ? (actor.isFounder ? 'founder' : 'user') : 'system',
    actorUserId: actor?.userId ?? null,
    aiProposalId,
    ...requestFields(request, actor),
  };
}

/** Writes an audit event in its own transaction (survives the caller's rollback). */
export async function auditDetached(services: Services, event: AuditEventInput): Promise<void> {
  try {
    await withContext(services.db, { scope: 'system' }, (tx) => writeAudit(tx, event));
  } catch (error) {
    console.error('[audit] failed to write a detached audit event', error);
  }
}

/**
 * Build 2: runs an `auth: 'patient'` action. The patient principal replaces the staff actor; the
 * action's permission is a self-service portal key held by every signed-in patient over their own
 * data. The transaction starts with no tenant visible (RLS shows nothing); the handler enters the
 * tenant of a patient record it was given with `enterPatientTenant`, which checks ownership.
 */
async function executePatientAction(action: AnyAction, input: unknown, base: ExecutionBase): Promise<ExecutionResult> {
  const { services, request } = base;
  const patient = base.patient;
  if (!patient) throw new AppError('unauthenticated');
  const effects: Effects = {};
  const afterCommit: (() => Promise<void>)[] = [];
  let orgForAudit: string | null = null;
  const output = await withContext(services.db, { scope: 'tenant', userId: null, orgId: null }, async (tx: Tx) => {
    let audited = false;
    const ctx: ActionContext = {
      services,
      actor: null,
      perms: null,
      tenant: { orgId: null, clinicId: null },
      request,
      locale: base.locale,
      tx,
      dbScope: 'tenant',
      aiProposalId: null,
      effects,
      rawBody: base.rawBody ?? null,
      patient,
      audit: async (record: AuditRecord) => {
        audited = true;
        await writeAudit(tx, {
          organizationId: orgForAudit,
          clinicId: null,
          ...record,
          action: record.action || action.id,
          outcome: record.outcome ?? 'success',
          actorType: 'patient',
          actorUserId: null,
          aiProposalId: null,
          ip: request.ip,
          userAgent: request.userAgent,
          requestId: request.requestId,
          sessionId: null,
          metadata: { ...(record.metadata ?? {}), portalAccountId: patient.accountId, portalSessionId: patient.sessionId },
        });
      },
      afterCommit: (fn) => afterCommit.push(fn),
    };
    (ctx as { enteredOrg?: (o: string) => void }).enteredOrg = (o: string) => {
      orgForAudit = o;
    };
    const result = await action.handler(ctx, input as never);
    const out = action.output.parse(result);
    // A patient's reads of their own health data are audited like staff reads (law 16).
    if (!audited && (action.audit === 'mutation' || action.audit === 'read')) await ctx.audit({ action: action.id, metadata: action.audit === 'mutation' ? { input } : null });
    return out;
  });
  for (const fn of afterCommit) {
    try {
      await fn();
    } catch (error) {
      console.error(`[action ${action.id}] after-commit hook failed`, error);
    }
  }
  return { output, effects };
}

/**
 * Build 2: inside a patient action, switches the transaction to the tenant of one of the
 * principal's patient records (RLS then shows that organization only). Throws when the patient
 * record is not the principal's.
 */
export async function enterPatientTenant(ctx: ActionContext, patientId: string): Promise<{ orgId: string; patientId: string }> {
  const link = ctx.patient?.patients.find((p) => p.patientId === patientId);
  if (!link) throw new AppError('not_found', { details: { resource: 'patient' } });
  await applyContext(ctx.tx, { scope: 'tenant', userId: null, orgId: link.orgId });
  (ctx as { enteredOrg?: (o: string) => void }).enteredOrg?.(link.orgId);
  return link;
}
