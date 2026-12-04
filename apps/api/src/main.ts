import { readFileSync } from 'node:fs';
import closeWithGrace from 'close-with-grace';
import { registry } from '@af/core';
import { paymentsEventProcess } from '@af/jobs';
import { startTelemetry } from './otel';
import { buildApp } from './app';
import { loadApiEnv } from './env';
import { createLogger } from './logger';
import { createRuntime } from './services';

const stopTelemetry = await startTelemetry('api');
const env = loadApiEnv();
const logger = createLogger(env.LOG_LEVEL, 'api');
const version = process.env.APP_VERSION ?? (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const runtime = await createRuntime(env, (msg, err) => logger.error({ err }, msg));
const app = await buildApp({
  services: runtime.services,
  registry,
  redis: runtime.redis,
  logger,
  cookieSecure: env.COOKIE_SECURE,
  trustProxy: env.TRUST_PROXY,
  // Build 2: the patient portal is its own origin (it proxies /v1 like the web app).
  allowedOrigins: [env.PUBLIC_APP_URL, ...env.WEBAUTHN_ORIGINS, ...(env.PORTAL_URL ? [new URL(env.PORTAL_URL).origin] : [])],
  corsOrigins: env.CORS_ORIGINS,
  rateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
  routeRateLimitMultiplier: env.RATE_LIMIT_ROUTE_MULTIPLIER,
  version,
  metricsToken: env.METRICS_TOKEN,
  realtimeSubscriber: runtime.subscriber,
  // Build 4: payment notifications are applied by the worker (retries, dead-letter).
  onPaymentEvent: async (eventId) => void (await runtime.queues.enqueue(paymentsEventProcess, { eventId })),
  // Build 4: the pre-marketing site posts its public forms from its own origin.
  publicSiteOrigins: process.env.PUBLIC_SITE_URL ? [new URL(process.env.PUBLIC_SITE_URL).origin] : [],
});

closeWithGrace({ delay: 15_000 }, async ({ err }) => {
  if (err) logger.error({ err }, 'shutting down after an error');
  await app.close();
  await runtime.close();
  await stopTelemetry?.();
});

await app.listen({ port: env.API_PORT, host: env.API_HOST });
