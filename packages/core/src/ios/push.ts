import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, pushSubscriptions } from '@af/db';
import { defineAction } from '../actions/define';
import { aadFor } from '../crypto/fields';
import { sha256 } from '../crypto/primitives';
import { AppError } from '../errors';
import { L } from '../i18n/index';
import { notify, TEST_CATEGORY } from '../platform/notifications';
import { S, requireActor, zId } from '../domain/shared';

/**
 * Build 5B · native push for the iPhone/iPad app (APNs).
 *
 * An APNs device token lives in the same per-device push-subscription model as Web Push (one row per person and
 * installation, encrypted, listed with "remover este aparelho", the same categories, preferences, quiet hours,
 * delivery records and audit). Its endpoint is `apns://<sandbox|production>/<bundle id>/<token>`: the push sender
 * of the worker routes those to APNs (HTTP/2, token-based authentication) and the rest to Web Push.
 *
 * APNs is off until the key (.p8), key id, team id and the app's bundle ids are configured, and says so.
 */
export const APNS_SCHEME = 'apns://';

export type ApnsEnvironment = 'sandbox' | 'production';

export interface ApnsConfig {
  /** Configured with the provider key (APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID) and at least one bundle id. */
  readonly enabled: boolean;
  /** Bundle ids of the app (the APNs topics) that may register devices. */
  readonly topics: readonly string[];
  /** What is missing while APNs is off (names of environment variables, never values). */
  readonly missing: readonly string[];
}

const zBundleId = z.string().regex(/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/);

/** Reads the APNs configuration from the environment (values are never logged or returned). */
export function apnsConfigFromEnv(env: Record<string, string | undefined>): ApnsConfig {
  const topics = (env.APNS_TOPICS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const t of topics)
    if (!zBundleId.safeParse(t).success) throw new Error(`APNS_TOPICS: "${t}" is not a bundle id`);
  const missing = [
    ...(env.APNS_KEY_P8 || env.APNS_KEY_P8_BASE64 ? [] : ['APNS_KEY_P8']),
    ...(env.APNS_KEY_ID ? [] : ['APNS_KEY_ID']),
    ...(env.APNS_TEAM_ID ? [] : ['APNS_TEAM_ID']),
    ...(topics.length ? [] : ['APNS_TOPICS']),
  ];
  return { enabled: missing.length === 0, topics, missing };
}

let current: ApnsConfig = {
  enabled: false,
  topics: [],
  missing: ['APNS_KEY_P8', 'APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_TOPICS'],
};

/** Called once at start-up by the API (and the worker) with `apnsConfigFromEnv(process.env)`. */
export function configureApns(config: ApnsConfig): void {
  current = config;
}

export function apnsConfig(): ApnsConfig {
  return current;
}

export function apnsEndpoint(environment: ApnsEnvironment, topic: string, token: string): string {
  return `${APNS_SCHEME}${environment}/${topic}/${token.toLowerCase()}`;
}

export function parseApnsEndpoint(
  endpoint: string,
): { environment: ApnsEnvironment; topic: string; token: string } | null {
  const m = /^apns:\/\/(sandbox|production)\/([A-Za-z0-9.-]+)\/([0-9a-f]{64,200})$/.exec(endpoint);
  return m ? { environment: m[1] as ApnsEnvironment, topic: m[2]!, token: m[3]! } : null;
}

const TAGS = ['notifications', 'ios'];
const zApnsDevice = z.object({
  id: zId(),
  label: z.string(),
  platform: z.string().nullable(),
  status: z.enum(['active', 'expired', 'removed']),
  /** Whether this server sends pushes now (false while APNs is not configured). */
  pushEnabled: z.boolean(),
});

const TEST_TITLE = L(
  'Notificações ativadas neste aparelho',
  'Notifications are on for this device',
  'Notificaciones activadas en este dispositivo',
);
const TEST_BODY = L(
  'Você receberá aqui os avisos que escolher.',
  'You will receive the alerts you choose here.',
  'Recibirás aquí los avisos que elijas.',
);

