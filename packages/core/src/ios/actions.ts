import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  clinics,
  membershipClinics,
  memberships,
  mfaTotpFactors,
  organizations,
  storedObjects,
  type Tx,
  uploads,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext, Actor, AnyAction, Services } from '../actions/types';
import { auditDetached } from '../actions/executor';
import { writeAudit } from '../audit/writer';
import { actorFromToken } from '../auth/actor';
import { factorSummary, findUserIdByEmail, loadUserProfile } from '../auth/users';
import { AppError, isAppError } from '../errors';
import { L, registerMessages, t } from '../i18n/index';
import { PERMISSIONS } from '../permissions/catalog';
import type { UserPermissions } from '../permissions/engine';
import {
  enrollTotpConfirm,
  mfaPasskeyOptions,
  mfaPasskeyVerify,
  signIn,
  startTotpSetup,
  verifyMfa,
} from '../domain/auth';
import { confirmProposal, createProposal, rejectProposal } from '../domain/ai';
import { listPhotos } from '../domain/clinical/photos';
import { appListLots } from '../domain/clinical/stock';
import { processScan } from '../domain/face3d-clinical';
import { S, zId } from '../domain/shared';
import { storageOf } from '../face3d/views';
import { proposalEffects } from '../ai/effects';
import { validateAfscan } from './afscan';

/**
 * Build 5B · the iPhone/iPad app's API (contracts.md §8 "iOS contract").
 *
 * The app calls exactly the paths, methods and payloads of apps/ios/Packages/Networking/Sources/Networking/
 * Endpoints/*.swift. Where the shared API already serves a path with another shape (the web's), the native app's
 * shape is served by a *profile* action registered here under `/ios/...` and routed at the contract path for
 * requests that carry `X-Client: ios/<version>` (apps/api/src/ios.ts). Profile actions reuse the shared action's
 * handler in the same transaction, with the same permission, scope, step-up and spend guard: they change the
 * shape, never the rules. Paths no one else serves (the 2FA challenge steps, /me) are plain actions.
 */

const TAGS = ['ios'];

registerMessages({
  'errors.invalid_code': L(
    'Código inválido. Confira e tente de novo.',
    'Invalid code. Check it and try again.',
    'Código inválido. Revíselo e intente de nuevo.',
  ),
  'errors.challenge_expired': L(
    'A verificação expirou. Entre de novo com e-mail e senha.',
    'The verification expired. Sign in again with e-mail and password.',
    'La verificación expiró. Inicie sesión de nuevo con correo y contraseña.',
  ),
  'errors.scan_package_invalid': L(
    'O pacote do escaneamento está incompleto ou danificado. Faça o escaneamento de novo.',
    'The scan package is incomplete or damaged. Scan again.',
    'El paquete del escaneo está incompleto o dañado. Escanee de nuevo.',
  ),
  'errors.apns_not_configured': L(
    'As notificações do aplicativo ainda não estão configuradas neste servidor.',
    'App notifications are not configured on this server yet.',
    'Las notificaciones de la aplicación aún no están configuradas en este servidor.',
  ),
  'ios.proposal.effect.generic': L('Executa: {action}', 'Runs: {action}', 'Ejecuta: {action}'),
});

// ── Shared shapes (the Swift models of apps/ios/Packages/Core/Sources/Core/Models) ─────────────────────
const zUserProfile = z.object({
  id: zId(),
  displayName: z.string(),
  salutation: z.string().nullable(),
  email: z.string(),
  isFounder: z.boolean(),
});
const zClinicMembership = z.object({
  organizationId: zId(),
  organizationName: z.string(),
  clinicId: zId(),
  clinicName: z.string(),
  timeZone: z.string(),
  /** The exact permission keys this person holds at this unit (scoped to the unit, the organization, the platform or their own records). */
  permissions: z.array(z.string()),
});
const zTokenPair = z.object({
  accessToken: z.string(),
  accessTokenExpiresAt: z.string(),
  refreshToken: z.string(),
  refreshTokenExpiresAt: z.string(),
});
const zSignInResult = z.object({
  tokens: zTokenPair,
  user: zUserProfile,
  memberships: z.array(zClinicMembership),
  recoveryCodes: z.array(z.string()).nullable(),
  remainingRecoveryCodes: z.number().int().nullable(),
});
const zMethod = z.enum(['totp', 'passkey', 'recovery_code']);
const zChallenge = z.object({
  status: z.enum(['second_factor_required', 'enrollment_required']),
  challengeId: z.string(),
  methods: z.array(zMethod),
  enrollment: z
    .object({
      secret: z.string(),
      otpauthURI: z.string(),
      digits: z.number().int(),
      period: z.number().int(),
    })
    .nullable(),
  expiresAt: z.string(),
});
const zChallengeId = z.string().min(1).max(200);
const zCode = z.string().trim().min(6).max(32);

