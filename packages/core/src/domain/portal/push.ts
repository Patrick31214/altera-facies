import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, encodeCursor, newId, portalAccounts, portalLinks, portalNotifications, portalPushSubscriptions, withContext, type Tx } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext, Services } from '../../actions/types';
import { aadFor } from '../../crypto/fields';
import { sha256 } from '../../crypto/primitives';
import { AppError } from '../../errors';
import { L, localizedText, type Locale, type LocalizedText } from '../../i18n/index';
import { TransientDeliveryError, defineNotificationCategory, quietUntil, type PushSender, type PushTarget } from '../../platform/notifications';
import { registerPatientNotifier, type PatientPortalEvent } from '../../platform/patient-notifier';
import { OK, S, iso, isoOrNull, okOutput, pageLimit, readCursor, zId, zIso, zPageInput } from '../shared';
import { PORTAL_PERMS } from './permissions';
import { deviceLabel } from './policy';
import { requirePatient } from './sessions';

/**
 * Notifications for patients: the portal's own inbox and Web Push on the devices where the
 * patient turned it on ("Ativar notificações neste celular", followed by an immediate test).
 * Preferences per category and quiet hours; texts are neutral (no clinical content on a lock
 * screen) and every notification opens the exact place in the portal (law 13).
 */
export const PORTAL_PUSH_JOB = 'portal.push_deliver';

export const PORTAL_CATEGORIES = {
  message: defineNotificationCategory({
    key: 'portal.message',
    label: L('Mensagens da clínica', 'Messages from the clinic', 'Mensajes de la clínica'),
    description: L('Quando a clínica escreve para você no portal.', 'When the clinic writes to you in the portal.', 'Cuando la clínica te escribe en el portal.'),
    audience: 'patient',
    defaults: { inApp: true, push: true, email: false },
    pushPrivacy: 'generic',
  }),
  care: defineNotificationCategory({
    key: 'portal.care',
    label: L('Cuidados após o procedimento', 'Aftercare', 'Cuidados después del procedimiento'),
    description: L('As perguntas do seu acompanhamento e as respostas da equipe.', 'Your follow-up questions and the team’s answers.', 'Las preguntas de tu seguimiento y las respuestas del equipo.'),
    audience: 'patient',
    defaults: { inApp: true, push: true, email: false },
    urgent: true,
    pushPrivacy: 'generic',
  }),
  appointment: defineNotificationCategory({
    key: 'portal.appointment',
    label: L('Consultas', 'Appointments', 'Citas'),
    description: L('Confirmações e lembretes das suas consultas.', 'Confirmations and reminders of your appointments.', 'Confirmaciones y recordatorios de tus citas.'),
    audience: 'patient',
    defaults: { inApp: true, push: true, email: false },
    pushPrivacy: 'generic',
  }),
  // Build 2 · Passport and LGPD: someone opened a shared Passport; the clinic answered a privacy request.
  privacy: defineNotificationCategory({
    key: 'portal.privacy',
    label: L('Privacidade e seus dados', 'Privacy and your data', 'Privacidad y tus datos'),
    description: L('Quando alguém abre o seu Passaporte compartilhado e quando a clínica responde aos seus pedidos sobre seus dados.', 'When someone opens your shared Passport and when the clinic answers your requests about your data.', 'Cuando alguien abre tu Pasaporte compartido y cuando la clínica responde tus solicitudes sobre tus datos.'),
    audience: 'patient',
    defaults: { inApp: true, push: true, email: false },
    pushPrivacy: 'generic',
  }),
  plan: defineNotificationCategory({
    key: 'portal.plan',
    label: L('Plano e pagamentos', 'Plan and payments', 'Plan y pagos'),
    description: L(
      'Quando a clínica envia ou atualiza o seu plano, e quando um pagamento é confirmado, recusado ou estornado.',
      'When the clinic sends or updates your plan, and when a payment is confirmed, declined or refunded.',
      'Cuando la clínica envía o actualiza tu plan, y cuando un pago se confirma, rechaza o reembolsa.',
    ),
    audience: 'patient',
    defaults: { inApp: true, push: true, email: false },
    pushPrivacy: 'generic',
  }),
  test: defineNotificationCategory({
    key: 'portal.test',
    label: L('Teste de notificação', 'Test notification', 'Notificación de prueba'),
    description: L('A confirmação enviada quando você ativa as notificações em um aparelho.', 'The confirmation sent when you turn on notifications on a device.', 'La confirmación enviada al activar las notificaciones en un dispositivo.'),
    audience: 'patient',
    defaults: { inApp: false, push: true, email: false },
    required: true,
    pushPrivacy: 'full',
  }),
} as const;

