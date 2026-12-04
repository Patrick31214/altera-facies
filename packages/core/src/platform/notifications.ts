import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  newId,
  notificationDeliveries,
  notificationPreferences,
  notifications,
  notificationSettings,
  pushSubscriptions,
  users,
  withContext,
  type NotificationPriority,
  type Tx,
} from '@af/db';
import { L, registerMessages, type Locale, type LocalizedText } from '../i18n/index';
import type { Services } from '../actions/types';
import { userChannel } from './realtime';
import { aadFor } from '../crypto/fields';
import { emailAad } from '../auth/users';

// ── Category registry (other builds add their own categories) ─────────────────────────
export interface NotificationCategory {
  /** `module.event`, e.g. `care.red_flag`. */
  readonly key: string;
  readonly label: LocalizedText;
  readonly description: LocalizedText;
  readonly audience: 'staff' | 'patient' | 'platform';
  readonly defaults: { readonly inApp: boolean; readonly push: boolean; readonly email: boolean };
  /** In-app delivery cannot be switched off (security notices, clinical red flags). */
  readonly required?: boolean;
  /** Bypasses quiet hours (clinical red flags, emergencies). */
  readonly urgent?: boolean;
  /**
   * 'generic' keeps details off lock screens: the push shows only the category label and a
   * neutral text; the app shows the details after sign-in (health data, LGPD).
   */
  readonly pushPrivacy: 'full' | 'generic';
}

const CATEGORIES = new Map<string, NotificationCategory>();

export function defineNotificationCategory(category: NotificationCategory): NotificationCategory {
  if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(category.key)) throw new Error(`invalid notification category ${category.key}`);
  if (CATEGORIES.has(category.key)) throw new Error(`notification category ${category.key} defined twice`);
  CATEGORIES.set(category.key, category);
  registerMessages({ [`notifications.category.${category.key}`]: category.label, [`notifications.category.${category.key}.description`]: category.description });
  return category;
}

export function notificationCategory(key: string): NotificationCategory | undefined {
  return CATEGORIES.get(key);
}

export function notificationCategories(audience?: NotificationCategory['audience']): NotificationCategory[] {
  return [...CATEGORIES.values()].filter((c) => !audience || c.audience === audience).sort((a, b) => a.key.localeCompare(b.key));
}

/** The immediate test sent right after "Ativar notificações neste celular". */
export const TEST_CATEGORY = defineNotificationCategory({
  key: 'platform.test',
  label: L('Teste de notificação', 'Test notification', 'Notificación de prueba'),
  description: L('A confirmação enviada quando você ativa as notificações em um aparelho.', 'The confirmation sent when you turn on notifications on a device.', 'La confirmación enviada al activar las notificaciones en un dispositivo.'),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  required: true,
  pushPrivacy: 'full',
});

