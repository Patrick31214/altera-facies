import { createHash } from 'node:crypto';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import {
  AppError,
  actorFromToken,
  processPaymentEvent,
  receiveWebhook,
  buildOpenApi,
  csrfTokenFor,
  executeAction,
  isAppError,
  negotiateLocale,
  resolveTenant,
  t,
  verifyCsrfToken,
  type Actor,
  type ActionRegistry,
  type AnyAction,
  type Effects,
  type Locale,
  type Services,
  type Tenant,
  // Build 2
  portalCsrfFor,
  resolvePatientSession,
  verifyPortalCsrf,
  type PatientPrincipal,
} from '@af/core';
import { isUuid, newId, withContext } from '@af/db';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { Metrics } from './metrics';
// Build 2
import type { ValkeyRealtimeSubscriber } from '@af/platform';
import { registerPlatformRoutes } from './platform';
import { registerBuild2Routes } from './build2/index';
// Build 5B · the iPhone/iPad app
import { registerIosClientConstraint, registerIosProfileRoutes } from './ios';

export interface AppOptions {
  readonly services: Services;
  readonly registry: ActionRegistry;
  readonly redis: Redis;
  readonly logger: Logger | false;
  readonly cookieSecure: boolean;
  readonly trustProxy: boolean;
  /** Origins allowed to make browser requests (the web app). */
  readonly allowedOrigins: readonly string[];
  readonly corsOrigins: readonly string[];
  readonly rateLimitPerMinute: number;
  readonly routeRateLimitMultiplier?: number;
  readonly version: string;
  readonly metricsToken?: string | undefined;
  /** Build 2: realtime fan-out (the WebSocket is not registered without it). */
  readonly realtimeSubscriber?: ValkeyRealtimeSubscriber;
  /** Build 4: hands a stored payment notification to the worker (processed inline when absent). */
  readonly onPaymentEvent?: (eventId: string) => Promise<void>;
  /** Build 4: the public site's origins, accepted only on the cookie-less public routes (/v1/public/…). */
  readonly publicSiteOrigins?: readonly string[];
}

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor | null;
    /** Build 2: a patient signed in to the portal. */
    patient: PatientPrincipal | null;
    authMethod: 'cookie' | 'bearer' | null;
    deviceUuid: string | null;
    locale: Locale;
  }
}

export const cookieNames = (secure: boolean) => ({
  session: secure ? '__Host-af_session' : 'af_session',
  csrf: secure ? '__Host-af_csrf' : 'af_csrf',
  device: secure ? '__Host-af_device' : 'af_device',
  // Build 2: the patient portal (served on its own origin)
  portal: secure ? '__Host-af_portal' : 'af_portal',
  portalCsrf: secure ? '__Host-af_portal_csrf' : 'af_portal_csrf',
});

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const REQUEST_ID_RE = /^[\w.:-]{8,128}$/;