const TITLES: Record<string, LocalizedText> = {
  'portal.message': L('Nova mensagem de {clinic}', 'New message from {clinic}', 'Nuevo mensaje de {clinic}'),
  'portal.care': L('{clinic} quer saber como você está', '{clinic} wants to know how you are', '{clinic} quiere saber cómo estás'),
  'portal.appointment': L('Aviso sobre a sua consulta em {clinic}', 'About your appointment at {clinic}', 'Aviso sobre tu cita en {clinic}'),
  'portal.privacy': L('Aviso de {clinic} sobre os seus dados', 'Notice from {clinic} about your data', 'Aviso de {clinic} sobre tus datos'),
  'portal.plan': L('Novidade no seu plano com {clinic}', 'News about your plan with {clinic}', 'Novedad en tu plan con {clinic}'),
};
/** Where a notification opens when its source gave no exact place (law 13: the section it is about). */
const DEFAULT_LINKS: Record<string, string> = {
  'portal.message': '/mensagens',
  'portal.care': '/cuidados',
  'portal.appointment': '/consultas',
  'portal.privacy': '/privacidade',
  'portal.plan': '/plano',
};
const OPEN_BODY = L('Abra o portal para ver.', 'Open the portal to see it.', 'Abre el portal para verlo.');
const TEST_TITLE = L('Notificações ativadas neste aparelho', 'Notifications are on for this device', 'Notificaciones activadas en este dispositivo');
const TEST_BODY = L('Você vai receber aqui os avisos da sua clínica.', 'You will receive your clinic’s alerts here.', 'Recibirás aquí los avisos de tu clínica.');

const text = (t: LocalizedText, locale: Locale, params: Record<string, string> = {}) => localizedText(t, locale).replace(/\{(\w+)\}/g, (m, k: string) => params[k] ?? m);

/** Which category a portal-only message belongs to. */
export function categoryFor(purpose: PatientPortalEvent['purpose']): string {
  if (purpose === 'care_followup') return PORTAL_CATEGORIES.care.key;
  if (purpose === 'appointment') return PORTAL_CATEGORIES.appointment.key;
  if (purpose === 'passport' || purpose === 'privacy') return PORTAL_CATEGORIES.privacy.key;
  if (purpose === 'beauty_plan') return PORTAL_CATEGORIES.plan.key;
  return PORTAL_CATEGORIES.message.key;
}

type Ctx = Pick<ActionContext, 'tx' | 'afterCommit'> & { services: Services };

/**
 * Creates the patient's notifications (one per portal account linked to the patient record,
 * deduplicated by source) and schedules their push delivery after commit. Account lookups run in
 * the system scope: identity tables are global.
 */
export async function notifyPatientAccount(ctx: Ctx, event: PatientPortalEvent): Promise<string[]> {
  const category = categoryFor(event.purpose);
  const link = event.link && /^\/[^/]/.test(event.link) ? event.link : DEFAULT_LINKS[category]!;
  const rows = await ctx.tx
    .select({ accountId: portalLinks.accountId, locale: portalAccounts.locale, clinicName: clinics.name })
    .from(portalLinks)
    .innerJoin(portalAccounts, eq(portalAccounts.id, portalLinks.accountId))
    .innerJoin(clinics, eq(clinics.id, portalLinks.clinicId))
    .where(and(eq(portalLinks.patientId, event.patientId), eq(portalLinks.organizationId, event.orgId), eq(portalLinks.status, 'active'), isNull(portalLinks.deletedAt), eq(portalAccounts.status, 'active')));
  const ids: string[] = [];
  for (const r of rows) {
    const id = newId();
    const inserted = await ctx.tx
      .insert(portalNotifications)
      .values({
        id,
        accountId: r.accountId!,
        patientId: event.patientId,
        category,
        title: text(TITLES[category]!, r.locale, { clinic: r.clinicName }).slice(0, 200),
        body: text(OPEN_BODY, r.locale),
        link,
        sourceType: event.source.type,
        sourceId: event.source.id,
      })
      .onConflictDoNothing()
      .returning({ id: portalNotifications.id });
    if (inserted[0]) ids.push(inserted[0].id);
  }
  if (ids.length) ctx.afterCommit(async () => {
    for (const id of ids) await ctx.services.jobs.enqueue(PORTAL_PUSH_JOB, { notificationId: id });
  });
  return ids;
}