export const registerApnsDevice = defineAction({
  id: 'ios.notifications.apns_register',
  method: 'POST',
  path: '/notifications/devices/apns',
  summary: S(
    'Ativar notificações no aplicativo deste aparelho',
    'Turn on notifications in the app on this device',
    'Activar notificaciones en la aplicación de este dispositivo',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.notification.manage',
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    /** The APNs device token, hex (as `didRegisterForRemoteNotificationsWithDeviceToken` gives it). */
    deviceToken: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{64,200}$/),
    /** sandbox for development builds (aps-environment = development), production otherwise. */
    environment: z.enum(['sandbox', 'production']),
    /** The app's bundle id (the APNs topic). */
    topic: zBundleId,
    label: z.string().trim().min(1).max(120).optional(),
  }),
  output: zApnsDevice,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const deviceUuid = ctx.request.deviceUuid;
    if (!deviceUuid) throw new AppError('bad_request', { details: { reason: 'device_required' } });
    const config = apnsConfig();
    if (!config.enabled) throw new AppError('apns_not_configured');
    if (!config.topics.includes(input.topic))
      throw new AppError('validation_failed', { details: { fields: { topic: 'unknown_app' } } });
    const endpoint = apnsEndpoint(input.environment, input.topic, input.deviceToken);
    const endpointHash = sha256(endpoint);
    // One subscription per installation (the app's X-Device-Id); a token moving to another person leaves the previous one.
    const previous = await ctx.tx
      .select()
      .from(pushSubscriptions)
      .where(
        and(
          isNull(pushSubscriptions.deletedAt),
          sql`((${pushSubscriptions.userId} = ${actor.userId} and ${pushSubscriptions.deviceUuid} = ${deviceUuid} and ${pushSubscriptions.app} = 'web') or ${pushSubscriptions.endpointHash} = ${endpointHash})`,
        ),
      );
    const same = previous.find(
      (p) => p.userId === actor.userId && p.endpointHash.equals(endpointHash) && p.status === 'active',
    );
    if (same && previous.length === 1)
      return {
        id: same.id,
        label: same.label,
        platform: same.platform,
        status: same.status,
        pushEnabled: true,
      };
    for (const p of previous) {
      await ctx.tx
        .update(pushSubscriptions)
        .set({
          status: 'removed',
          deletedAt: ctx.services.now(),
          deletedBy: actor.userId,
          deletionReason: 'replaced',
        })
        .where(eq(pushSubscriptions.id, p.id));
    }
    const id = newId();
    const label =
      input.label ?? (/iPad/.test(ctx.request.userAgent ?? '') ? 'Aplicativo · iPad' : 'Aplicativo · iPhone');
    const [row] = await ctx.tx
      .insert(pushSubscriptions)
      .values({
        id,
        userId: actor.userId,
        deviceUuid,
        app: 'web',
        endpointCiphertext: ctx.services.crypto.encrypt(
          endpoint,
          aadFor('push_subscriptions', 'endpoint', id),
        ),
        endpointHash,
        // APNs has no payload keys (the transport is TLS to Apple): empty values, encrypted like the others.
        p256dhCiphertext: ctx.services.crypto.encrypt('', aadFor('push_subscriptions', 'p256dh', id)),
        authCiphertext: ctx.services.crypto.encrypt('', aadFor('push_subscriptions', 'auth', id)),
        label,
        userAgent: ctx.request.userAgent?.slice(0, 500) ?? null,
        platform: 'ios',
      })
      .returning();
    await ctx.audit({
      action: 'notifications.devices.subscribe',
      targetType: 'push_subscription',
      targetId: id,
      after: {
        label,
        platform: 'ios',
        transport: 'apns',
        environment: input.environment,
        replaced: previous.length,
      },
    });
    await notify(ctx, {
      userIds: [actor.userId],
      category: TEST_CATEGORY.key,
      orgId: null,
      title: TEST_TITLE,
      body: TEST_BODY,
      link: '/conta/notificacoes',
      priority: 'high',
      data: { onlySubscriptionId: id },
      source: { type: 'push_test', id: `${id}:${ctx.request.requestId}` },
    });
    return { id, label: row!.label, platform: row!.platform, status: row!.status, pushEnabled: true };
  },
});

export const apnsStatus = defineAction({
  id: 'ios.notifications.apns_status',
  method: 'GET',
  path: '/notifications/apns',
  summary: S(
    'Notificações do aplicativo neste servidor',
    'App notifications on this server',
    'Notificaciones de la aplicación en este servidor',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.notification.manage',
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: z.object({ enabled: z.boolean(), topics: z.array(z.string()) }),
  handler: () => {
    const c = apnsConfig();
    return Promise.resolve({ enabled: c.enabled, topics: c.enabled ? [...c.topics] : [] });
  },
});

export const iosPushActions = [registerApnsDevice, apnsStatus];
