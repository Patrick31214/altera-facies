import { envBool, envInt, nodeEnv, parseEnv } from '@af/config/env';
import { parseKeyList } from '@af/core';
import { z } from 'zod';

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
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const env = parseEnv(apiEnvSchema, source);
  if (env.NODE_ENV === 'production' && !env.COOKIE_SECURE) throw new Error('COOKIE_SECURE must be true in production');
  return env;
}