// ── Who the person is and what they may do at each unit (GET /me, and after every sign-in) ───────────
export async function membershipsFor(
  tx: Tx,
  services: Services,
  userId: string,
  perms: UserPermissions,
): Promise<z.infer<typeof zClinicMembership>[]> {
  const rows = await tx
    .select({ orgId: organizations.id, orgName: organizations.name, membershipId: memberships.id })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(
      and(
        eq(memberships.userId, userId),
        isNull(memberships.deletedAt),
        eq(memberships.status, 'active'),
        isNull(organizations.deletedAt),
      ),
    );
  if (rows.length === 0) return [];
  const own = await tx
    .select({
      membershipId: membershipClinics.membershipId,
      id: clinics.id,
      name: clinics.name,
      timeZone: clinics.timeZone,
    })
    .from(membershipClinics)
    .innerJoin(clinics, eq(clinics.id, membershipClinics.clinicId))
    .where(
      and(
        sql`${membershipClinics.membershipId} in ${rows.map((r) => r.membershipId)}`,
        isNull(membershipClinics.deletedAt),
        isNull(clinics.deletedAt),
      ),
    );
  // An organization-wide grant reaches every unit of that organization (the tenant resolver allows it).
  const orgWide = [
    ...new Set(
      perms.grants.filter((g) => g.scopeType === 'organization' && g.orgId).map((g) => g.orgId as string),
    ),
  ].filter((o) => rows.some((r) => r.orgId === o));
  const wide = orgWide.length
    ? await tx
        .select({
          orgId: clinics.organizationId,
          id: clinics.id,
          name: clinics.name,
          timeZone: clinics.timeZone,
        })
        .from(clinics)
        .where(and(sql`${clinics.organizationId} in ${orgWide}`, isNull(clinics.deletedAt)))
    : [];
  const keys = PERMISSIONS.filter((p) => !p.selfService).map((p) => p.key);
  const out: z.infer<typeof zClinicMembership>[] = [];
  for (const r of rows) {
    const units = new Map<string, { id: string; name: string; timeZone: string }>();
    for (const c of own.filter((o) => o.membershipId === r.membershipId)) units.set(c.id, c);
    for (const c of wide.filter((w) => w.orgId === r.orgId)) units.set(c.id, c);
    for (const c of units.values()) {
      const unit = { kind: 'clinic' as const, orgId: r.orgId, clinicId: c.id };
      const mine = { kind: 'own' as const, orgId: r.orgId, clinicId: c.id, ownerUserId: userId };
      out.push({
        organizationId: r.orgId,
        organizationName: r.orgName,
        clinicId: c.id,
        clinicName: c.name,
        timeZone: c.timeZone,
        permissions: keys.filter((k) => perms.can(k, unit) || perms.can(k, mine)).sort(),
      });
    }
  }
  void services;
  return out.sort(
    (a, b) =>
      a.organizationName.localeCompare(b.organizationName) || a.clinicName.localeCompare(b.clinicName),
  );
}

async function profileOf(tx: Tx, services: Services, userId: string) {
  const profile = await loadUserProfile(tx, services.crypto, userId);
  if (!profile) throw new AppError('unauthenticated');
  const perms = await services.permissions.forUser(userId);
  return {
    user: {
      id: profile.id,
      displayName: profile.displayName,
      salutation: null,
      email: profile.email,
      isFounder: perms.isFounder,
    },
    memberships: await membershipsFor(tx, services, userId, perms),
  };
}

