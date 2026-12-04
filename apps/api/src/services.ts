import {
  FieldEncryption,
  PaymentsRouter,
  PermissionEngine,
  paymentsConfigFromEnv,
  SpendGuard,
  defaultCoreConfig,
  syncPermissionCatalog,
  syncRoleTemplates,
  type Services,
} from '@af/core';
import { createDatabase, listen, type Database, type Listener } from '@af/db';
import { JobQueues, redisConnection } from '@af/jobs';
import { Redis } from 'ioredis';
import { QueueMailer, RedisChallengeStore } from './adapters';
import { createFace3dServices } from './face3d';
import type { ApiEnv } from './env';
// Build 2
import { QueueJobEnqueuer } from '@af/jobs';
import { checkPlatformEnv, createPlatformAdapters, ValkeyRealtimeSubscriber, type PlatformAdapters } from '@af/platform';
// Build 5B
import { attachApns } from '@af/platform';

export interface Runtime {
  readonly services: Services;
  readonly database: Database;
  readonly redis: Redis;
  readonly queues: JobQueues;
  readonly platform: PlatformAdapters;
  readonly subscriber: ValkeyRealtimeSubscriber;
  close(): Promise<void>;
}

/** Composition root: builds every service from the environment. */
export async function createRuntime(env: ApiEnv, log: (msg: string, err?: unknown) => void): Promise<Runtime> {
  const database = createDatabase({ url: env.DATABASE_URL, max: env.DATABASE_POOL_MAX, applicationName: 'af-api' });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, enableOfflineQueue: false, lazyConnect: false });
  const queues = new JobQueues(redisConnection(env.REDIS_URL));
  const crypto = new FieldEncryption(database.db, { keks: env.ENCRYPTION_KEKS, activeKekId: env.ENCRYPTION_ACTIVE_KEK, blindIndexKey: env.BLIND_INDEX_KEY });
  await crypto.init();
  await syncPermissionCatalog(database.db);
  await syncRoleTemplates(database.db);
  const permissions = new PermissionEngine(database.db);
  // Instant permission invalidation across every API and worker process.
  const listener: Listener = listen(
    env.DATABASE_URL,
    'af_perm_invalidate',
    (payload) => permissions.invalidate(payload),
    () => permissions.invalidate('*'),
    (err) => log('permission listener error', err),
  );
  // Build 2: storage, realtime, AI and push.
  checkPlatformEnv(env, env.NODE_ENV);
  const platform = createPlatformAdapters(env, redis);
  // Build 5B · the app registers APNs devices here; the worker sends (off, and reported off, until configured).
  const apns = attachApns(platform, process.env, env.NODE_ENV);
  if (!apns.enabled) log(`APNs is off (missing: ${apns.missing.join(', ')}): app push notifications are not sent`);
  const subscriber = new ValkeyRealtimeSubscriber(env.REDIS_URL);
  const services: Services = {
    db: database.db,
    permissions,
    crypto,
    mailer: new QueueMailer(queues),
    config: defaultCoreConfig({
      environment: env.NODE_ENV,
      appUrl: env.PUBLIC_APP_URL,
      // Build 4 — growth: the pre-marketing site (waitlist e-mail links).
      ...(process.env.PUBLIC_SITE_URL ? { siteUrl: process.env.PUBLIC_SITE_URL } : {}),
      secretKey: env.SECRET_KEY,
      webauthn: { rpId: env.WEBAUTHN_RP_ID, rpName: (await import('@af/config/brand')).BRAND_NAME, origins: [...(env.WEBAUTHN_ORIGINS.length ? env.WEBAUTHN_ORIGINS : [env.PUBLIC_APP_URL]), ...(env.PORTAL_URL ? [new URL(env.PORTAL_URL).origin] : [])] },
      webPushPublicKey: platform.webPushPublicKey,
      ...(env.PORTAL_URL ? { portalUrl: env.PORTAL_URL } : {}),
    }),
    spend: new SpendGuard(database.db),
    challenges: new RedisChallengeStore(redis),
    // Build 4: the payments layer; provider credentials come from the environment only.
    payments: new PaymentsRouter(paymentsConfigFromEnv(process.env)),
    now: () => new Date(),
    storage: platform.storage,
    jobs: new QueueJobEnqueuer(queues),
    realtime: platform.realtime,
    ai: platform.ai,
    // Build 3B · 3D faces
    face3d: createFace3dServices(env, queues),
  };
  return {
    services,
    database,
    redis,
    queues,
    platform,
    subscriber,
    close: async () => {
      await subscriber.close();
      platform.storage.destroy();
      await listener.close();
      await queues.close();
      redis.disconnect();
      await database.close();
    },
  };
}