registerPatientNotifier({ notify: async (ctx, event) => void (await notifyPatientAccount(ctx, event)) });

// ── Delivery (run by the worker) ─────────────────────────────────────────────────────
export interface PortalPushOutcome {
  readonly status: 'sent' | 'skipped' | 'deferred' | 'failed';
  readonly sent: number;
  readonly failed: number;
  readonly reason: string | null;
}

/** Push to every active device of the account, honouring preferences and quiet hours. */
export async function deliverPortalPush(services: Pick<Services, 'db' | 'crypto' | 'now' | 'jobs'>, push: PushSender, notificationId: string): Promise<PortalPushOutcome | null> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [n] = await tx.select().from(portalNotifications).where(and(eq(portalNotifications.id, notificationId), isNull(portalNotifications.deletedAt)));
    if (!n || n.pushStatus === 'sent' || n.pushStatus === 'skipped') return null;
    const [a] = await tx.select().from(portalAccounts).where(eq(portalAccounts.id, n.accountId));
    const subs = await tx.select().from(portalPushSubscriptions).where(and(eq(portalPushSubscriptions.accountId, n.accountId), eq(portalPushSubscriptions.status, 'active'), isNull(portalPushSubscriptions.deletedAt)));
    const [{ unread } = { unread: 0 }] = await tx.select({ unread: sql<number>`count(*)::int` }).from(portalNotifications).where(and(eq(portalNotifications.accountId, n.accountId), isNull(portalNotifications.readAt), isNull(portalNotifications.deletedAt)));
    return { n, a, subs, unread };
  });
  if (!loaded || !loaded.a) return null;
  const { n, a, unread } = loaded;
  const only = n.sourceType === 'push_test' ? n.sourceId?.split(':')[0] : null;
  const subs = only ? loaded.subs.filter((s) => s.id === only) : loaded.subs;
  const setStatus = (status: PortalPushOutcome['status'], deferredUntil: Date | null = null) =>
    withContext(services.db, { scope: 'system' }, (tx) => tx.update(portalNotifications).set({ pushStatus: status, pushDeferredUntil: deferredUntil }).where(eq(portalNotifications.id, n.id)));
  const category = Object.values(PORTAL_CATEGORIES).find((c) => c.key === n.category);
  const enabled = category?.required ? true : (a.pushCategories[n.category] ?? category?.defaults.push ?? true);
  if (!enabled || a.status !== 'active') {
    await setStatus('skipped');
    return { status: 'skipped', sent: 0, failed: 0, reason: 'preference_off' };
  }
  if (subs.length === 0) {
    await setStatus('skipped');
    return { status: 'skipped', sent: 0, failed: 0, reason: 'no_device' };
  }
  const now = services.now();
  const quiet = category?.urgent || category?.required ? null : quietUntil({ enabled: a.quietHoursEnabled, start: a.quietStart, end: a.quietEnd, timeZone: a.timeZone }, now);
  if (quiet) {
    await setStatus('deferred', quiet);
    await services.jobs.enqueue(PORTAL_PUSH_JOB, { notificationId: n.id, after: quiet.toISOString() }, { delayMs: Math.max(0, quiet.getTime() - now.getTime()) });
    return { status: 'deferred', sent: 0, failed: 0, reason: 'quiet_hours' };
  }
  const generic = category?.pushPrivacy !== 'full';
  const payload = JSON.stringify({
    id: n.id,
    title: generic && category ? localizedText(category.label, a.locale) : n.title,
    body: generic ? localizedText(OPEN_BODY, a.locale) : (n.body ?? ''),
    link: n.link,
    category: n.category,
    tag: n.id,
    badge: unread,
    urgent: !!category?.urgent,
  });
  let sent = 0;
  let failed = 0;
  let transient = false;
  for (const s of subs) {
    const target: PushTarget = {
      endpoint: await services.crypto.decrypt(s.endpointCiphertext, aadFor('portal_push_subscriptions', 'endpoint', s.id)),
      keys: {
        p256dh: await services.crypto.decrypt(s.p256dhCiphertext, aadFor('portal_push_subscriptions', 'p256dh', s.id)),
        auth: await services.crypto.decrypt(s.authCiphertext, aadFor('portal_push_subscriptions', 'auth', s.id)),
      },
    };
    const result = await push.send(target, payload, { ttlSeconds: 86_400, urgency: category?.urgent ? 'high' : 'normal' }).catch((e: unknown) => ({ ok: false as const, gone: false, error: (e as Error).message }));
    await withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .update(portalPushSubscriptions)
        .set(result.ok ? { lastSuccessAt: now, failureCount: 0 } : { lastFailureAt: now, failureCount: sql`${portalPushSubscriptions.failureCount} + 1`, ...(result.gone ? { status: 'expired' as const } : {}) })
        .where(eq(portalPushSubscriptions.id, s.id)),
    );
    if (result.ok) sent++;
    else {
      failed++;
      if (!result.gone) transient = true;
    }
  }
  const status = sent > 0 ? 'sent' : 'failed';
  await setStatus(status);
  // Nothing reached the patient and a device may recover: the queue retries with backoff.
  if (status === 'failed' && transient) throw new TransientDeliveryError(`portal push failed for notification ${n.id}`);
  return { status, sent, failed, reason: null };
}

