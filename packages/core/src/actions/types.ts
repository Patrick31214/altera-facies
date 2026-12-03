import type { z } from 'zod';
import type { Db, Tx } from '@af/db';
import type { LocalizedText, Locale } from '../i18n/index';
import type { FieldEncryption } from '../crypto/fields';
import type { PermissionEngine, UserPermissions } from '../permissions/engine';
import type { ScopeTarget } from '../permissions/scope';
import type { AuditEventInput } from '../audit/writer';
import type { Mailer } from '../mail/mailer';
import type { CoreConfig } from '../config';
import type { SpendGuard } from '../spend/guard';
import type { ChallengeStore } from '../auth/challenges';
import type { PaymentProvider } from '../billing/provider';
// Build 2 (platform)
import type { ObjectStorage } from '../platform/storage';
import type { JobEnqueuer } from '../platform/jobs';
import type { RealtimePublisher } from '../platform/realtime';
import type { AiModelClient } from '../ai/model';
import type { Face3dServices } from '../face3d/ports';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** The signed-in person (or the pending-MFA session) behind a request. */
export interface Actor {
  readonly userId: string;
  readonly isFounder: boolean;
  readonly sessionId: string;
  readonly sessionKind: 'web' | 'mobile';
  readonly sessionState: 'active' | 'pending_mfa' | 'pending_mfa_setup';
  readonly stepUpAt: Date | null;
  readonly locale: Locale;
  readonly deviceId: string | null;
  readonly deviceUuid?: string | null;
}

/** Build 2: a patient signed in to the portal. Patients are a separate realm from staff users. */
export interface PatientPrincipal {
  readonly accountId: string;
  readonly sessionId: string;
  /** The patient records (one per organization) this portal account may act for. */
  readonly patients: readonly { readonly orgId: string; readonly patientId: string }[];
  readonly locale: Locale;
}

export interface RequestMeta {
  readonly requestId: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
  /** Browser device cookie or the mobile X-Device-Id header (a UUID). */
  readonly deviceUuid: string | null;
}

export interface Tenant {
  readonly orgId: string | null;
  readonly clinicId: string | null;
}

export interface Services {
  readonly db: Db;
  readonly permissions: PermissionEngine;
  readonly crypto: FieldEncryption;
  readonly mailer: Mailer;
  readonly config: CoreConfig;
  readonly spend: SpendGuard;
  readonly challenges: ChallengeStore;
  readonly payments: PaymentProvider;
  readonly now: () => Date;
  // Build 2 (platform): object storage, background jobs, realtime, the AI model.
  readonly storage: ObjectStorage;
  readonly jobs: JobEnqueuer;
  readonly realtime: RealtimePublisher;
  readonly ai: AiModelClient;
  /** Build 3B · face engine, storage, jobs and events of the 3D modules (absent in processes that do not use them). */
  readonly face3d?: Face3dServices;
}

/** Instructions for the transport layer (cookies, tokens) produced by auth actions. */
export interface Effects {
  session?:
    | {
        readonly kind: 'web' | 'mobile';
        readonly token: string;
        readonly sessionId: string;
        readonly expiresAt: Date;
        readonly refreshToken?: string;
        readonly refreshExpiresAt?: Date;
      }
    | 'clear';
  deviceUuid?: string;
  /** Build 2: the patient portal session cookie. */
  portalSession?: { readonly token: string; readonly sessionId: string; readonly expiresAt: Date } | 'clear';
}

export type AuditRecord = Omit<AuditEventInput, 'actorType' | 'actorUserId' | 'ip' | 'userAgent' | 'requestId' | 'sessionId' | 'outcome' | 'aiProposalId'> & {
  readonly outcome?: AuditEventInput['outcome'];
};

export interface ActionContext {
  readonly services: Services;
  readonly actor: Actor | null;
  readonly perms: UserPermissions | null;
  readonly tenant: Tenant;
  readonly request: RequestMeta;
  readonly locale: Locale;
  /** The transaction, with the row-level-security context already applied. */
  readonly tx: Tx;
  /** Which RLS scope the transaction runs in. */
  readonly dbScope: 'tenant' | 'platform' | 'system';
  readonly aiProposalId: string | null;
  readonly effects: Effects;
  /** Build 2: the signed-in patient (portal actions, `auth: 'patient'`). */
  readonly patient?: PatientPrincipal | null;
  /** The raw request body of actions declared with `rawBody` (binary upload parts). */
  readonly rawBody?: Buffer | null;
  /** Records an audit event in the same transaction as the change. */
  audit(record: AuditRecord): Promise<void>;
  /** Runs after the transaction commits (e-mails, cache refreshes). Failures are logged, not thrown. */
  afterCommit(fn: () => Promise<void>): void;
}

export type AiPolicy =
  /** The AI may call it directly (read-only, no side effects). */
  | 'read'
  /** The AI may only create a proposal; a permitted human confirms it. */
  | 'propose'
  /** Never exposed to the AI (authentication, security, money switches). */
  | 'never';

export interface ActionDefinition<I extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> {
  readonly id: string;
  readonly method: HttpMethod;
  /** OpenAPI-style path below /v1, e.g. "/founder/plans/{planId}". */
  readonly path: string;
  readonly summary: LocalizedText;
  readonly tags: readonly string[];
  /** public: anyone · pending: a pending-MFA session is enough · session: full MFA-verified session. */
  /** public: anyone · pending: a pending-MFA session is enough · session: full MFA-verified session · patient: a signed-in patient (portal; Build 2). */
  readonly auth: 'public' | 'pending' | 'session' | 'patient';
  /** Tenant headers: required organization (X-Org-Id), required clinic (X-Clinic-Id), optional or none. */
  readonly tenant: 'none' | 'organization' | 'clinic' | 'optional';
  readonly input: I;
  readonly output: O;
  /** Required permission; null only for public/pending authentication steps. */
  readonly permission: string | null;
  /** Where the permission must hold. Defaults from `tenant` (or 'self' for self-service keys). */
  readonly scope?: (input: z.output<I>, ctx: Pick<ActionContext, 'tenant' | 'actor'>) => ScopeTarget;
  /** Requires a recent re-authentication. Defaults to the permission's `sensitive` flag. */
  readonly stepUp?: boolean;
  /** 'mutation' writes success/denied/failure events; 'read' records reads of sensitive data. */
  readonly audit: 'mutation' | 'read' | 'none';
  /** Marks actions that spend money: checked against the kill switch and limits first. */
  readonly spend?: { readonly meter: string } | null;
  readonly ai: AiPolicy;
  /** RLS scope override: 'system' for authentication steps that run before any tenant exists. */
  readonly dbScope?: 'system';
  readonly successStatus?: 200 | 201 | 202 | 204;
  /** Per-route rate limit (requests per window, keyed by IP or user). */
  readonly rateLimit?: { readonly max: number; readonly windowSeconds: number; readonly by: 'ip' | 'user' };
  /** Binary request body (application/octet-stream) handed to the handler as `ctx.rawBody`. */
  readonly rawBody?: { readonly maxBytes: number; /** input field → request header */ readonly headers?: Readonly<Record<string, string>> };
  readonly handler: (ctx: ActionContext, input: z.output<I>) => Promise<z.input<O>>;
}

export type AnyAction = ActionDefinition<z.ZodObject, z.ZodType>;
