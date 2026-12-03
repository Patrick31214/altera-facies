import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, newId, notificationPreferences, notifications, notificationSettings, pushSubscriptions } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { aadFor } from '../crypto/fields';
import { sha256 } from '../crypto/primitives';
import { AppError } from '../errors';
import { L } from '../i18n/index';
import { effectivePreference, notificationCategories, notificationCategory, notify, TEST_CATEGORY } from '../platform/notifications';
import { OK, S, iso, isoOrNull, okOutput, pageLimit, readCursor, requireActor, zId, zIso, zPageInput } from './shared';

/**
 * The person's notifications (self-service): the in-app inbox, per-category preferences with
 * quiet hours, and Web Push devices — one subscription per device, listed with
 * "remover este aparelho". Turning push on sends an immediate test notification to that device.
 */
const TAGS = ['notifications'];
const PERM = 'account.notification.manage';
const base = { tags: TAGS, auth: 'session' as const, tenant: 'none' as const, permission: PERM, ai: 'never' as const };

const zNotification = z.object({
  id: zId(),
  category: z.string(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  title: z.string(),
  body: z.string().nullable(),
  link: z.string(),
  organizationId: zId().nullable(),
  clinicId: zId().nullable(),
  readAt: zIso().nullable(),
  createdAt: zIso(),
});

const out = (n: typeof notifications.$inferSelect) => ({
  id: n.id,
  category: n.category,
  priority: n.priority,
  title: n.title,
  body: n.body,
  link: n.link,
  organizationId: n.organizationId,
  clinicId: n.clinicId,
  readAt: isoOrNull(n.readAt),
  createdAt: iso(n.createdAt),
});

async function unreadCount(ctx: ActionContext, userId: string): Promise<number> {
  const [r] = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), isNull(notifications.deletedAt)));
  return r?.n ?? 0;
}

