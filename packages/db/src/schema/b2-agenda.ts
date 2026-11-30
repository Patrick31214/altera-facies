// Build 2 · Agenda (professionals, rooms, appointments, waitlist) and the Daily Briefing: Drizzle tables (mirror of this module's migrations).
import { boolean, date, integer, pgTable, smallint, text, time, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

/** Migration 0210. The appointment itself is the treatment session (`treatment_sessions`). */
export type ConfirmationStatus = 'unconfirmed' | 'requested' | 'confirmed' | 'declined';
export type ConfirmationVia = 'link' | 'portal' | 'reply' | 'phone' | 'in_person';
export type BookingSource = 'agenda' | 'series' | 'waitlist' | 'portal';
export type SeriesFrequency = 'daily' | 'weekly' | 'monthly';
export type ReminderKind = 'confirmation' | 'reminder';

export const agendaRooms = pgTable('agenda_rooms', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  name: text('name').notNull(),
  color: text('color'),
  sortOrder: integer('sort_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
});

export const agendaProfessionals = pgTable('agenda_professionals', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  userId: uuid('user_id').notNull(),
  color: text('color'),
  defaultRoomId: uuid('default_room_id'),
  slotMinutes: integer('slot_minutes').notNull().default(15),
  active: boolean('active').notNull().default(true),
});

export const agendaWorkingHours = pgTable('agenda_working_hours', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  weekday: smallint('weekday').notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  roomId: uuid('room_id'),
});

export const agendaAvailabilityExceptions = pgTable('agenda_availability_exceptions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  kind: text('kind').$type<'unavailable' | 'available'>().notNull(),
  startsAt: tstz('starts_at').notNull(),
  endsAt: tstz('ends_at').notNull(),
  reason: text('reason'),
});

export const agendaSeries = pgTable('agenda_series', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  roomId: uuid('room_id'),
  procedureId: uuid('procedure_id'),
  frequency: text('frequency').$type<SeriesFrequency>().notNull(),
  intervalCount: smallint('interval_count').notNull().default(1),
  weekdays: smallint('weekdays').array().notNull().default([]),
  localTime: time('local_time').notNull(),
  durationMinutes: integer('duration_minutes').notNull(),
  bufferMinutes: integer('buffer_minutes').notNull().default(0),
  timeZone: text('time_zone').notNull(),
  startsOn: date('starts_on', { mode: 'string' }).notNull(),
  untilOn: date('until_on', { mode: 'string' }),
  occurrenceCount: integer('occurrence_count'),
  splitFromId: uuid('split_from_id'),
});

export const agendaWaitlistEntries = pgTable('agenda_waitlist_entries', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  procedureId: uuid('procedure_id'),
  professionalId: uuid('professional_id'),
  durationMinutes: integer('duration_minutes').notNull(),
  weekdays: smallint('weekdays').array().notNull().default([]),
  windowStart: time('window_start'),
  windowEnd: time('window_end'),
  earliestOn: date('earliest_on', { mode: 'string' }),
  latestOn: date('latest_on', { mode: 'string' }),
  priority: smallint('priority').notNull().default(0),
  notesCiphertext: text('notes_ciphertext'),
  status: text('status').$type<'waiting' | 'booked'>().notNull().default('waiting'),
  bookedSessionId: uuid('booked_session_id'),
  bookedAt: tstz('booked_at'),
  bookedBy: uuid('booked_by'),
});

export const agendaBookings = pgTable('agenda_bookings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  roomId: uuid('room_id'),
  seriesId: uuid('series_id'),
  occurrenceOn: date('occurrence_on', { mode: 'string' }),
  bufferMinutes: integer('buffer_minutes').notNull().default(0),
  source: text('source').$type<BookingSource>().notNull().default('agenda'),
  waitlistEntryId: uuid('waitlist_entry_id'),
  notesCiphertext: text('notes_ciphertext'),
  confirmationStatus: text('confirmation_status').$type<ConfirmationStatus>().notNull().default('unconfirmed'),
  confirmationAt: tstz('confirmation_at'),
  confirmationVia: text('confirmation_via').$type<ConfirmationVia>(),
  checkedInAt: tstz('checked_in_at'),
  checkedInBy: uuid('checked_in_by'),
  cancelledAt: tstz('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  cancellationReason: text('cancellation_reason'),
  cancelledByPatient: boolean('cancelled_by_patient').notNull().default(false),
  noShowAt: tstz('no_show_at'),
  noShowBy: uuid('no_show_by'),
  /** Mirrored from the session by a trigger (the blocked range, buffer included). */
  startsAt: tstz('starts_at').notNull(),
  endsAt: tstz('ends_at').notNull(),
  blocking: boolean('blocking').notNull().default(true),
});

export const agendaReminderRules = pgTable('agenda_reminder_rules', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  kind: text('kind').$type<ReminderKind>().notNull(),
  minutesBefore: integer('minutes_before').notNull(),
  active: boolean('active').notNull().default(true),
});

export const agendaConfirmationRequests = pgTable('agenda_confirmation_requests', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  kind: text('kind').$type<ReminderKind>().notNull(),
  ruleId: uuid('rule_id'),
  requestedBy: uuid('requested_by'),
  tokenHash: bytea('token_hash'),
  channel: text('channel').$type<'whatsapp' | 'email' | 'portal'>(),
  messageId: text('message_id'),
  sentAt: tstz('sent_at').notNull().defaultNow(),
  expiresAt: tstz('expires_at'),
  respondedAt: tstz('responded_at'),
  response: text('response').$type<'confirmed' | 'declined'>(),
  responseVia: text('response_via').$type<'link' | 'portal' | 'reply'>(),
});