export const me = defineAction({
  id: 'ios.me.get',
  method: 'GET',
  path: '/me',
  summary: S(
    'Você e suas unidades (aplicativo)',
    'You and your units (app)',
    'Usted y sus unidades (aplicación)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.profile.read',
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: z.object({ user: zUserProfile, memberships: z.array(zClinicMembership) }),
  handler: async (ctx) => profileOf(ctx.tx, ctx.services, (ctx.actor as Actor).userId),
});

// ── Sign-in as a challenge (the app's flow; the web keeps its cookie flow) ──────────────────────────────
const toMethod = (m: 'totp' | 'webauthn' | 'recovery_code') => (m === 'webauthn' ? 'passkey' : m);

export const iosSignIn = defineAction({
  id: 'ios.auth.sign_in',
  method: 'POST',
  path: '/ios/auth/sign-in',
  summary: S(
    'Entrar no aplicativo com e-mail e senha',
    'Sign in to the app with e-mail and password',
    'Iniciar sesión en la aplicación con correo y contraseña',
  ),
  tags: TAGS,
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({
    email: z.string().max(320),
    password: z.string().min(1).max(256),
    deviceName: z.string().trim().max(120).optional(),
  }),
  output: zChallenge,
  handler: async (ctx, input) => {
    if (!ctx.request.deviceUuid) throw new AppError('bad_request', { details: { header: 'X-Device-Id' } });
    const device = input.deviceName
      ? [...input.deviceName]
          .filter((ch) => ch.charCodeAt(0) >= 0x20)
          .join('')
          .slice(0, 120)
      : null;
    const withDevice: ActionContext = device
      ? {
          ...ctx,
          request: {
            ...ctx.request,
            userAgent: `${device} · ${ctx.request.userAgent ?? 'iOS'}`.slice(0, 500),
          },
        }
      : ctx;
    const out = await signIn.handler(withDevice, {
      email: input.email,
      password: input.password,
      client: 'mobile',
    });
    if (!out.accessToken || !out.accessTokenExpiresAt) throw new AppError('internal_error');
    if (out.state === 'mfa_setup_required') {
      const userId = await findUserIdByEmail(ctx.tx, ctx.services.crypto, input.email);
      if (!userId) throw new AppError('internal_error');
      const setup = await startTotpSetup(ctx, userId);
      return {
        status: 'enrollment_required' as const,
        challengeId: out.accessToken,
        methods: ['totp' as const],
        enrollment: { secret: setup.secret, otpauthURI: setup.otpauthUri, digits: 6, period: 30 },
        expiresAt: out.accessTokenExpiresAt,
      };
    }
    // Every staff account has a second factor (law 7): a session is never active after the password alone.
    if (out.state !== 'mfa_required') throw new AppError('internal_error');
    return {
      status: 'second_factor_required' as const,
      challengeId: out.accessToken,
      methods: out.methods.map(toMethod),
      enrollment: null,
      expiresAt: out.accessTokenExpiresAt,
    };
  },
});

/**
 * The challenge id is the pending session's own bearer secret (valid only for the second-factor steps, for a few
 * minutes, bound to the installation's X-Device-Id): resolving it gives the same pending actor the web flow has.
 */
async function pendingActor(
  ctx: ActionContext,
  challengeId: string,
  expected: 'pending_mfa' | 'pending_mfa_setup',
): Promise<ActionContext> {
  const actor = await actorFromToken(ctx.services, challengeId, 'mobile');
  if (!actor || actor.sessionState !== expected) throw new AppError('challenge_expired');
  if (!ctx.request.deviceUuid || actor.deviceUuid !== ctx.request.deviceUuid)
    throw new AppError('device_mismatch');
  return {
    ...ctx,
    actor,
    // The person behind the pending session is the actor of every audit event of these steps.
    audit: (record) =>
      writeAudit(ctx.tx, {
        ...record,
        outcome: record.outcome ?? 'success',
        actorType: actor.isFounder ? 'founder' : 'user',
        actorUserId: actor.userId,
        ip: ctx.request.ip,
        userAgent: ctx.request.userAgent,
        requestId: ctx.request.requestId,
        sessionId: actor.sessionId,
      }).then(() => undefined),
  };
}

/** Maps the shared second-factor errors to the app's stable codes. */
async function asChallengeStep<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isAppError(error) && error.code === 'mfa_invalid_code')
      throw new AppError('invalid_code', { cause: error });
    if (isAppError(error) && (error.code === 'session_expired' || error.code === 'token_invalid'))
      throw new AppError('challenge_expired', { cause: error });
    if (isAppError(error) && error.code === 'not_found' && error.details.resource === 'totp_factor')
      throw new AppError('challenge_expired', { cause: error });
    throw error;
  }
}