export const listNotifications = defineAction({
  ...base,
  id: 'notifications.list',
  method: 'GET',
  path: '/notifications',
  summary: S('Minhas notificações', 'My notifications', 'Mis notificaciones'),
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, unread: z.coerce.boolean().optional() }),
  output: z.object({ items: z.array(zNotification), nextCursor: z.string().nullable(), unreadCount: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, actor.userId),
          isNull(notifications.deletedAt),
          input.unread ? isNull(notifications.readAt) : undefined,
          cursor ? sql`(${notifications.createdAt}, ${notifications.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(out), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null, unreadCount: await unreadCount(ctx, actor.userId) };
  },
});

export const notificationCount = defineAction({
  ...base,
  id: 'notifications.unread_count',
  method: 'GET',
  path: '/notifications/unread-count',
  summary: S('Notificações não lidas', 'Unread notifications', 'Notificaciones no leídas'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ unreadCount: z.number().int() }),
  handler: async (ctx) => ({ unreadCount: await unreadCount(ctx, requireActor(ctx).userId) }),
});

export const markRead = defineAction({
  ...base,
  id: 'notifications.read',
  method: 'POST',
  path: '/notifications/{notificationId}/read',
  summary: S('Marcar notificação como lida', 'Mark a notification as read', 'Marcar notificación como leída'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ notificationId: zId() }),
  output: z.object({ unreadCount: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await ctx.tx
      .update(notifications)
      .set({ readAt: sql`coalesce(${notifications.readAt}, now())`, seenAt: sql`coalesce(${notifications.seenAt}, now())` })
      .where(and(eq(notifications.id, input.notificationId), eq(notifications.userId, actor.userId)))
      .returning({ id: notifications.id });
    if (r.length === 0) throw new AppError('not_found', { details: { resource: 'notification' } });
    return { unreadCount: await unreadCount(ctx, actor.userId) };
  },
});

export const markAllRead = defineAction({
  ...base,
  id: 'notifications.read_all',
  method: 'POST',
  path: '/notifications/read-all',
  summary: S('Marcar todas como lidas', 'Mark all as read', 'Marcar todas como leídas'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ unreadCount: z.number().int() }),
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    await ctx.tx.update(notifications).set({ readAt: sql`now()` }).where(and(eq(notifications.userId, actor.userId), isNull(notifications.readAt), isNull(notifications.deletedAt)));
    return { unreadCount: 0 };
  },
});

const zHhmm = () => z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const zPreferences = z.object({
  categories: z.array(
    z.object({ category: z.string(), label: z.string(), description: z.string(), required: z.boolean(), urgent: z.boolean(), inApp: z.boolean(), push: z.boolean(), email: z.boolean() }),
  ),
  quietHours: z.object({ enabled: z.boolean(), start: zHhmm(), end: zHhmm(), timeZone: z.string() }),
});

async function readPreferences(ctx: ActionContext) {
  const actor = requireActor(ctx);
  const stored = await ctx.tx.select().from(notificationPreferences).where(and(eq(notificationPreferences.userId, actor.userId), isNull(notificationPreferences.deletedAt)));
  const [settings] = await ctx.tx.select().from(notificationSettings).where(and(eq(notificationSettings.userId, actor.userId), isNull(notificationSettings.deletedAt)));
  const audience = ctx.actor?.isFounder ? undefined : undefined;
  const categories = notificationCategories(audience).filter((c) => c.audience !== 'patient');
  return {
    categories: categories.map((c) => {
      const e = effectivePreference(c, stored.find((s) => s.category === c.key));
      return { category: c.key, label: c.label[ctx.locale], description: c.description[ctx.locale], required: !!c.required, urgent: !!c.urgent, inApp: e.inApp, push: e.push, email: e.email };
    }),
    quietHours: {
      enabled: settings?.quietHoursEnabled ?? false,
      start: (settings?.quietStart ?? '22:00').slice(0, 5),
      end: (settings?.quietEnd ?? '07:00').slice(0, 5),
      timeZone: settings?.timeZone ?? 'America/Sao_Paulo',
    },
  };
}

export const getPreferences = defineAction({
  ...base,
  id: 'notifications.preferences.get',
  method: 'GET',
  path: '/notifications/preferences',
  summary: S('Preferências de notificação', 'Notification preferences', 'Preferencias de notificación'),
  audit: 'none',
  input: z.object({}),
  output: zPreferences,
  handler: (ctx) => readPreferences(ctx),
});

export const updatePreferences = defineAction({
  ...base,
  id: 'notifications.preferences.update',
  method: 'PUT',
  path: '/notifications/preferences',
  summary: S('Alterar preferências de notificação', 'Change notification preferences', 'Cambiar preferencias de notificación'),
  audit: 'mutation',
  input: z.object({
    categories: z.array(z.object({ category: z.string(), inApp: z.boolean(), push: z.boolean(), email: z.boolean() })).max(200).default([]),
    quietHours: z.object({ enabled: z.boolean(), start: zHhmm(), end: zHhmm(), timeZone: z.string().refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz) || tz === 'UTC', 'invalid_time_zone') }).optional(),
  }),
  output: zPreferences,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    for (const c of input.categories) {
      const def = notificationCategory(c.category);
      if (!def || def.audience === 'patient') throw new AppError('validation_failed', { details: { fields: { category: 'unknown' } } });
      await ctx.tx
        .insert(notificationPreferences)
        .values({ id: newId(), userId: actor.userId, category: c.category, inApp: def.required ? true : c.inApp, push: c.push, email: c.email })
        .onConflictDoUpdate({ target: [notificationPreferences.userId, notificationPreferences.category], targetWhere: isNull(notificationPreferences.deletedAt), set: { inApp: def.required ? true : c.inApp, push: c.push, email: c.email } });
    }
    if (input.quietHours) {
      const q = input.quietHours;
      await ctx.tx
        .insert(notificationSettings)
        .values({ id: newId(), userId: actor.userId, quietHoursEnabled: q.enabled, quietStart: q.start, quietEnd: q.end, timeZone: q.timeZone })
        .onConflictDoUpdate({ target: [notificationSettings.userId], targetWhere: isNull(notificationSettings.deletedAt), set: { quietHoursEnabled: q.enabled, quietStart: q.start, quietEnd: q.end, timeZone: q.timeZone } });
    }
    return readPreferences(ctx);
  },
});

export const pushConfig = defineAction({
  ...base,
  id: 'notifications.push.config',
  method: 'GET',
  path: '/notifications/push/config',
  summary: S('Configuração de notificações push', 'Push notification settings', 'Configuración de notificaciones push'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ available: z.boolean(), vapidPublicKey: z.string().nullable() }),
  handler: (ctx) => Promise.resolve({ available: !!ctx.services.config.webPushPublicKey, vapidPublicKey: ctx.services.config.webPushPublicKey ?? null }),
});

const zDevice = z.object({
  id: zId(),
  label: z.string(),
  platform: z.string().nullable(),
  app: z.enum(['web', 'portal']),
  status: z.enum(['active', 'expired', 'removed']),
  current: z.boolean(),
  createdAt: zIso(),
  lastSuccessAt: zIso().nullable(),
});

const deviceOut = (ctx: ActionContext, s: typeof pushSubscriptions.$inferSelect) => ({
  id: s.id,
  label: s.label,
  platform: s.platform,
  app: s.app,
  status: s.status,
  current: !!ctx.request.deviceUuid && s.deviceUuid === ctx.request.deviceUuid,
  createdAt: iso(s.createdAt),
  lastSuccessAt: isoOrNull(s.lastSuccessAt),
});

function platformOf(ua: string | null): string | null {
  if (!ua) return null;
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Macintosh/.test(ua)) return 'macos';
  if (/Windows/.test(ua)) return 'windows';
  if (/Linux/.test(ua)) return 'linux';
  return null;
}

function labelOf(ua: string | null): string {
  if (!ua) return 'Navegador';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return device ? `${browser} · ${device}` : browser;
}

const TEST_TITLE = L('Notificações ativadas neste aparelho', 'Notifications are on for this device', 'Notificaciones activadas en este dispositivo');
const TEST_BODY = L('Você receberá aqui os avisos que escolher.', 'You will receive the alerts you choose here.', 'Recibirás aquí los avisos que elijas.');

async function sendTest(ctx: ActionContext, userId: string, subscriptionId: string) {
  await notify(ctx, {
    userIds: [userId],
    category: TEST_CATEGORY.key,
    orgId: null,
    title: TEST_TITLE,
    body: TEST_BODY,
    link: '/conta/notificacoes',
    priority: 'high',
    data: { onlySubscriptionId: subscriptionId },
    source: { type: 'push_test', id: `${subscriptionId}:${ctx.request.requestId}` },
  });
}

export const subscribeDevice = defineAction({
  ...base,
  id: 'notifications.devices.subscribe',
  method: 'POST',
  path: '/notifications/devices',
  summary: S('Ativar notificações neste aparelho', 'Turn on notifications on this device', 'Activar notificaciones en este dispositivo'),
  audit: 'mutation',
  input: z.object({
    endpoint: z.url().max(2000).refine((u) => u.startsWith('https://'), 'https_required'),
    keys: z.object({ p256dh: z.string().min(40).max(200), auth: z.string().min(8).max(100) }),
    app: z.enum(['web', 'portal']).default('web'),
    label: z.string().trim().min(1).max(120).optional(),
  }),
  output: zDevice,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const deviceUuid = ctx.request.deviceUuid;
    if (!deviceUuid) throw new AppError('bad_request', { details: { reason: 'device_required' } });
    const endpointHash = sha256(input.endpoint);
    // One subscription per device: a new one replaces the device's previous subscription,
    // and an endpoint moving to another person is taken away from the previous one.
    const previous = await ctx.tx
      .select()
      .from(pushSubscriptions)
      .where(and(isNull(pushSubscriptions.deletedAt), sql`((${pushSubscriptions.userId} = ${actor.userId} and ${pushSubscriptions.deviceUuid} = ${deviceUuid} and ${pushSubscriptions.app} = ${input.app}) or ${pushSubscriptions.endpointHash} = ${endpointHash})`));
    for (const p of previous) {
      await ctx.tx.update(pushSubscriptions).set({ status: 'removed', deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'replaced' }).where(eq(pushSubscriptions.id, p.id));
    }
    const id = newId();
    const [row] = await ctx.tx
      .insert(pushSubscriptions)
      .values({
        id,
        userId: actor.userId,
        deviceUuid,
        app: input.app,
        endpointCiphertext: ctx.services.crypto.encrypt(input.endpoint, aadFor('push_subscriptions', 'endpoint', id)),
        endpointHash,
        p256dhCiphertext: ctx.services.crypto.encrypt(input.keys.p256dh, aadFor('push_subscriptions', 'p256dh', id)),
        authCiphertext: ctx.services.crypto.encrypt(input.keys.auth, aadFor('push_subscriptions', 'auth', id)),
        label: input.label ?? labelOf(ctx.request.userAgent),
        userAgent: ctx.request.userAgent?.slice(0, 500) ?? null,
        platform: platformOf(ctx.request.userAgent),
      })
      .returning();
    await ctx.audit({ action: 'notifications.devices.subscribe', targetType: 'push_subscription', targetId: id, after: { label: row!.label, platform: row!.platform, replaced: previous.length } });
    await sendTest(ctx, actor.userId, id);
    return deviceOut(ctx, row!);
  },
});

export const listDevices = defineAction({
  ...base,
  id: 'notifications.devices.list',
  method: 'GET',
  path: '/notifications/devices',
  summary: S('Aparelhos com notificações', 'Devices with notifications', 'Dispositivos con notificaciones'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ items: z.array(zDevice) }),
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    const rows = await ctx.tx
      .select()
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, actor.userId), isNull(pushSubscriptions.deletedAt)))
      .orderBy(desc(pushSubscriptions.createdAt));
    return { items: rows.map((r) => deviceOut(ctx, r)) };
  },
});

export const removeDevice = defineAction({
  ...base,
  id: 'notifications.devices.remove',
  method: 'POST',
  path: '/notifications/devices/{subscriptionId}/remove',
  summary: S('Remover este aparelho', 'Remove this device', 'Quitar este dispositivo'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ subscriptionId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await ctx.tx
      .update(pushSubscriptions)
      .set({ status: 'removed', deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'removed_by_owner' })
      .where(and(eq(pushSubscriptions.id, input.subscriptionId), eq(pushSubscriptions.userId, actor.userId), isNull(pushSubscriptions.deletedAt)))
      .returning({ id: pushSubscriptions.id });
    if (r.length === 0) throw new AppError('not_found', { details: { resource: 'device' } });
    return OK;
  },
});

export const testDevice = defineAction({
  ...base,
  id: 'notifications.devices.test',
  method: 'POST',
  path: '/notifications/devices/{subscriptionId}/test',
  summary: S('Enviar notificação de teste', 'Send a test notification', 'Enviar notificación de prueba'),
  audit: 'mutation',
  successStatus: 202,
  rateLimit: { max: 10, windowSeconds: 600, by: 'user' },
  input: z.object({ subscriptionId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [s] = await ctx.tx
      .select()
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.id, input.subscriptionId), eq(pushSubscriptions.userId, actor.userId), eq(pushSubscriptions.status, 'active'), isNull(pushSubscriptions.deletedAt)));
    if (!s) throw new AppError('not_found', { details: { resource: 'device' } });
    await sendTest(ctx, actor.userId, s.id);
    return OK;
  },
});

export const notificationActions = [listNotifications, notificationCount, markRead, markAllRead, getPreferences, updatePreferences, pushConfig, subscribeDevice, listDevices, removeDevice, testDevice];
