import { z } from 'zod';
import { AnthropicModelClient, NotConfiguredAiClient, type AiModelClient, type JobEnqueuer, type ObjectStorage, type PushSender, type RealtimePublisher } from '@af/core';
import type { Redis } from 'ioredis';
import { ClamdScanner, DevelopmentScanner, type MalwareScanner } from './clamav';
import { ValkeyRealtimePublisher } from './realtime-bus';
import { S3ObjectStorage } from './s3';
import { DisabledPushSender, WebPushSender } from './webpush';

/**
 * Environment of the Build 2 platform layer, shared by apps/api and apps/worker.
 * Secrets come only from the environment (see the .env.example files).
 */
export const platformEnvShape = {
  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(3),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  /** Server-side encryption at rest. 'none' is refused in production. */
  S3_SSE: z.enum(['AES256', 'aws:kms', 'none']).default('AES256'),
  /** tcp://host:3310 of clamd; 'development' (EICAR only) is refused in production. */
  CLAMAV_URL: z.string().default('development'),
  WEB_PUSH_PUBLIC_KEY: z.string().optional(),
  WEB_PUSH_PRIVATE_KEY: z.string().optional(),
  WEB_PUSH_SUBJECT: z.string().default('mailto:ops@example.com'),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_MODEL: z.string().default('claude-opus-5-5'),
  AI_REFUSAL_FALLBACK: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  PORTAL_URL: z.string().url().optional(),
};

export const platformEnvSchema = z.object(platformEnvShape);
export type PlatformEnv = z.infer<typeof platformEnvSchema>;

export function checkPlatformEnv(env: PlatformEnv, nodeEnv: string): void {
  if (nodeEnv !== 'production') return;
  if (env.S3_SSE === 'none') throw new Error('S3_SSE=none is not allowed in production');
  if (env.CLAMAV_URL === 'development') throw new Error('CLAMAV_URL must point to clamd in production');
  if (!env.WEB_PUSH_PUBLIC_KEY || !env.WEB_PUSH_PRIVATE_KEY) throw new Error('WEB_PUSH_PUBLIC_KEY and WEB_PUSH_PRIVATE_KEY are required in production');
}

export interface PlatformAdapters {
  readonly storage: S3ObjectStorage;
  readonly realtime: RealtimePublisher;
  readonly ai: AiModelClient;
  readonly push: PushSender;
  readonly scanner: MalwareScanner;
  readonly webPushPublicKey: string | null;
}

export function createPlatformAdapters(env: PlatformEnv, redis: Redis): PlatformAdapters {
  const storage = new S3ObjectStorage({ endpoint: env.S3_ENDPOINT, region: env.S3_REGION, bucket: env.S3_BUCKET, accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY, sse: env.S3_SSE });
  return {
    storage,
    realtime: new ValkeyRealtimePublisher(redis),
    ai: env.ANTHROPIC_API_KEY ? new AnthropicModelClient({ apiKey: env.ANTHROPIC_API_KEY, model: env.AI_MODEL, refusalFallback: env.AI_REFUSAL_FALLBACK }) : new NotConfiguredAiClient(),
    push: env.WEB_PUSH_PUBLIC_KEY && env.WEB_PUSH_PRIVATE_KEY ? new WebPushSender({ publicKey: env.WEB_PUSH_PUBLIC_KEY, privateKey: env.WEB_PUSH_PRIVATE_KEY, subject: env.WEB_PUSH_SUBJECT }) : new DisabledPushSender(),
    scanner: env.CLAMAV_URL === 'development' ? new DevelopmentScanner() : ClamdScanner.fromUrl(env.CLAMAV_URL),
    webPushPublicKey: env.WEB_PUSH_PUBLIC_KEY ?? null,
  };
}

export type { JobEnqueuer, ObjectStorage };