// ── Patient actions ─────────────────────────────────────────────────────────────────
const TAGS = ['portal', 'notifications'];
const base = { tags: TAGS, auth: 'patient', tenant: 'none', permission: PORTAL_PERMS.SELF, ai: 'never' } as const;

export const portalPushConfig = defineAction({
  ...base,
  id: 'portal.push.config',
  method: 'GET',
  path: '/portal/push/config',
  summary: S('Configuração de notificações push', 'Push notification settings', 'Configuración de notificaciones push'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ available: z.boolean(), vapidPublicKey: z.string().nullable() }),
  handler: (ctx) => Promise.resolve({ available: !!ctx.services.config.webPushPublicKey, vapidPublicKey: ctx.services.config.webPushPublicKey ?? null }),
});

const zPushDevice = z.object({ id: zId(), label: z.string(), current: z.boolean(), status: z.enum(['active', 'expired', 'removed']), createdAt: zIso(), lastSuccessAt: zIso().nullable() });
const pushDeviceOut = (ctx: ActionContext, s: typeof portalPushSubscriptions.$inferSelect) => ({
  id: s.id,
  label: s.label,
  current: !!ctx.request.deviceUuid && s.deviceUuid === ctx.request.deviceUuid,
  status: s.status,
  createdAt: iso(s.createdAt),
  lastSuccessAt: isoOrNull(s.lastSuccessAt),
});

async function sendTest(ctx: ActionContext, accountId: string, subscriptionId: string, locale: Locale) {
  const id = newId();
  await ctx.tx.insert(portalNotifications).values({
    id,
    accountId,
    category: PORTAL_CATEGORIES.test.key,
    title: localizedText(TEST_TITLE, locale),
    body: localizedText(TEST_BODY, locale),
    link: '/perfil',
    readAt: ctx.services.now(),
    sourceType: 'push_test',
    sourceId: `${subscriptionId}:${ctx.request.requestId}`,
  });
  ctx.afterCommit(async () => void (await ctx.services.jobs.enqueue(PORTAL_PUSH_JOB, { notificationId: id })));
}

export const portalPushSubscribe = defineAction({
  ...base,
  id: 'portal.push.subscribe',
  method: 'POST',
  path: '/portal/push/devices',
  summary: S('Ativar notificações neste celular', 'Turn on notifications on this phone', 'Activar notificaciones en este celular'),
  audit: 'mutation',
  input: z.object({
    endpoint: z.url().max(2000).refine((u) => u.startsWith('https://'), 'https_required'),
    keys: z.object({ p256dh: z.string().min(40).max(200), auth: z.string().min(8).max(100) }),
    app: z.literal('portal').default('portal'),
  }),
  output: zPushDevice,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const deviceUuid = ctx.request.deviceUuid;
    const endpointHash = sha256(input.endpoint);
    const now = ctx.services.now();
    // One subscription per device; an endpoint moving to another account leaves the previous one.
    const previous = await ctx.tx
      .select({ id: portalPushSubscriptions.id })
      .from(portalPushSubscriptions)
      .where(and(isNull(portalPushSubscriptions.deletedAt), deviceUuid ? sql`((${portalPushSubscriptions.accountId} = ${principal.accountId} and ${portalPushSubscriptions.deviceUuid} = ${deviceUuid}) or ${portalPushSubscriptions.endpointHash} = ${endpointHash})` : eq(portalPushSubscriptions.endpointHash, endpointHash)));
    if (previous.length) {
      await ctx.tx.update(portalPushSubscriptions).set({ status: 'removed', deletedAt: now, deletionReason: 'replaced' }).where(inArray(portalPushSubscriptions.id, previous.map((p) => p.id)));
    }
    const id = newId();
    const crypto = ctx.services.crypto;
    const [row] = await ctx.tx
      .insert(portalPushSubscriptions)
      .values({
        id,
        accountId: principal.accountId,
        deviceUuid,
        endpointCiphertext: crypto.encrypt(input.endpoint, aadFor('portal_push_subscriptions', 'endpoint', id)),
        endpointHash,
        p256dhCiphertext: crypto.encrypt(input.keys.p256dh, aadFor('portal_push_subscriptions', 'p256dh', id)),
        authCiphertext: crypto.encrypt(input.keys.auth, aadFor('portal_push_subscriptions', 'auth', id)),
        label: deviceLabel(ctx.request.userAgent).slice(0, 120),
        userAgent: ctx.request.userAgent?.slice(0, 500) ?? null,
      })
      .returning();
    await ctx.audit({ action: 'portal.push.subscribe', targetType: 'portal_push_subscription', targetId: id, after: { label: row!.label, replaced: previous.length } });
    await sendTest(ctx, principal.accountId, id, principal.locale);
    return pushDeviceOut(ctx, row!);
  },
});

