import { envBool, envInt, nodeEnv, parseEnv } from '@af/config/env';
import { parseKeyList } from '@af/core';
import { z } from 'zod';
import { platformEnvShape } from '@af/platform';

const key32 = z
  .string()
  .min(1)
  .transform((v, ctx) => {
    const b = Buffer.from(v, 'base64');
    if (b.length < 32) {
      ctx.addIssue({ code: 'custom', message: 'must be at least 32 bytes, base64-encoded' });
      return z.NEVER;
    }
    return b;
  });

const list = z
  .string()
  .optional()
  .transform((v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean));

export const apiEnvSchema = z.object({
  NODE_ENV: nodeEnv,
  API_PORT: envInt(4000),
  API_HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().url(),
  DATABASE_POOL_MAX: envInt(20),
  REDIS_URL: z.string().url(),
  PUBLIC_APP_URL: z.string().url(),
  WEBAUTHN_RP_ID: z.string().min(1),
  WEBAUTHN_ORIGINS: list,
  COOKIE_SECURE: envBool(true),
  TRUST_PROXY: envBool(false),
  ENCRYPTION_KEKS: z.string().min(1).transform((v, ctx) => {
    try {
      return parseKeyList(v);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: (e as Error).message });
      return z.NEVER;
    }
  }),
  ENCRYPTION_ACTIVE_KEK: z.string().min(1),
  BLIND_INDEX_KEY: key32,
  SECRET_KEY: key32,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  METRICS_TOKEN: z.string().optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  CORS_ORIGINS: list,
  RATE_LIMIT_PER_MINUTE: envInt(600),
  /** Test stacks only: multiplies per-route limits (end-to-end suites sign in many times from one IP). */
  RATE_LIMIT_ROUTE_MULTIPLIER: envInt(1),
  // Build 2 (platform layer)
  ...platformEnvShape,
  // Build 3B · face engine (services/face-engine), HMAC service auth (contracts §4); optional: without it the 3D
  // actions answer face_engine_not_configured.
  FACE_ENGINE_URL: z.string().url().optional(),
  FACE_ENGINE_HMAC_KEY: z.string().min(32).optional(),
  FACE_ENGINE_TIMEOUT_MS: envInt(30_000),
  FACE3D_URL_TTL_SECONDS: envInt(600),
  // Build 6A · empty in production = the licensed FLAME file is not installed (the engine is not started).
  FACE_ENGINE_FLAME_MODEL_SHA256: z.string().optional(),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const env = parseEnv(apiEnvSchema, source);
  if (env.NODE_ENV === 'production' && !env.COOKIE_SECURE) throw new Error('COOKIE_SECURE must be true in production');
  if (env.NODE_ENV === 'production' && env.RATE_LIMIT_ROUTE_MULTIPLIER !== 1) throw new Error('RATE_LIMIT_ROUTE_MULTIPLIER must be 1 in production');
  return env;
}