async function signedIn(
  ctx: ActionContext,
  userId: string,
  out: {
    accessToken?: string | undefined;
    accessTokenExpiresAt?: string | undefined;
    refreshToken?: string | undefined;
    refreshTokenExpiresAt?: string | undefined;
  },
  recoveryCodes: string[] | null,
  countCodes: boolean,
) {
  if (!out.accessToken || !out.accessTokenExpiresAt || !out.refreshToken || !out.refreshTokenExpiresAt)
    throw new AppError('internal_error');
  const profile = await profileOf(ctx.tx, ctx.services, userId);
  const remaining = countCodes ? (await factorSummary(ctx.tx, userId)).recoveryCodesRemaining : null;
  return {
    tokens: {
      accessToken: out.accessToken,
      accessTokenExpiresAt: out.accessTokenExpiresAt,
      refreshToken: out.refreshToken,
      refreshTokenExpiresAt: out.refreshTokenExpiresAt,
    },
    ...profile,
    recoveryCodes,
    remainingRecoveryCodes: remaining,
  };
}

const step = {
  tags: TAGS,
  auth: 'public' as const,
  tenant: 'none' as const,
  permission: null,
  audit: 'none' as const,
  ai: 'never' as const,
  dbScope: 'system' as const,
  successStatus: 200 as const,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' as const },
};

export const iosVerifyTotp = defineAction({
  ...step,
  id: 'ios.auth.totp_verify',
  method: 'POST',
  path: '/auth/2fa/totp/verify',
  summary: S(
    'Confirmar o código do autenticador (aplicativo)',
    'Confirm the authenticator code (app)',
    'Confirmar el código del autenticador (aplicación)',
  ),
  input: z.object({ challengeId: zChallengeId, code: zCode }),
  output: zSignInResult,
  handler: async (ctx, input) => {
    const c = await pendingActor(ctx, input.challengeId, 'pending_mfa');
    const out = await asChallengeStep(() => verifyMfa.handler(c, { method: 'totp', code: input.code }));
    return signedIn(c, (c.actor as Actor).userId, out, null, false);
  },
});

export const iosVerifyRecoveryCode = defineAction({
  ...step,
  id: 'ios.auth.recovery_code_verify',
  method: 'POST',
  path: '/auth/2fa/recovery-code/verify',
  summary: S(
    'Entrar com um código de recuperação (aplicativo)',
    'Sign in with a recovery code (app)',
    'Iniciar sesión con un código de recuperación (aplicación)',
  ),
  input: z.object({ challengeId: zChallengeId, code: zCode }),
  output: zSignInResult,
  handler: async (ctx, input) => {
    const c = await pendingActor(ctx, input.challengeId, 'pending_mfa');
    const out = await asChallengeStep(() =>
      verifyMfa.handler(c, { method: 'recovery_code', code: input.code }),
    );
    return signedIn(c, (c.actor as Actor).userId, out, null, true);
  },
});

export const iosConfirmTotpEnrollment = defineAction({
  ...step,
  id: 'ios.auth.totp_enroll',
  method: 'POST',
  path: '/auth/2fa/totp/enroll',
  summary: S(
    'Concluir a configuração obrigatória do autenticador (aplicativo)',
    'Finish the mandatory authenticator setup (app)',
    'Finalizar la configuración obligatoria del autenticador (aplicación)',
  ),
  input: z.object({ challengeId: zChallengeId, code: z.string().trim().min(6).max(8) }),
  output: zSignInResult,
  handler: async (ctx, input) => {
    const c = await pendingActor(ctx, input.challengeId, 'pending_mfa_setup');
    const userId = (c.actor as Actor).userId;
    const [factor] = await ctx.tx
      .select({ id: mfaTotpFactors.id })
      .from(mfaTotpFactors)
      .where(
        and(
          eq(mfaTotpFactors.userId, userId),
          isNull(mfaTotpFactors.confirmedAt),
          isNull(mfaTotpFactors.deletedAt),
        ),
      );
    if (!factor) throw new AppError('challenge_expired');
    const out = await asChallengeStep(() =>
      enrollTotpConfirm.handler(c, { factorId: factor.id, code: input.code }),
    );
    return signedIn(c, userId, out, out.recoveryCodes, false);
  },
});