export const AI_PROPOSAL_CATEGORY = defineNotificationCategory({
  key: 'ai.proposal_pending',
  label: L('Propostas da IA para confirmar', 'AI proposals to confirm', 'Propuestas de la IA por confirmar'),
  description: L('Quando a IA prepara algo que precisa da sua confirmação.', 'When the AI prepares something that needs your confirmation.', 'Cuando la IA prepara algo que necesita tu confirmación.'),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

registerMessages({
  'notifications.generic_body': L('Abra o app para ver os detalhes.', 'Open the app to see the details.', 'Abre la app para ver los detalles.'),
});

// ── Creating notifications ────────────────────────────────────────────────────────────
type Text = LocalizedText | string;
const pick = (text: Text, locale: Locale) => (typeof text === 'string' ? text : text[locale]);
const fill = (s: string, params: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));

export interface NotifyInput {
  readonly userIds: readonly string[];
  readonly category: string;
  readonly orgId: string | null;
  readonly clinicId?: string | null;
  readonly title: Text;
  readonly body?: Text | null;
  readonly params?: Record<string, string | number>;
  /** The exact place (law 13), e.g. `/pacientes/<id>?secao=alergias`. */
  readonly link: string;
  readonly priority?: NotificationPriority;
  readonly data?: Record<string, unknown>;
  readonly topic?: string | null;
  /** Dedupe: the same source never notifies the same person twice for the same category. */
  readonly source?: { readonly type: string; readonly id: string } | null;
}

export interface NotifyContext {
  readonly tx: Tx;
  readonly services: Pick<Services, 'jobs' | 'realtime'>;
  readonly afterCommit: (fn: () => Promise<void>) => void;
}

export const DELIVER_JOB = 'notifications.deliver';

/**
 * Creates inbox notifications in the caller's transaction (one per recipient, in their own
 * language) and, after commit, publishes them in realtime and enqueues push/e-mail delivery.
 */
export async function notify(ctx: NotifyContext, input: NotifyInput): Promise<string[]> {
  const category = CATEGORIES.get(input.category);
  if (!category) throw new Error(`unknown notification category ${input.category}`);
  if (!/^\/[^/]/.test(input.link)) throw new Error(`notification link must be an app path: ${input.link}`);
  const recipients = [...new Set(input.userIds)];
  if (recipients.length === 0) return [];
  const people = await ctx.tx.select({ id: users.id, locale: users.locale }).from(users).where(inArray(users.id, recipients));
  const params = input.params ?? {};
  const rows = people.map((p) => ({
    id: newId(),
    organizationId: input.orgId,
    clinicId: input.clinicId ?? null,
    userId: p.id,
    category: input.category,
    priority: input.priority ?? (category.urgent ? ('urgent' as const) : ('normal' as const)),
    title: fill(pick(input.title, p.locale), params).slice(0, 200),
    body: input.body ? fill(pick(input.body, p.locale), params).slice(0, 2000) : null,
    link: input.link,
    data: input.data ?? {},
    topic: input.topic ?? null,
    sourceType: input.source?.type ?? null,
    sourceId: input.source?.id ?? null,
  }));
  const inserted = await ctx.tx
    .insert(notifications)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: notifications.id, userId: notifications.userId, title: notifications.title, link: notifications.link, category: notifications.category, priority: notifications.priority, createdAt: notifications.createdAt });
  ctx.afterCommit(async () => {
    for (const n of inserted) {
      await ctx.services.realtime.publish(userChannel(n.userId), {
        type: 'notification.created',
        data: { id: n.id, title: n.title, link: n.link, category: n.category, priority: n.priority, createdAt: n.createdAt.toISOString() },
      });
      await ctx.services.jobs.enqueue(DELIVER_JOB, { notificationId: n.id, channel: 'all' });
    }
  });
  return inserted.map((n) => n.id);
}

// ── Preferences and quiet hours ───────────────────────────────────────────────────────
export interface EffectivePreference {
  readonly category: string;
  readonly inApp: boolean;
  readonly push: boolean;
  readonly email: boolean;
}

export function effectivePreference(category: NotificationCategory, stored: { inApp: boolean; push: boolean; email: boolean } | undefined): EffectivePreference {
  const base = stored ?? category.defaults;
  return { category: category.key, inApp: category.required ? true : base.inApp, push: base.push, email: base.email };
}

export interface QuietHours {
  readonly enabled: boolean;
  /** 'HH:MM' or 'HH:MM:SS' local times; the window may cross midnight. */
  readonly start: string;
  readonly end: string;
  readonly timeZone: string;
}

