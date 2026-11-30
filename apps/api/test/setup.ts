import { configurePasswordHashing, currentTotp, registry } from '@af/core';
import { cloneTestDatabase } from '@af/db/test-clone';
import { inject } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app';
import { loadApiEnv } from '../src/env';
import { createRuntime, type Runtime } from '../src/services';
import { testClamavUrl, testS3 } from '@af/testing';

configurePasswordHashing({ memoryCost: 4096, timeCost: 2 });

const key = (n: number) => Buffer.alloc(32, n).toString('base64');
export const ORIGIN = 'http://localhost:3000';
/** Build 4: the public site's origin (accepted only on the public routes). */
export const SITE_ORIGIN = 'http://localhost:3100';

export interface TestApi {
  app: FastifyInstance;
  runtime: Runtime;
  close(): Promise<void>;
}

export async function createTestApi(prefix: string, overrides: Record<string, string> = {}): Promise<TestApi> {
  const { appUrl } = await cloneTestDatabase(prefix);
  const env = loadApiEnv({
    NODE_ENV: 'test',
    DATABASE_URL: appUrl,
    REDIS_URL: inject('redisUrl'),
    PUBLIC_APP_URL: ORIGIN,
    WEBAUTHN_RP_ID: 'localhost',
    WEBAUTHN_ORIGINS: ORIGIN,
    COOKIE_SECURE: 'false',
    ENCRYPTION_KEKS: `test:${key(7)}`,
    ENCRYPTION_ACTIVE_KEK: 'test',
    BLIND_INDEX_KEY: key(9),
    SECRET_KEY: key(3),
    RATE_LIMIT_PER_MINUTE: '100000',
    // Build 2: MinIO and ClamAV (see @af/testing)
    S3_ENDPOINT: testS3().endpoint,
    S3_BUCKET: testS3().bucket,
    S3_ACCESS_KEY: testS3().accessKeyId,
    S3_SECRET_KEY: testS3().secretAccessKey,
    S3_SSE: 'none',
    CLAMAV_URL: testClamavUrl(),
    ...overrides,
  });
  const runtime = await createRuntime(env, () => undefined);
  const app = await buildApp({
    services: runtime.services,
    registry,
    redis: runtime.redis,
    logger: false,
    cookieSecure: false,
    trustProxy: false,
    allowedOrigins: [ORIGIN],
    corsOrigins: [],
    rateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
    version: 'test',
    metricsToken: 'metrics-secret',
    realtimeSubscriber: runtime.subscriber,
    publicSiteOrigins: [SITE_ORIGIN],
  });
  await runtime.platform.storage.ensureBucket();
  await app.ready();
  return {
    app,
    runtime,
    close: async () => {
      await app.close();
      await runtime.close();
    },
  };
}

/** A tiny cookie-jar browser for inject(). */
export class Browser {
  readonly cookies = new Map<string, string>();
  constructor(
    private readonly api: TestApi,
    readonly ip = `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
  ) {}

  csrf(): string | undefined {
    return this.cookies.get('af_csrf');
  }

  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
    const cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.api.app.inject({
      method: method as 'GET',
      url,
      remoteAddress: this.ip,
      headers: {
        origin: ORIGIN,
        ...(cookie ? { cookie } : {}),
        ...(method !== 'GET' && this.csrf() ? { 'x-csrf-token': this.csrf()! } : {}),
        ...(body !== undefined ? { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { payload: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}),
    });
    for (const c of res.cookies) {
      if (c.value === '' || (c.expires && new Date(c.expires).getTime() < Date.now())) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    return res;
  }
}

/** Signs a browser in (forced TOTP enrollment on first sign-in). Returns the TOTP secret. */
export async function browserSignIn(b: Browser, email: string, password: string, totpSecret?: string): Promise<string> {
  const r = await b.req('POST', '/v1/auth/sign-in', { email, password });
  if (r.statusCode !== 200) throw new Error(`sign-in ${r.statusCode} ${r.body}`);
  const state = r.json<{ state: string }>().state;
  if (state === 'mfa_setup_required') {
    const setup = (await b.req('POST', '/v1/auth/enroll/totp', {})).json<{ factorId: string; secret: string }>();
    const done = await b.req('POST', '/v1/auth/enroll/totp/confirm', { factorId: setup.factorId, code: currentTotp(setup.secret) });
    if (done.statusCode !== 200) throw new Error(`enroll ${done.statusCode} ${done.body}`);
    return setup.secret;
  }
  // Wait for the next TOTP step (codes are single-use).
  const step = 30_000 - (Date.now() % 30_000) + 50;
  await new Promise((r) => setTimeout(r, step));
  const done = await b.req('POST', '/v1/auth/mfa/verify', { method: 'totp', code: currentTotp(totpSecret!) });
  if (done.statusCode !== 200) throw new Error(`mfa ${done.statusCode} ${done.body}`);
  return totpSecret!;
}