const passkeyKey = (challengeId: string) =>
  `ios:passkey:${createHash('sha256').update(challengeId).digest('hex')}`;

export const iosPasskeyOptions = defineAction({
  ...step,
  id: 'ios.auth.passkey_options',
  method: 'POST',
  path: '/auth/2fa/passkey/options',
  summary: S(
    'Opções para confirmar com passkey (aplicativo)',
    'Options to confirm with a passkey (app)',
    'Opciones para confirmar con passkey (aplicación)',
  ),
  input: z.object({ challengeId: zChallengeId }),
  output: z.object({
    challenge: z.string(),
    relyingPartyId: z.string(),
    allowCredentialIds: z.array(z.string()),
    timeoutMs: z.number().int(),
  }),
  handler: async (ctx, input) => {
    const c = await pendingActor(ctx, input.challengeId, 'pending_mfa');
    const out = await mfaPasskeyOptions.handler(c, {});
    const options = out.options as {
      challenge: string;
      rpId?: string;
      allowCredentials?: { id: string }[];
      timeout?: number;
    };
    // The WebAuthn challenge is bound to this sign-in challenge for the verification step.
    await ctx.services.challenges.put(passkeyKey(input.challengeId), out.challengeId, 300);
    return {
      challenge: options.challenge,
      relyingPartyId: options.rpId ?? ctx.services.config.webauthn.rpId,
      allowCredentialIds: (options.allowCredentials ?? []).map((a) => a.id),
      timeoutMs: options.timeout ?? 60_000,
    };
  },
});