const minutesOf = (hhmm: string) => {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

/** When quiet hours are on now, the instant they end; otherwise null. */
export function quietUntil(q: QuietHours, now: Date): Date | null {
  if (!q.enabled) return null;
  const start = minutesOf(q.start);
  const end = minutesOf(q.end);
  if (start === end) return null;
  const cur = localMinutes(now, q.timeZone);
  const inside = start < end ? cur >= start && cur < end : cur >= start || cur < end;
  if (!inside) return null;
  const wait = (end - cur + 1440) % 1440;
  const until = new Date(now.getTime() + wait * 60_000);
  until.setUTCSeconds(0, 0);
  return until;
}

// ── Delivery (run by the worker) ──────────────────────────────────────────────────────
export interface PushTarget {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

export type PushResult = { readonly ok: true } | { readonly ok: false; readonly gone: boolean; readonly error: string };

/** Web Push (VAPID) sender: `WebPushSender` in @af/platform, a fake in tests. */
export interface PushSender {
  send(target: PushTarget, payload: string, opts: { readonly ttlSeconds: number; readonly urgency: 'very-low' | 'low' | 'normal' | 'high'; readonly topic?: string }): Promise<PushResult>;
}

export interface DeliveryOutcome {
  readonly push: { sent: number; failed: number; deferredUntil: Date | null; skipped: string | null };
  readonly email: { sent: boolean; deferredUntil: Date | null; skipped: string | null };
}

export class TransientDeliveryError extends Error {}

const pushUrgency = (p: NotificationPriority) => (p === 'urgent' ? 'high' : p === 'high' ? 'normal' : p === 'low' ? 'low' : 'normal');

/**
 * Delivers one notification on push and e-mail according to the recipient's preferences and
 * quiet hours. Idempotent: deliveries already sent are never repeated (safe under retries).
 * Throws TransientDeliveryError when something should be retried.
 */
export async function deliverNotification(
  services: Pick<Services, 'db' | 'crypto' | 'mailer' | 'config' | 'now' | 'jobs'>,
  push: PushSender,
  notificationId: string,
  channel: 'all' | 'push' | 'email' = 'all',
): Promise<DeliveryOutcome | null> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [n] = await tx.select().from(notifications).where(and(eq(notifications.id, notificationId), isNull(notifications.deletedAt)));
    if (!n) return null;
    const [user] = await tx.select({ id: users.id, emailCiphertext: users.emailCiphertext, locale: users.locale, timeZone: users.timeZone, status: users.status }).from(users).where(eq(users.id, n.userId));
    const [pref] = await tx.select().from(notificationPreferences).where(and(eq(notificationPreferences.userId, n.userId), eq(notificationPreferences.category, n.category), isNull(notificationPreferences.deletedAt)));
    const [settings] = await tx.select().from(notificationSettings).where(and(eq(notificationSettings.userId, n.userId), isNull(notificationSettings.deletedAt)));
    const subs = await tx.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.userId, n.userId), eq(pushSubscriptions.status, 'active'), isNull(pushSubscriptions.deletedAt)));
    const done = await tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.notificationId, n.id));
    const [{ unread } = { unread: 0 }] = await tx
      .select({ unread: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, n.userId), isNull(notifications.readAt), isNull(notifications.deletedAt)));
    return { n, user, pref, settings, subs, done, unread };
  });
  if (!loaded || !loaded.user) return null;
  const { n, user, pref, settings, done, unread } = loaded;
  // A device test goes only to that device.
  const only = typeof n.data.onlySubscriptionId === 'string' ? n.data.onlySubscriptionId : null;
  const subs = only ? loaded.subs.filter((s) => s.id === only) : loaded.subs;
  const category = CATEGORIES.get(n.category);
  if (!category) return null;
  const effective = effectivePreference(category, pref);
  const now = services.now();
  const quiet =
    category.urgent || n.priority === 'urgent'
      ? null
      : quietUntil({ enabled: settings?.quietHoursEnabled ?? false, start: settings?.quietStart ?? '22:00', end: settings?.quietEnd ?? '07:00', timeZone: settings?.timeZone ?? user.timeZone }, now);
  const outcome: DeliveryOutcome = {
    push: { sent: 0, failed: 0, deferredUntil: null, skipped: null },
    email: { sent: false, deferredUntil: null, skipped: null },
  };
  const sentKey = (ch: string, sub: string | null) => done.some((d) => d.channel === ch && d.pushSubscriptionId === sub && (d.status === 'sent' || d.status === 'skipped'));
  const record = (values: { channel: 'push' | 'email'; pushSubscriptionId: string | null; status: 'sent' | 'failed' | 'skipped' | 'deferred'; skipReason?: string | null; lastError?: string | null; deferredUntil?: Date | null }) =>
    withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .insert(notificationDeliveries)
        .values({ id: newId(), notificationId: n.id, organizationId: n.organizationId, userId: n.userId, attempts: 1, sentAt: values.status === 'sent' ? services.now() : null, ...values })
        .onConflictDoUpdate({
          target: [notificationDeliveries.notificationId, notificationDeliveries.channel, notificationDeliveries.pushSubscriptionId],
          targetWhere: sql`deleted_at is null`,
          set: {
            status: values.status,
            skipReason: values.skipReason ?? null,
            lastError: values.lastError ?? null,
            deferredUntil: values.deferredUntil ?? null,
            attempts: sql`${notificationDeliveries.attempts} + 1`,
            sentAt: values.status === 'sent' ? services.now() : null,
          },
        }),
    );

  let transient = false;
  let deferred: Date | null = null;
  // Push
  if (channel !== 'email') {
    if (!effective.push) outcome.push.skipped = 'preference_off';
    else if (subs.length === 0) outcome.push.skipped = 'no_device';
    else if (quiet) {
      outcome.push.deferredUntil = quiet;
      deferred = quiet;
      for (const s of subs) if (!sentKey('push', s.id)) await record({ channel: 'push', pushSubscriptionId: s.id, status: 'deferred', deferredUntil: quiet });
    } else {
      const generic = category.pushPrivacy === 'generic';
      const payload = JSON.stringify({
        id: n.id,
        title: generic ? category.label[user.locale] : n.title,
        body: generic ? genericBody(user.locale) : (n.body ?? ''),
        link: n.link,
        category: n.category,
        tag: n.topic ?? n.id,
        badge: unread,
        urgent: n.priority === 'urgent',
      });
      for (const s of subs) {
        if (sentKey('push', s.id)) continue;
        const target: PushTarget = {
          endpoint: await services.crypto.decrypt(s.endpointCiphertext, aadFor('push_subscriptions', 'endpoint', s.id)),
          keys: {
            p256dh: await services.crypto.decrypt(s.p256dhCiphertext, aadFor('push_subscriptions', 'p256dh', s.id)),
            auth: await services.crypto.decrypt(s.authCiphertext, aadFor('push_subscriptions', 'auth', s.id)),
          },
        };
        let result: PushResult;
        try {
          result = await push.send(target, payload, { ttlSeconds: n.priority === 'urgent' ? 3600 : 86_400, urgency: pushUrgency(n.priority), ...(n.topic ? { topic: n.topic.slice(0, 32).replace(/[^A-Za-z0-9_-]/g, '_') } : {}) });
        } catch (error) {
          result = { ok: false, gone: false, error: (error as Error).message };
        }
        if (result.ok) {
          outcome.push.sent++;
          await record({ channel: 'push', pushSubscriptionId: s.id, status: 'sent' });
          await withContext(services.db, { scope: 'system' }, (tx) => tx.update(pushSubscriptions).set({ lastSuccessAt: services.now(), failureCount: 0 }).where(eq(pushSubscriptions.id, s.id)));
        } else {
          outcome.push.failed++;
          await record({ channel: 'push', pushSubscriptionId: s.id, status: result.gone ? 'skipped' : 'failed', skipReason: result.gone ? 'subscription_gone' : null, lastError: result.error.slice(0, 500) });
          await withContext(services.db, { scope: 'system' }, (tx) =>
            tx
              .update(pushSubscriptions)
              .set({ lastFailureAt: services.now(), failureCount: sql`${pushSubscriptions.failureCount} + 1`, ...(result.gone ? { status: 'expired' as const } : {}) })
              .where(eq(pushSubscriptions.id, s.id)),
          );
          if (!result.gone) transient = true;
        }
      }
    }
  }
  // E-mail
  if (channel !== 'push') {
    if (!effective.email) outcome.email.skipped = 'preference_off';
    else if (user.status !== 'active') outcome.email.skipped = 'user_inactive';
    else if (sentKey('email', null)) outcome.email.skipped = 'already_sent';
    else if (quiet) {
      outcome.email.deferredUntil = quiet;
      deferred = quiet;
      await record({ channel: 'email', pushSubscriptionId: null, status: 'deferred', deferredUntil: quiet });
    } else {
      const to = await services.crypto.decrypt(user.emailCiphertext, emailAad(user.id)).catch(() => null);
      if (!to) outcome.email.skipped = 'no_email';
      else {
        const link = new URL(n.link, services.config.appUrl).toString();
        const generic = category.pushPrivacy === 'generic';
        const text = `${generic ? genericBody(user.locale) : (n.body ?? n.title)}\n\n${link}`;
        await services.mailer.send({ to, subject: generic ? category.label[user.locale] : n.title, text, kind: 'notification' });
        await record({ channel: 'email', pushSubscriptionId: null, status: 'sent' });
        outcome.email.sent = true;
      }
    }
  }
  if (deferred) {
    const ch = outcome.push.deferredUntil && outcome.email.deferredUntil ? 'all' : outcome.push.deferredUntil ? 'push' : 'email';
    await services.jobs.enqueue(DELIVER_JOB, { notificationId: n.id, channel: ch, after: deferred.toISOString() }, { delayMs: Math.max(0, deferred.getTime() - now.getTime()) });
  }
  if (transient) throw new TransientDeliveryError(`push delivery failed for notification ${n.id}`);
  return outcome;
}

const GENERIC: Record<Locale, string> = {
  'pt-BR': 'Abra o app para ver os detalhes.',
  en: 'Open the app to see the details.',
  es: 'Abre la app para ver los detalles.',
};
const genericBody = (locale: Locale) => GENERIC[locale];
