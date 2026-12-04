import {
  FieldEncryption,
  PaymentsRouter,
  PermissionEngine,
  paymentsConfigFromEnv,
  SpendGuard,
  defaultCoreConfig,
  type ChallengeStore,
  type Mailer,
  type Services,
} from '@af/core';
import { createDatabase, listen, type Database, type Listener } from '@af/db';
import { JobQueues, emailSend, redisConnection, authCleanup, partitionsEnsure, proposalsExpire, reencrypt, spendAlerts } from '@af/jobs';
// Build 2
import { QueueJobEnqueuer, mediaProcess, notificationsDeliver, uploadsExpire } from '@af/jobs';
import { createPlatformAdapters, checkPlatformEnv, type PlatformAdapters } from '@af/platform';
// Build 5B
import { attachApns } from '@af/platform';
import { Redis } from 'ioredis';
import { mediaProcessHandler, notificationsDeliverHandler, uploadsExpireHandler } from './handlers/platform';
import { registerBuild2Modules } from './handlers/build2/index';
import type { ConnectionOptions } from 'bullmq';
import type { Logger } from 'pino';
import { randomUUID } from 'node:crypto';
import type { WorkerEnv } from './env';
import { JobRuntime } from './framework';
import { emailHandler } from './handlers/email';
import { authCleanupHandler, partitionsHandler, proposalsExpireHandler, reencryptHandler } from './handlers/maintenance';
import { spendAlertsHandler } from './handlers/spend';
// Build 4 — payments, subscription charging, growth and network
import { registerNetworkJobs } from './handlers/network';
import { registerPartnerJobs } from './handlers/partners';
import { createFace3dServices, registerFace3dJobs } from './face3d';

export interface WorkerRuntime {
  readonly services: Services;
  readonly database: Database;
  readonly queues: JobQueues;
  readonly jobs: JobRuntime;
  readonly platform: PlatformAdapters;
  close(): Promise<void>;
}

/** Challenges are an API concern; the worker never handles WebAuthn ceremonies. */
const noChallenges: ChallengeStore = {
  put: () => Promise.reject(new Error('not available in the worker')),
  take: () => Promise.resolve(null),
};

export async function createWorkerRuntime(env: WorkerEnv, log: Logger, opts: { prefix?: string } = {}): Promise<WorkerRuntime> {
  const database = createDatabase({ url: env.DATABASE_URL, max: Math.max(4, env.WORKER_CONCURRENCY + 2), applicationName: 'af-worker' });
  const connection: ConnectionOptions = redisConnection(env.REDIS_URL);
  const queues = new JobQueues(connection, opts.prefix);
  const crypto = new FieldEncryption(database.db, { keks: env.ENCRYPTION_KEKS, activeKekId: env.ENCRYPTION_ACTIVE_KEK, blindIndexKey: env.BLIND_INDEX_KEY });
  await crypto.init();
  const permissions = new PermissionEngine(database.db);
  const listener: Listener = listen(env.DATABASE_URL, 'af_perm_invalidate', (p) => permissions.invalidate(p), () => permissions.invalidate('*'), (err) => log.error({ err }, 'listener error'));
  // Build 2: storage, realtime, AI, push and the malware scanner.
  checkPlatformEnv(env, env.NODE_ENV);
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  const platform = createPlatformAdapters(env, redis);
  // Build 5B · native push for the iPhone/iPad app: APNs devices go through APNs (off, and logged off, until configured).
  const apns = attachApns(platform, process.env, env.NODE_ENV);
  if (!apns.enabled) log.info({ missing: apns.missing }, 'APNs is off: app push notifications are not sent');
  const mailer: Mailer = { send: async (m) => void (await queues.enqueue(emailSend, { messageId: randomUUID(), to: m.to, subject: m.subject, text: m.text, kind: m.kind, ...(m.listUnsubscribeUrl ? { listUnsubscribeUrl: m.listUnsubscribeUrl } : {}) })) };
  const services: Services = {
    db: database.db,
    permissions,
    crypto,
    mailer,
    config: defaultCoreConfig({ environment: env.NODE_ENV, appUrl: env.PUBLIC_APP_URL, ...(process.env.PUBLIC_SITE_URL ? { siteUrl: process.env.PUBLIC_SITE_URL } : {}), secretKey: env.SECRET_KEY, webPushPublicKey: platform.webPushPublicKey, ...(env.PORTAL_URL ? { portalUrl: env.PORTAL_URL } : {}) }),
    spend: new SpendGuard(database.db),
    challenges: noChallenges,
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
  const jobs = new JobRuntime(services, queues, connection, log, { concurrency: env.WORKER_CONCURRENCY, prefix: opts.prefix });
  jobs
    .register(emailSend, emailHandler(env))
    .register(partitionsEnsure, partitionsHandler)
    .register(authCleanup, authCleanupHandler)
    .register(proposalsExpire, proposalsExpireHandler)
    .register(reencrypt, reencryptHandler)
    .register(spendAlerts, spendAlertsHandler())
    // Build 2
    .register(mediaProcess, mediaProcessHandler(platform.scanner))
    .register(notificationsDeliver, notificationsDeliverHandler(platform.push))
    .register(uploadsExpire, uploadsExpireHandler);
  registerNetworkJobs(jobs);
  registerPartnerJobs(jobs);
  registerBuild2Modules(jobs, platform);
  // Build 3B · 3D faces
  registerFace3dJobs(jobs);
  return {
    services,
    database,
    queues,
    jobs,
    platform,
    close: async () => {
      await jobs.close();
      await queues.close();
      redis.disconnect();
      platform.storage.destroy();
      await listener.close();
      await database.close();
    },
  };
}