export const iosPasskeyVerify = defineAction({
  ...step,
  id: 'ios.auth.passkey_verify',
  method: 'POST',
  path: '/auth/2fa/passkey/verify',
  summary: S(
    'Confirmar o segundo fator com passkey (aplicativo)',
    'Confirm the second factor with a passkey (app)',
    'Confirmar el segundo factor con passkey (aplicación)',
  ),
  input: z.object({
    challengeId: zChallengeId,
    assertion: z.object({
      credentialId: z.string().max(1024),
      clientDataJSON: z.string().max(8192),
      authenticatorData: z.string().max(8192),
      signature: z.string().max(2048),
      userHandle: z.string().max(512).nullish(),
    }),
  }),
  output: zSignInResult,
  handler: async (ctx, input) => {
    const c = await pendingActor(ctx, input.challengeId, 'pending_mfa');
    const webauthnChallenge = await ctx.services.challenges.take(passkeyKey(input.challengeId));
    if (!webauthnChallenge) throw new AppError('challenge_expired');
    const a = input.assertion;
    const response = {
      id: a.credentialId,
      rawId: a.credentialId,
      type: 'public-key' as const,
      response: {
        clientDataJSON: a.clientDataJSON,
        authenticatorData: a.authenticatorData,
        signature: a.signature,
        ...(a.userHandle ? { userHandle: a.userHandle } : {}),
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
    const out = await asChallengeStep(() =>
      mfaPasskeyVerify.handler(c, { challengeId: webauthnChallenge, response }),
    );
    return signedIn(c, (c.actor as Actor).userId, out, null, false);
  },
});

// ── Profiles of shared actions (same rules, the app's shapes) ──────────────────────────────────────────
interface ProfileSpec<I extends z.ZodObject, O extends z.ZodType> {
  readonly id: string;
  readonly path: string;
  readonly input: I;
  readonly output: O;
  /** The request as the shared action reads it. */
  readonly toShared?: (input: z.output<I>) => Record<string, unknown>;
  readonly before?: (ctx: ActionContext, input: z.output<I>) => Promise<void>;
  readonly map: (ctx: ActionContext, shared: unknown, input: z.output<I>) => z.input<O> | Promise<z.input<O>>;
}

/** The contract path a profile is served at (for `X-Client: ios/…`), and its shared action. */
export interface IosProfileRoute {
  readonly method: AnyAction['method'];
  readonly contractPath: string;
  readonly profileId: string;
}
export const IOS_PROFILE_ROUTES: IosProfileRoute[] = [];

function profile<I extends z.ZodObject, O extends z.ZodType>(shared: AnyAction, spec: ProfileSpec<I, O>) {
  IOS_PROFILE_ROUTES.push({ method: shared.method, contractPath: shared.path, profileId: spec.id });
  return defineAction({
    id: spec.id,
    method: shared.method,
    path: spec.path,
    summary: S(
      `${shared.summary['pt-BR']} (aplicativo)`,
      `${shared.summary.en} (app)`,
      `${shared.summary.es} (aplicación)`,
    ),
    tags: TAGS,
    auth: shared.auth,
    tenant: shared.tenant,
    permission: shared.permission,
    ...(shared.scope
      ? {
          scope: (input: z.output<I>, c: Pick<ActionContext, 'tenant' | 'actor'>) =>
            shared.scope!(sharedInput(input), c),
        }
      : {}),
    ...(shared.stepUp !== undefined ? { stepUp: shared.stepUp } : {}),
    ...(shared.spend ? { spend: shared.spend } : {}),
    ...(shared.dbScope ? { dbScope: shared.dbScope } : {}),
    ...(shared.successStatus ? { successStatus: shared.successStatus } : {}),
    ...(shared.rateLimit ? { rateLimit: shared.rateLimit } : {}),
    // A signed-in write is always audited (law 16). Where the shared handler writes its own row (proposal
    // confirmation), that row stands and none is added; failures are audited too.
    audit:
      shared.auth === 'session' && shared.method !== 'GET' && shared.audit === 'none'
        ? 'mutation'
        : shared.audit,
    ai: 'never',
    input: spec.input,
    output: spec.output,
    handler: async (ctx, input) => {
      await spec.before?.(ctx, input);
      const parsed = shared.input.parse(sharedInput(input));
      const out = shared.output.parse(await shared.handler(ctx, parsed));
      return spec.map(ctx, out, input);
    },
  });
  function sharedInput(input: z.output<I>): Record<string, unknown> {
    return spec.toShared ? spec.toShared(input) : input;
  }
}

// AI proposals: the app shows what confirming will do (summary and effects) before a permitted human confirms.
const zAppProposal = z.object({
  id: zId(),
  actionId: z.string(),
  input: z.unknown(),
  rationale: z.string(),
  summary: z.string(),
  effects: z.array(z.string()),
  cost: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
  status: z.enum(['pending', 'confirmed', 'rejected', 'executed', 'failed', 'expired']),
  createdAt: z.string(),
  /** Why a confirmed action did not run (status `failed`). */
  errorCode: z.string().nullable(),
});
type SharedProposal = {
  id: string;
  actionId: string;
  actionSummary: string;
  input: unknown;
  rationale: string;
  status: 'pending' | 'rejected' | 'expired' | 'executed' | 'failed';
  result: unknown;
  createdAt: string;
  errorCode?: string | null;
};

/** What confirming does, in the person's language (each module's describer; the action's name when it has none). */
function effectsOf(
  actionId: string,
  actionSummary: string,
  input: unknown,
  locale: 'pt-BR' | 'en' | 'es',
): string[] {
  const described = proposalEffects(actionId, (input ?? {}) as Record<string, unknown>, locale);
  return described.length > 0
    ? described
    : [t(locale, 'ios.proposal.effect.generic' as never, { action: actionSummary })];
}

const appProposal = (ctx: ActionContext, p: SharedProposal) => ({
  id: p.id,
  actionId: p.actionId,
  input: p.input,
  rationale: p.rationale,
  summary: p.actionSummary,
  effects: effectsOf(p.actionId, p.actionSummary, p.input, ctx.locale),
  cost: null,
  status: p.status,
  createdAt: p.createdAt,
  errorCode: p.errorCode ?? null,
});

export const iosCreateProposal = profile(createProposal as unknown as AnyAction, {
  id: 'ios.ai.proposal_create',
  path: '/ios/ai/proposals',
  input: z.object({
    actionId: z.string().max(120),
    input: z.record(z.string(), z.unknown()),
    rationale: z.string().trim().min(3).max(4000),
  }),
  output: zAppProposal,
  map: (ctx, out) => appProposal(ctx, out as SharedProposal),
});

export const iosConfirmProposal = profile(confirmProposal as unknown as AnyAction, {
  id: 'ios.ai.proposal_confirm',
  path: '/ios/ai/proposals/{proposalId}/confirm',
  input: z.object({ proposalId: zId(), note: z.string().trim().max(1000).optional() }),
  output: z.object({ proposal: zAppProposal, result: z.unknown() }),
  map: (ctx, out) => {
    const p = out as SharedProposal & { errorCode: string | null };
    return { proposal: appProposal(ctx, p), result: p.result ?? null };
  },
});

export const iosRejectProposal = profile(rejectProposal as unknown as AnyAction, {
  id: 'ios.ai.proposal_reject',
  path: '/ios/ai/proposals/{proposalId}/reject',
  input: z.object({ proposalId: zId(), reason: z.string().trim().max(1000).nullish() }),
  output: zAppProposal,
  toShared: (input) => ({ proposalId: input.proposalId, ...(input.reason ? { note: input.reason } : {}) }),
  map: (ctx, out) => appProposal(ctx, out as SharedProposal),
});

// Standardised photos: the AR mirror's before/after uses the three standard angles the app knows.
const APP_ANGLES = new Set(['front', 'left_45', 'right_45']);
export const iosListPhotos = profile(listPhotos as unknown as AnyAction, {
  id: 'ios.patients.photos_list',
  path: '/ios/patients/{patientId}/photos',
  input: z.object({
    patientId: zId(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    cursor: z.string().max(500).optional(),
    kind: z.enum(['standardized', 'clinical', 'incident', 'document']).optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        id: zId(),
        sessionId: zId().nullable(),
        takenAt: z.string(),
        angle: z.enum(['front', 'left_45', 'right_45']),
        url: z.string(),
        urlExpiresAt: z.string(),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
  map: (_ctx, out) => {
    const o = out as {
      items: {
        id: string;
        sessionId: string | null;
        takenAt: string;
        angle: string;
        url: string;
        urlExpiresAt: string;
      }[];
      nextCursor: string | null;
    };
    return {
      items: o.items
        .filter((p) => APP_ANGLES.has(p.angle))
        .map((p) => ({
          id: p.id,
          sessionId: p.sessionId,
          takenAt: p.takenAt,
          angle: p.angle as 'front',
          url: p.url,
          urlExpiresAt: p.urlExpiresAt,
        })),
      nextCursor: o.nextCursor,
    };
  },
});

// Stock lots: kinds the app has no screen for are shown as "other".
const APP_KINDS = new Set(['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other']);
export const iosListLots = profile(appListLots as unknown as AnyAction, {
  id: 'ios.stock.lots_list',
  path: '/ios/clinics/{clinicId}/stock/lots',
  input: appListLots.input,
  output: z.object({
    items: z.array(
      z.object({
        id: zId(),
        code: z.string(),
        productId: zId(),
        productName: z.string(),
        productKind: z.enum(['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other']),
        remaining: z.object({ value: z.number(), unit: z.enum(['U', 'ml', 'vial']) }),
        packages: z.number().int(),
        location: z.string().nullable(),
        expiresAt: z.string(),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
  map: (_ctx, out) => {
    const o = out as { items: { productKind: string }[]; nextCursor: string | null };
    return {
      items: o.items.map((l) => ({
        ...l,
        productKind: APP_KINDS.has(l.productKind) ? l.productKind : 'other',
      })) as never,
      nextCursor: o.nextCursor,
    };
  },
});

// 3D processing of a TrueDepth scan: the package is validated (contracts.md §5) before anything is queued or charged.
export const iosProcessScan = profile(processScan as unknown as AnyAction, {
  id: 'ios.scans.process',
  path: '/ios/scans/{scanId}/process',
  input: z.object({ scanId: zId(), sessionId: zId().optional() }),
  output: z.object({
    jobId: zId(),
    scanId: zId(),
    state: z.enum(['queued', 'processing', 'done', 'failed']),
    estimatedCost: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
  }),
  before: async (ctx, input) => {
    const [o] = await ctx.tx
      .select({ id: storedObjects.id, kind: storedObjects.kind, status: storedObjects.status })
      .from(storedObjects)
      .where(
        and(
          eq(storedObjects.id, input.scanId),
          eq(storedObjects.organizationId, ctx.tenant.orgId as string),
          isNull(storedObjects.deletedAt),
        ),
      );
    if (!o || o.kind !== 'scan_package')
      throw new AppError('not_found', { details: { resource: 'scan_package' } });
    if (o.status === 'processing') throw new AppError('file_not_ready');
    if (o.status !== 'available') throw new AppError('file_rejected', { details: { status: o.status } });
    const summary = validateAfscan(await storageOf(ctx.services).read(o.id));
    if (!summary.ok) {
      const actor = ctx.actor as Actor;
      await auditDetached(ctx.services, {
        action: 'scans.validate',
        outcome: 'failure',
        actorType: actor.isFounder ? 'founder' : 'user',
        actorUserId: actor.userId,
        organizationId: ctx.tenant.orgId,
        clinicId: ctx.tenant.clinicId,
        targetType: 'stored_object',
        targetId: o.id,
        reason: 'scan_package_invalid',
        metadata: { problems: summary.problems.slice(0, 20) },
        ip: ctx.request.ip,
        userAgent: ctx.request.userAgent,
        requestId: ctx.request.requestId,
        sessionId: actor.sessionId,
      });
      throw new AppError('scan_package_invalid', { details: { problems: summary.problems } });
    }
  },
  map: (_ctx, out) => {
    const o = out as {
      jobId: string;
      scanId: string;
      state: 'queued';
      estimatedCost: { amountCents: number; currency: string } | null;
    };
    return { jobId: o.jobId, scanId: o.scanId, state: o.state, estimatedCost: o.estimatedCost ?? null };
  },
});

// The server's check of an uploaded file (malware scan, content sniffing, derivatives) runs in the worker after
// `uploads.complete`. Until it ends, actions on the file answer `file_not_ready`; the app's upload service asks
// here (and listens for `file.processed`) before it reports the upload as done. Only the person who uploaded the
// file can ask, like every other step of their upload.
export const iosUploadFile = defineAction({
  id: 'ios.uploads.file.get',
  method: 'GET',
  path: '/uploads/{uploadId}/file',
  summary: S(
    'Verificação do arquivo enviado (aplicativo)',
    'Check of the uploaded file (app)',
    'Verificación del archivo subido (aplicación)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'files.upload.start',
  scope: (_i, ctx) => {
    const { orgId, clinicId } = ctx.tenant;
    if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
    return clinicId ? { kind: 'clinic', orgId, clinicId } : { kind: 'organization', orgId };
  },
  audit: 'none',
  ai: 'never',
  input: z.object({ uploadId: zId() }),
  output: z.object({
    uploadId: zId(),
    objectId: zId(),
    kind: z.string(),
    status: z.enum(['processing', 'available', 'quarantined', 'rejected']),
    reason: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const actor = ctx.actor as Actor;
    const [row] = await ctx.tx
      .select({
        uploadId: uploads.id,
        userId: uploads.userId,
        organizationId: uploads.organizationId,
        objectId: storedObjects.id,
        kind: storedObjects.kind,
        status: storedObjects.status,
        reason: storedObjects.rejectionReason,
      })
      .from(uploads)
      .leftJoin(storedObjects, and(eq(storedObjects.id, uploads.objectId), isNull(storedObjects.deletedAt)))
      .where(and(eq(uploads.id, input.uploadId), isNull(uploads.deletedAt)));
    if (!row || row.userId !== actor.userId || row.organizationId !== ctx.tenant.orgId)
      throw new AppError('not_found', { details: { resource: 'upload' } });
    if (!row.objectId || !row.kind || !row.status)
      throw new AppError('invalid_state', { details: { state: 'not_completed' } });
    return {
      uploadId: row.uploadId,
      objectId: row.objectId,
      kind: row.kind,
      status: row.status,
      reason: row.status === 'available' || row.status === 'processing' ? null : (row.reason ?? null),
    };
  },
});

export const iosActions = [
  me,
  iosSignIn,
  iosVerifyTotp,
  iosVerifyRecoveryCode,
  iosConfirmTotpEnrollment,
  iosPasskeyOptions,
  iosPasskeyVerify,
  iosCreateProposal,
  iosConfirmProposal,
  iosRejectProposal,
  iosListPhotos,
  iosListLots,
  iosProcessScan,
  iosUploadFile,
];

/** Sign-in at the contract path (`POST /auth/sign-in`) is a profile of the shared sign-in. */
IOS_PROFILE_ROUTES.push({ method: 'POST', contractPath: '/auth/sign-in', profileId: iosSignIn.id });
