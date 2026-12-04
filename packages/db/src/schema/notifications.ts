import { boolean, integer, jsonb, pgTable, text, time, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

export type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent';
export type NotificationChannel = 'in_app' | 'push' | 'email';

export const notifications = pgTable('notifications', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  userId: uuid('user_id').notNull(),
  category: text('category').notNull(),
  priority: text('priority').$type<NotificationPriority>().notNull().default('normal'),
  title: text('title').notNull(),
  body: text('body'),
  link: text('link').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  topic: text('topic'),
  sourceType: text('source_type'),
  sourceId: text('source_id'),
  readAt: tstz('read_at'),
  seenAt: tstz('seen_at'),
});

export const pushSubscriptions = pgTable('push_subscriptions', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  deviceUuid: uuid('device_uuid').notNull(),
  app: text('app').$type<'web' | 'portal'>().notNull().default('web'),
  endpointCiphertext: text('endpoint_ciphertext').notNull(),
  endpointHash: bytea('endpoint_hash').notNull(),
  p256dhCiphertext: text('p256dh_ciphertext').notNull(),
  authCiphertext: text('auth_ciphertext').notNull(),
  label: text('label').notNull(),
  userAgent: text('user_agent'),
  platform: text('platform'),
  status: text('status').$type<'active' | 'expired' | 'removed'>().notNull().default('active'),
  lastSuccessAt: tstz('last_success_at'),
  lastFailureAt: tstz('last_failure_at'),
  failureCount: integer('failure_count').notNull().default(0),
});

export const notificationPreferences = pgTable('notification_preferences', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  category: text('category').notNull(),
  inApp: boolean('in_app').notNull().default(true),
  push: boolean('push').notNull().default(true),
  email: boolean('email').notNull().default(false),
});

export const notificationSettings = pgTable('notification_settings', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  quietHoursEnabled: boolean('quiet_hours_enabled').notNull().default(false),
  quietStart: time('quiet_start').notNull().default('22:00'),
  quietEnd: time('quiet_end').notNull().default('07:00'),
  timeZone: text('time_zone').notNull().default('America/Sao_Paulo'),
});

export const notificationDeliveries = pgTable('notification_deliveries', {
  ...standardColumns(),
  notificationId: uuid('notification_id').notNull(),
  organizationId: uuid('organization_id'),
  userId: uuid('user_id').notNull(),
  channel: text('channel').$type<NotificationChannel>().notNull(),
  pushSubscriptionId: uuid('push_subscription_id'),
  status: text('status').$type<'pending' | 'deferred' | 'sent' | 'failed' | 'skipped'>().notNull().default('pending'),
  skipReason: text('skip_reason'),
  deferredUntil: tstz('deferred_until'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  sentAt: tstz('sent_at'),
});