/** Error body of contracts.md §3. */
export function errorBody(error: AppError, locale: Locale, requestId: string) {
  return { error: { code: error.code, message: t(locale, error.messageKey, error.params), details: error.details, requestId } };
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const { services, registry } = opts;
  const names = cookieNames(opts.cookieSecure);
  const metrics = new Metrics();
  const app = Fastify({
    logger: opts.logger === false ? false : undefined,
    loggerInstance: opts.logger === false ? undefined : opts.logger,
    trustProxy: opts.trustProxy,
    bodyLimit: 1024 * 1024,
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && REQUEST_ID_RE.test(incoming) ? incoming : newId();
    },
    disableRequestLogging: false,
    routerOptions: { ignoreTrailingSlash: true },
  });

  app.decorateRequest('actor', null);
  app.decorateRequest('patient', null);
  app.decorateRequest('authMethod', null);
  app.decorateRequest('deviceUuid', null);
  app.decorateRequest('locale', 'pt-BR');

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    hsts: opts.cookieSecure ? { maxAge: 63_072_000, includeSubDomains: true, preload: true } : false,
  });
  await app.register(cookie);
  if (opts.corsOrigins.length) {
    await app.register(cors, {
      origin: [...opts.corsOrigins],
      credentials: true,
      allowedHeaders: ['content-type', 'x-csrf-token', 'x-org-id', 'x-clinic-id', 'idempotency-key', 'authorization', 'x-device-id', 'x-request-id'],
      exposedHeaders: ['x-request-id'],
    });
  }
  await app.register(rateLimit, {
    global: true,
    hook: 'preHandler',
    max: opts.rateLimitPerMinute,
    timeWindow: 60_000,
    redis: opts.redis,
    nameSpace: 'af:rl:',
    skipOnError: false,
    keyGenerator: (req) => req.ip,
    errorResponseBuilder: (_req, ctx) => new AppError('rate_limited', { details: { retryAfterSeconds: Math.ceil(ctx.ttl / 1000) } }),
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-request-id', req.id);
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    return payload;
  });
  app.addHook('onResponse', async (req, reply) => {
    metrics.observe(req.routeOptions.url ?? 'unknown', req.method, reply.statusCode, reply.elapsedTime / 1000);
  });

  // ── Authentication: cookie (web, CSRF-protected) or bearer (mobile, device-bound) ──
  app.addHook('onRequest', async (req) => {
    req.locale = negotiateLocale(req.headers['accept-language']);
    const authz = req.headers.authorization;
    const headerDevice = req.headers['x-device-id'];
    if (typeof authz === 'string' && authz.startsWith('Bearer ')) {
      req.deviceUuid = typeof headerDevice === 'string' && isUuid(headerDevice) ? headerDevice.toLowerCase() : null;
      const actor = await actorFromToken(services, authz.slice(7).trim(), 'mobile');
      if (actor) {
        if (!req.deviceUuid || actor.deviceUuid !== req.deviceUuid) throw new AppError('device_mismatch');
        req.actor = actor;
        req.authMethod = 'bearer';
        req.locale = actor.locale;
      }
      return;
    }
    if (typeof headerDevice === 'string' && isUuid(headerDevice)) req.deviceUuid = headerDevice.toLowerCase();
    const deviceCookie = req.cookies[names.device];
    if (deviceCookie && isUuid(deviceCookie)) req.deviceUuid = deviceCookie;
    const token = req.cookies[names.session];
    if (token) {
      const actor = await actorFromToken(services, token, 'web');
      if (actor) {
        req.actor = actor;
        req.authMethod = 'cookie';
        req.locale = actor.locale;
      }
    }
    // Build 2: the patient portal's session (only when no staff session is present).
    const portalToken = req.actor ? undefined : req.cookies[names.portal];
    if (portalToken) req.patient = await resolvePatientSession(services, portalToken);
    // RFC 8058 one-click unsubscribe: mail providers POST it server to server, with no session and
    // any (or no) Origin. The route reads no session and acts only through its unguessable token,
    // so there is nothing for a cross-site request to ride on (build2/marketing.ts).
    const oneClick = req.method === 'POST' && req.url.startsWith('/v1/public/marketing/one-click/');
    if (!SAFE_METHODS.has(req.method) && !oneClick) {
      if (req.patient) {
        const header = req.headers['x-csrf-token'];
        if (!verifyPortalCsrf(services.config.secretKey, req.patient.sessionId, typeof header === 'string' ? header : null)) throw new AppError('csrf_invalid');
      }
      // Browser requests must come from the web app (login CSRF and cross-site posts).
      const origin = req.headers.origin;
      // Build 4: the public site (another origin) may post the waitlist, referral and analytics
      // forms; those routes are anonymous, so no session can ride along.
      const sitePublic = typeof origin === 'string' && !req.actor && (opts.publicSiteOrigins ?? []).includes(origin) && req.url.startsWith('/v1/public/');
      if (typeof origin === 'string' && !sitePublic && !opts.allowedOrigins.includes(origin)) throw new AppError('csrf_invalid', { details: { reason: 'origin' } });
      if (req.authMethod === 'cookie' && req.actor) {
        const header = req.headers['x-csrf-token'];
        if (!verifyCsrfToken(services.config.secretKey, req.actor.sessionId, typeof header === 'string' ? header : null)) {
          throw new AppError('csrf_invalid');
        }
      }
    }
  });

  app.setErrorHandler((error, req, reply) => {
    let appError: AppError;
    if (isAppError(error)) appError = error;
    else if ((error as { statusCode?: number }).statusCode && (error as { statusCode: number }).statusCode < 500) {
      appError = new AppError('bad_request', { details: { reason: (error as { code?: string }).code ?? 'bad_request' } });
      return reply.status((error as { statusCode: number }).statusCode).send(errorBody(appError, req.locale, req.id));
    } else {
      req.log.error({ err: error }, 'unhandled error');
      appError = new AppError('internal_error');
    }
    if (appError.status >= 500) req.log.error({ err: error, code: appError.code }, 'request failed');
    if (appError.code === 'rate_limited') reply.header('retry-after', String(Number(appError.details.retryAfterSeconds ?? 60)));
    return reply.status(appError.status).send(errorBody(appError, req.locale, req.id));
  });

  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send(errorBody(new AppError('not_found', { details: { route: `${req.method} ${req.url.split('?')[0]}` } }), req.locale, req.id));
  });

  // ── Operational endpoints ─────────────────────────────────────────────────────────
  app.get('/health', { config: { rateLimit: false } }, () => ({ status: 'ok', version: opts.version }));
  app.get('/ready', { config: { rateLimit: false } }, async (_req, reply) => {
    const checks: Record<string, 'ok' | 'fail'> = {};
    try {
      await withContext(services.db, { scope: 'system' }, (tx) => tx.execute(sql`select 1`));
      checks.database = 'ok';
    } catch {
      checks.database = 'fail';
    }
    try {
      checks.valkey = (await opts.redis.ping()) === 'PONG' ? 'ok' : 'fail';
    } catch {
      checks.valkey = 'fail';
    }
    const ok = Object.values(checks).every((c) => c === 'ok');
    return reply.status(ok ? 200 : 503).send({ status: ok ? 'ready' : 'not_ready', checks });
  });
  app.get('/metrics', { config: { rateLimit: false } }, async (req, reply) => {
    if (!opts.metricsToken || req.headers.authorization !== `Bearer ${opts.metricsToken}`) {
      throw new AppError('not_found');
    }
    return reply.type(metrics.contentType).send(await metrics.render());
  });
  const openapi = buildOpenApi(registry, { version: opts.version, serverUrl: '/v1' });
  app.get('/v1/openapi.json', { config: { rateLimit: false } }, () => openapi);

  // ── Build 2: binary bodies (upload parts), signed file content, realtime ─────────────
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 6 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  await registerBuild2Routes(app as unknown as FastifyInstance, { services });
  if (opts.realtimeSubscriber) {
    await registerPlatformRoutes(app as unknown as FastifyInstance, { services, subscriber: opts.realtimeSubscriber, allowedOrigins: opts.allowedOrigins, sessionCookieName: names.session });
  }
  // ── Build 4: payment-provider webhooks (raw body: signatures are computed over the exact bytes) ──
  await app.register((scope, _opts, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, body));
    scope.post('/v1/webhooks/payments/:provider', { config: { rateLimit: { max: 1200, timeWindow: 60_000 } } }, async (req, reply) => {
      const { provider } = req.params as { provider: string };
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(',') : v;
      const { eventId, duplicate } = await receiveWebhook(services, provider, raw, headers);
      if (!duplicate) {
        if (opts.onPaymentEvent) await opts.onPaymentEvent(eventId);
        else await processPaymentEvent(services, eventId);
      }
      return reply.status(200).send({ received: true, duplicate });
    });
    done();
  });

  // ── Build 5B: the app's contract paths are told apart by X-Client (see ./ios.ts) ──
  registerIosClientConstraint(app as unknown as FastifyInstance);
  // ── Every action becomes a route under /v1 ────────────────────────────────────────
  for (const action of registry.all()) {
    const url = `/v1${action.path.replace(/\{(\w+)\}/g, ':$1')}`;
    app.route({
      method: action.method,
      url,
      ...(action.rawBody ? { bodyLimit: action.rawBody.maxBytes + 1024 } : {}),
      config: action.rateLimit
        ? {
            rateLimit: {
              max: action.rateLimit.max * (opts.routeRateLimitMultiplier ?? 1),
              timeWindow: action.rateLimit.windowSeconds * 1000,
              keyGenerator: (req: FastifyRequest) =>
                `${action.id}:${action.rateLimit?.by === 'user' && req.actor ? req.actor.userId : req.ip}`,
            },
          }
        : {},
      handler: async (req, reply) => handle(action, req, reply),
    });
  }
  // Build 5B
  registerIosProfileRoutes(app as unknown as FastifyInstance, registry, handle, opts.routeRateLimitMultiplier ?? 1);

  async function handle(action: AnyAction, req: FastifyRequest, reply: FastifyReply) {
    // Build 2: binary bodies travel as ctx.rawBody; their other inputs come from headers.
    const rawBody = action.rawBody ? (Buffer.isBuffer(req.body) ? req.body : null) : null;
    if (action.rawBody && !rawBody) throw new AppError('bad_request', { details: { reason: 'octet_stream_required' } });
    const fromHeaders = action.rawBody
      ? Object.fromEntries(Object.entries(action.rawBody.headers ?? {}).map(([field, h]) => [field, req.headers[h.toLowerCase()]]))
      : {};
    const raw = {
      ...(req.query as Record<string, unknown>),
      ...(action.method === 'GET' || action.method === 'DELETE' || action.rawBody ? {} : ((req.body as Record<string, unknown> | null) ?? {})),
      ...fromHeaders,
      ...(req.params as Record<string, unknown>),
    };
    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : null;
    };
    const tenant: Tenant =
      action.tenant === 'none'
        ? { orgId: null, clinicId: null }
        : await resolveTenant(services, req.actor, { orgId: header('x-org-id'), clinicId: header('x-clinic-id') });
    const run = () =>
      executeAction(action, raw, {
        services,
        actor: req.actor,
        tenant,
        request: { requestId: req.id, ip: req.ip, userAgent: header('user-agent'), deviceUuid: req.deviceUuid },
        locale: req.patient?.locale ?? req.locale,
        rawBody,
        patient: req.patient,
      });
    const idemKey = header('idempotency-key');
    const status = action.successStatus ?? (action.method === 'POST' ? 201 : 200);
    if (idemKey && action.method !== 'GET' && action.auth === 'session' && req.actor) {
      return idempotent(req, reply, idemKey, req.actor.userId, raw, status, run);
    }
    if (idemKey && action.method !== 'GET' && action.auth === 'patient' && req.patient) {
      return idempotent(req, reply, idemKey, `portal:${req.patient.accountId}`, raw, status, run);
    }
    const result = await run();
    applyEffects(reply, result.effects);
    return status === 204 ? reply.status(204).send() : reply.status(status).send(result.output);
  }

  /** Idempotency-Key support for mutations: replays the stored response for the same request. */
  async function idempotent(
    req: FastifyRequest,
    reply: FastifyReply,
    key: string,
    principal: string,
    raw: unknown,
    status: number,
    run: () => Promise<{ output: unknown; effects: Effects }>,
  ) {
    if (key.length > 255) throw new AppError('bad_request', { details: { header: 'Idempotency-Key' } });
    const path = req.routeOptions.url ?? req.url;
    const hash = createHash('sha256').update(`${req.method} ${req.url}\n${JSON.stringify(raw)}`).digest();
    const claimed = await withContext(services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ key: string }>(sql`
        insert into idempotency_keys (principal, key, method, path, request_hash, state, expires_at)
        values (${principal}, ${key}, ${req.method}, ${path}, ${hash}, 'in_progress', now() + interval '24 hours')
        on conflict (principal, key) do nothing returning key`),
    );
    if (claimed.rows.length === 0) {
      const existing = await withContext(services.db, { scope: 'system' }, (tx) =>
        tx.execute<{ request_hash: Buffer; state: string; response_status: number | null; response_body: unknown }>(sql`
          select request_hash, state, response_status, response_body from idempotency_keys
          where principal = ${principal} and key = ${key}`),
      );
      const row = existing.rows[0];
      if (!row || !Buffer.from(row.request_hash).equals(hash)) throw new AppError('idempotency_key_reused');
      if (row.state !== 'completed') throw new AppError('idempotency_in_progress');
      reply.header('idempotent-replayed', 'true');
      return reply.status(row.response_status ?? 200).send(row.response_body);
    }
    try {
      const result = await run();
      applyEffects(reply, result.effects);
      await withContext(services.db, { scope: 'system' }, (tx) =>
        tx.execute(sql`update idempotency_keys set state = 'completed', response_status = ${status},
          response_body = ${JSON.stringify(result.output ?? null)}::jsonb where principal = ${principal} and key = ${key}`),
      );
      return status === 204 ? reply.status(204).send() : reply.status(status).send(result.output);
    } catch (error) {
      if (isAppError(error) && error.status < 500) {
        const body = errorBody(error, req.locale, req.id);
        await withContext(services.db, { scope: 'system' }, (tx) =>
          tx.execute(sql`update idempotency_keys set state = 'completed', response_status = ${error.status},
            response_body = ${JSON.stringify(body)}::jsonb where principal = ${principal} and key = ${key}`),
        );
      } else {
        // Server errors are retryable: release the key.
        await withContext(services.db, { scope: 'system' }, (tx) => tx.execute(sql`delete from idempotency_keys where principal = ${principal} and key = ${key}`));
      }
      throw error;
    }
  }

  function applyEffects(reply: FastifyReply, effects: Effects) {
    const base = { path: '/', sameSite: 'strict' as const, secure: opts.cookieSecure };
    // Build 2: the patient portal session
    if (effects.portalSession === 'clear') {
      reply.clearCookie(names.portal, { ...base, httpOnly: true });
      reply.clearCookie(names.portalCsrf, { ...base, httpOnly: false });
    } else if (effects.portalSession) {
      reply.setCookie(names.portal, effects.portalSession.token, { ...base, httpOnly: true, expires: effects.portalSession.expiresAt });
      reply.setCookie(names.portalCsrf, portalCsrfFor(services.config.secretKey, effects.portalSession.sessionId), { ...base, httpOnly: false, expires: effects.portalSession.expiresAt });
    }
    if (effects.deviceUuid) {
      reply.setCookie(names.device, effects.deviceUuid, { ...base, httpOnly: true, maxAge: 400 * 86_400 });
    }
    if (effects.session === 'clear') {
      reply.clearCookie(names.session, { ...base, httpOnly: true });
      reply.clearCookie(names.csrf, { ...base, httpOnly: false });
    } else if (effects.session && effects.session.kind === 'web') {
      reply.setCookie(names.session, effects.session.token, { ...base, httpOnly: true, expires: effects.session.expiresAt });
      reply.setCookie(names.csrf, csrfTokenFor(services.config.secretKey, effects.session.sessionId), {
        ...base,
        httpOnly: false,
        expires: effects.session.expiresAt,
      });
    }
  }

  return app as unknown as FastifyInstance;
}