export const portalPushDevices = defineAction({
  ...base,
  id: 'portal.push.devices',
  method: 'GET',
  path: '/portal/push/devices',
  summary: S('Aparelhos com notificações', 'Devices with notifications', 'Dispositivos con notificaciones'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ items: z.array(zPushDevice) }),
  handler: async (ctx) => {
    const principal = requirePatient(ctx);
    const rows = await ctx.tx.select().from(portalPushSubscriptions).where(and(eq(portalPushSubscriptions.accountId, principal.accountId), isNull(portalPushSubscriptions.deletedAt))).orderBy(desc(portalPushSubscriptions.createdAt)).limit(50);
    return { items: rows.map((r) => pushDeviceOut(ctx, r)) };
  },
});

export const portalPushRemove = defineAction({
  ...base,
  id: 'portal.push.remove',
  method: 'POST',
  path: '/portal/push/devices/{subscriptionId}/remove',
  summary: S('Remover este aparelho das notificações', 'Remove this device from notifications', 'Quitar este dispositivo de las notificaciones'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ subscriptionId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const rows = await ctx.tx
      .update(portalPushSubscriptions)
      .set({ status: 'removed', deletedAt: ctx.services.now(), deletionReason: 'removed_by_patient' })
      .where(and(eq(portalPushSubscriptions.id, input.subscriptionId), eq(portalPushSubscriptions.accountId, principal.accountId), isNull(portalPushSubscriptions.deletedAt)))
      .returning({ id: portalPushSubscriptions.id });
    if (rows.length === 0) throw new AppError('not_found', { details: { resource: 'push_subscription' } });
    await ctx.audit({ action: 'portal.push.remove', targetType: 'portal_push_subscription', targetId: input.subscriptionId });
    return OK;
  },
});

const zPrefs = z.object({
  categories: z.array(z.object({ key: z.string(), label: z.string(), description: z.string(), push: z.boolean(), required: z.boolean() })),
  quietHours: z.object({ enabled: z.boolean(), start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) }),
});

async function prefsOut(tx: Tx, accountId: string, locale: Locale): Promise<z.input<typeof zPrefs>> {
  const [a] = await tx.select().from(portalAccounts).where(eq(portalAccounts.id, accountId));
  if (!a) throw new AppError('unauthenticated');
  return {
    categories: Object.values(PORTAL_CATEGORIES)
      .filter((c) => !c.required)
      .map((c) => ({ key: c.key, label: localizedText(c.label, locale), description: localizedText(c.description, locale), push: a.pushCategories[c.key] ?? c.defaults.push, required: false })),
    quietHours: { enabled: a.quietHoursEnabled, start: a.quietStart.slice(0, 5), end: a.quietEnd.slice(0, 5) },
  };
}

export const portalPrefsGet = defineAction({
  ...base,
  id: 'portal.notifications.preferences.get',
  method: 'GET',
  path: '/portal/notifications/preferences',
  summary: S('Minhas preferências de notificação', 'My notification preferences', 'Mis preferencias de notificación'),
  audit: 'none',
  input: z.object({}),
  output: zPrefs,
  handler: async (ctx) => {
    const principal = requirePatient(ctx);
    return prefsOut(ctx.tx, principal.accountId, principal.locale);
  },
});

