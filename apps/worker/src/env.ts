import { envInt, nodeEnv, parseEnv } from '@af/config/env';
import { parseKeyList } from '@af/core';
import { z } from 'zod';
import { platformEnvShape } from '@af/platform';

const key32 = z.string().transform((v, ctx) => {
  const b = Buffer.from(v, 'base64');
  if (b.length < 32) {
    ctx.addIssue({ code: 'custom', message: 'must be at least 32 bytes, base64-encoded' });
    return z.NEVER;
  }
  return b;
});

export const workerEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),
    ENCRYPTION_KEKS: z.string().transform((v, ctx) => {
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
    PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
    MAIL_TRANSPORT: z.enum(['smtp', 'log', 'file']).default('log'),
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().min(3).default('no-reply@localhost'),
    MAIL_OUTBOX_DIR: z.string().optional(),
    WORKER_CONCURRENCY: envInt(8),
    WORKER_HEALTH_PORT: envInt(4100),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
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
  })
  .superRefine((env, ctx) => {
    if (env.MAIL_TRANSPORT === 'smtp' && !env.SMTP_URL) ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: 'required for MAIL_TRANSPORT=smtp' });
    if (env.MAIL_TRANSPORT === 'file' && !env.MAIL_OUTBOX_DIR) ctx.addIssue({ code: 'custom', path: ['MAIL_OUTBOX_DIR'], message: 'required for MAIL_TRANSPORT=file' });
    if (env.NODE_ENV === 'production' && env.MAIL_TRANSPORT !== 'smtp') ctx.addIssue({ code: 'custom', path: ['MAIL_TRANSPORT'], message: 'must be smtp in production' });
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export const loadWorkerEnv = (source: NodeJS.ProcessEnv = process.env) => parseEnv(workerEnvSchema, source);