export const portalPrefsUpdate = defineAction({
  ...base,
  id: 'portal.notifications.preferences.update',
  method: 'PUT',
  path: '/portal/notifications/preferences',
  summary: S('Alterar minhas preferências de notificação', 'Change my notification preferences', 'Cambiar mis preferencias de notificación'),
  audit: 'mutation',
  input: z.object({
    categories: z.record(z.string(), z.boolean()).optional(),
    quietHours: z.object({ enabled: z.boolean(), start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).optional(),
  }),
  output: zPrefs,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const [a] = await ctx.tx.select().from(portalAccounts).where(eq(portalAccounts.id, principal.accountId));
    if (!a) throw new AppError('unauthenticated');
    const categories = { ...a.pushCategories };
    for (const [key, on] of Object.entries(input.categories ?? {})) {
      const c = Object.values(PORTAL_CATEGORIES).find((x) => x.key === key);
      if (!c || c.required) throw new AppError('validation_failed', { details: { fields: { [`categories.${key}`]: 'unknown' } } });
      categories[key] = on;
    }
    const after = { pushCategories: categories, ...(input.quietHours ? { quietHoursEnabled: input.quietHours.enabled, quietStart: input.quietHours.start, quietEnd: input.quietHours.end } : {}) };
    await ctx.tx.update(portalAccounts).set(after).where(eq(portalAccounts.id, a.id));
    await ctx.audit({ action: 'portal.notifications.preferences.update', targetType: 'portal_account', targetId: a.id, before: { pushCategories: a.pushCategories, quietHoursEnabled: a.quietHoursEnabled, quietStart: a.quietStart, quietEnd: a.quietEnd }, after });
    return prefsOut(ctx.tx, a.id, principal.locale);
  },
});

const zNotification = z.object({ id: zId(), category: z.string(), title: z.string(), body: z.string().nullable(), link: z.string(), read: z.boolean(), createdAt: zIso() });

export const portalNotificationsList = defineAction({
  ...base,
  id: 'portal.notifications.list',
  method: 'GET',
  path: '/portal/notifications',
  summary: S('Meus avisos', 'My notifications', 'Mis avisos'),
  audit: 'none',
  input: z.object({ ...zPageInput }),
  output: z.object({ items: z.array(zNotification), nextCursor: z.string().nullable(), unread: z.number().int() }),
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(portalNotifications)
      .where(and(eq(portalNotifications.accountId, principal.accountId), isNull(portalNotifications.deletedAt), sql`${portalNotifications.category} <> 'portal.test'`, cursor ? sql`(${portalNotifications.createdAt}, ${portalNotifications.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
      .orderBy(desc(portalNotifications.createdAt), desc(portalNotifications.id))
      .limit(limit + 1);
    const [{ unread } = { unread: 0 }] = await ctx.tx.select({ unread: sql<number>`count(*)::int` }).from(portalNotifications).where(and(eq(portalNotifications.accountId, principal.accountId), isNull(portalNotifications.readAt), isNull(portalNotifications.deletedAt)));
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((n) => ({ id: n.id, category: n.category, title: n.title, body: n.body, link: n.link, read: !!n.readAt, createdAt: iso(n.createdAt) })),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
      unread,
    };
  },
});

export const portalNotificationsRead = defineAction({
  ...base,
  id: 'portal.notifications.read',
  method: 'POST',
  path: '/portal/notifications/read',
  summary: S('Marcar avisos como lidos', 'Mark notifications as read', 'Marcar avisos como leídos'),
  audit: 'none',
  successStatus: 200,
  input: z.object({ ids: z.array(zId()).max(200).optional() }),
  output: z.object({ ok: z.literal(true), updated: z.number().int() }),
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const rows = await ctx.tx
      .update(portalNotifications)
      .set({ readAt: ctx.services.now() })
      .where(and(eq(portalNotifications.accountId, principal.accountId), isNull(portalNotifications.readAt), input.ids ? inArray(portalNotifications.id, input.ids.length ? input.ids : ['00000000-0000-0000-0000-000000000000']) : undefined))
      .returning({ id: portalNotifications.id });
    return { ok: true as const, updated: rows.length };
  },
});

export const pushActions = [portalPushConfig, portalPushSubscribe, portalPushDevices, portalPushRemove, portalPrefsGet, portalPrefsUpdate, portalNotificationsList, portalNotificationsRead];
