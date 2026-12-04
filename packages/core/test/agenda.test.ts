import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { executeAction, proposalEffects, registerPatientMessenger, registry, UserPermissions, type ActionContext, type PatientMessage } from '../src/index';
import { agendaReach, canOnAppointment, reachCovers, reachFilter, requireOnAppointment } from '../src/domain/agenda/access';
import { dispatchAppointmentReminders } from '../src/domain/agenda/confirmations';
import { occurrences } from '../src/domain/agenda/recurrence';
import { addDays, addMonthsClamped, dayRange, daysBetween, formatTime, isRealDate, isTimeZone, localParts, offsetMinutes, weekdayOf, zonedToUtc } from '../src/domain/agenda/time';
import { agendaBookings } from '@af/db';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, request, type Harness, type Session } from './harness';

let h: Harness;
let c: ClinicFixture;
let ny: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let mgr: Session;
let fin: Session;
const sent: PatientMessage[] = [];

const SP = 'America/Sao_Paulo';
const NY = 'America/New_York';
const localDay = (offset: number, tz = SP) => localParts(new Date(Date.now() + offset * 86_400_000), tz).date;
const at = (date: string, time: string, tz = SP) => zonedToUtc(date, time, tz).toISOString();

type Appt = {
  id: string;
  status: string;
  startsAt: string;
  endsAt: string;
  version: string;
  patient: { id: string; displayName: string; firstVisit: boolean; noShowCount: number };
  professional: { id: string } | null;
  room: { id: string } | null;
  confirmation: { status: string; via: string | null };
  series: { id: string; occurrenceOn: string | null } | null;
  late: boolean;
  cancellationReason: string | null;
  checkedInAt: string | null;
};
type Conflict = { kind: string; appointmentId: string | null };

async function conflictsOf(p: Promise<unknown>): Promise<Conflict[]> {
  const e = await expectCode(p, 'schedule_conflict');
  return (e.details as { conflicts: Conflict[] }).conflicts;
}

let tomorrow: string;
let confirmationRule: string;
const patients: Record<string, string> = {};
let room1: string;
let room2: string;
let proProfile: string;
let pro2Profile: string;

async function patient(fixture: ClinicFixture, name: string, consent = false): Promise<string> {
  const p = await call<{ id: string }>(h, 'patients.create', { fullName: name, contacts: [{ kind: 'phone', value: '+55 11 98888-7777', isPrimary: true, whatsapp: true }] }, { session: fixture.owner, tenant: fixture.tenant });
  if (consent) await call(h, 'consents.record', { patientId: p.id, purpose: 'messaging', textVersion: '2026-11' }, { session: fixture.owner, tenant: fixture.tenant });
  return p.id;
}

const book = (s: Session, input: Record<string, unknown>, fixture: ClinicFixture = c) => call<Appt>(h, 'agenda.appointments.book', input, { session: s, tenant: fixture.tenant });

beforeAll(async () => {
  h = await createHarness('agenda');
  c = await clinicFixture(h, { clinics: ['Centro', 'Sul'] });
  ny = await clinicFixture(h, { founder: c.founder, name: 'Clínica Manhattan' });
  await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update clinics set time_zone = ${NY} where id = ${ny.clinicId}`));
  pro = await c.member('professional', 'pro@agenda.test', 'Dra. Paula');
  pro2 = await c.member('professional', 'pro2@agenda.test', 'Dr. Rafael');
  rec = await c.member('reception', 'rec@agenda.test', 'Rita');
  mgr = await c.member('unit_manager', 'mgr@agenda.test', 'Carla');
  fin = await c.member('finance', 'fin@agenda.test', 'Fábio');
  registerPatientMessenger({
    send: (_ctx, m) => {
      sent.push(m);
      return Promise.resolve({ channel: 'whatsapp', messageId: `wamid.${sent.length}`, status: 'queued' });
    },
  });
  // Reminder rules need a recent re-authentication (they spend money): before any clock moves.
  await expectCode(call(h, 'agenda.reminder_rules.create', { kind: 'confirmation', minutesBefore: 1440 }, { session: rec, tenant: c.tenant }), 'permission_denied');
  // A fresh sign-in counts as the re-authentication; it expires after the step-up window.
  confirmationRule = (await call<{ id: string }>(h, 'agenda.reminder_rules.create', { kind: 'confirmation', minutesBefore: 1440 }, { session: mgr, tenant: c.tenant })).id;
  await call(h, 'agenda.reminder_rules.create', { kind: 'reminder', minutesBefore: 120 }, { session: mgr, tenant: c.tenant });
  await call(h, 'agenda.reminder_rules.update', { ruleId: confirmationRule, active: false }, { session: mgr, tenant: c.tenant });
  await call(h, 'agenda.reminder_rules.update', { ruleId: confirmationRule, active: true }, { session: mgr, tenant: c.tenant });
  tomorrow = localDay(1);
  for (const [k, name, consent] of [
    ['ana', 'Ana Souza', true],
    ['bia', 'Beatriz Lima', false],
    ['cris', 'Cristina Melo', true],
    ['dora', 'Dora Nunes', false],
    ['eva', 'Eva Prado', true],
  ] as const) {
    patients[k] = await patient(c, name, consent);
  }
});
afterAll(() => h.close());

describe('time zone and recurrence helpers', () => {
  it('converts local wall time to instants across DST gaps and overlaps', () => {
    expect(isTimeZone(NY)).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(zonedToUtc('2027-03-07', '09:00', NY).toISOString()).toBe('2027-03-07T14:00:00.000Z');
    expect(zonedToUtc('2027-03-14', '09:00', NY).toISOString()).toBe('2027-03-14T13:00:00.000Z');
    // 02:30 does not exist on 14 Mar 2027 in New York: it moves forward to 03:30 EDT.
    expect(zonedToUtc('2027-03-14', '02:30', NY).toISOString()).toBe('2027-03-14T07:30:00.000Z');
    // 01:30 happens twice on 7 Nov 2027: the first one (EDT).
    expect(zonedToUtc('2027-11-07', '01:30', NY).toISOString()).toBe('2027-11-07T05:30:00.000Z');
    expect(zonedToUtc('2026-12-01', '09:00', SP).toISOString()).toBe('2026-12-01T12:00:00.000Z');
    const [s, e] = dayRange('2027-03-14', NY);
    expect((e.getTime() - s.getTime()) / 3_600_000).toBe(23);
    const [s2, e2] = dayRange('2027-11-07', NY);
    expect((e2.getTime() - s2.getTime()) / 3_600_000).toBe(25);
    expect(localParts(new Date('2027-03-14T13:00:00Z'), NY)).toEqual({ date: '2027-03-14', time: '09:00', weekday: 0, minutes: 540 });
    expect(offsetMinutes(Date.parse('2027-07-01T12:00:00Z'), NY)).toBe(-240);
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(weekdayOf('2027-03-14')).toBe(0);
    expect(daysBetween('2027-03-07', '2027-03-21')).toBe(14);
    expect(addMonthsClamped('2027-01-31', 1, 31)).toBe('2027-02-28');
    expect(formatTime(545)).toBe('09:05');
    expect(isRealDate('2027-02-30')).toBe(false);
    expect(isRealDate('2028-02-29')).toBe(true);
  });

  it('generates daily, weekly and monthly occurrences with count and until', () => {
    expect(occurrences({ frequency: 'daily', interval: 2, weekdays: [], startsOn: '2027-01-01', until: '2027-01-07', count: null })).toEqual(['2027-01-01', '2027-01-03', '2027-01-05', '2027-01-07']);
    expect(occurrences({ frequency: 'weekly', interval: 1, weekdays: [2, 4], startsOn: '2027-01-05', until: null, count: 4 })).toEqual(['2027-01-05', '2027-01-07', '2027-01-12', '2027-01-14']);
    // The start date's weekday when none are given; weekdays before the start are skipped.
    expect(occurrences({ frequency: 'weekly', interval: 2, weekdays: [], startsOn: '2027-01-06', until: null, count: 3 })).toEqual(['2027-01-06', '2027-01-20', '2027-02-03']);
    expect(occurrences({ frequency: 'weekly', interval: 1, weekdays: [1, 5], startsOn: '2027-01-06', until: null, count: 2 })).toEqual(['2027-01-08', '2027-01-11']);
    expect(occurrences({ frequency: 'monthly', interval: 1, weekdays: [], startsOn: '2027-01-31', until: null, count: 3 })).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    expect(occurrences({ frequency: 'monthly', interval: 3, weekdays: [], startsOn: '2027-01-15', until: '2027-08-01', count: null })).toEqual(['2027-01-15', '2027-04-15', '2027-07-15']);
    expect(occurrences({ frequency: 'daily', interval: 1, weekdays: [], startsOn: '2027-01-01', until: null, count: 500 })).toHaveLength(200);
  });
});

describe('resources: rooms, professionals, working hours', () => {
  it('lets managers set up rooms and professionals; reception cannot', async () => {
    room1 = (await call<{ id: string }>(h, 'agenda.rooms.create', { name: 'Sala 1', color: '#7F6BE6' }, { session: mgr, tenant: c.tenant })).id;
    room2 = (await call<{ id: string }>(h, 'agenda.rooms.create', { name: 'Sala 2' }, { session: c.owner, tenant: c.tenant })).id;
    await expectCode(call(h, 'agenda.rooms.create', { name: 'Sala 3' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'agenda.rooms.create', { name: 'sala 1' }, { session: mgr, tenant: c.tenant }), 'already_exists');
    const staff = await call<{ items: { userId: string; attending: boolean }[] }>(h, 'agenda.staff.list', { clinicId: c.clinicId }, { session: mgr, tenant: c.tenant });
    expect(staff.items.map((s) => s.userId)).toEqual(expect.arrayContaining([pro.userId, pro2.userId, rec.userId]));
    const allDays = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '08:00', end: '18:00', roomId: null }));
    proProfile = (await call<{ id: string }>(h, 'agenda.professionals.add', { userId: pro.userId, color: '#2FAE98', defaultRoomId: room1 }, { session: mgr, tenant: c.tenant })).id;
    pro2Profile = (await call<{ id: string }>(h, 'agenda.professionals.add', { userId: pro2.userId }, { session: mgr, tenant: c.tenant })).id;
    await expectCode(call(h, 'agenda.professionals.add', { userId: pro.userId }, { session: mgr, tenant: c.tenant }), 'already_exists');
    await expectCode(call(h, 'agenda.professionals.add', { userId: ny.owner.userId }, { session: mgr, tenant: c.tenant }), 'validation_failed');
    await call(h, 'agenda.professionals.hours', { profileId: proProfile, intervals: allDays }, { session: mgr, tenant: c.tenant });
    const res = await call<{ professionals: { id: string; workingHours: unknown[] }[] }>(
      h,
      'agenda.professionals.hours',
      { profileId: pro2Profile, intervals: allDays },
      { session: mgr, tenant: c.tenant },
    );
    expect(res).toBeTruthy();
    await expectCode(call(h, 'agenda.professionals.hours', { profileId: pro2Profile, intervals: [{ weekday: 1, start: '08:00', end: '12:00', roomId: null }, { weekday: 1, start: '11:00', end: '13:00', roomId: null }] }, { session: mgr, tenant: c.tenant }), 'validation_failed');
    const resources = await call<{ timeZone: string; professionals: { id: string; userId: string; workingHours: unknown[] }[]; rooms: { id: string }[] }>(h, 'agenda.resources.get', { clinicId: c.clinicId }, { session: rec, tenant: c.tenant });
    expect(resources.timeZone).toBe(SP);
    expect(resources.professionals.find((p) => p.id === proProfile)?.workingHours).toHaveLength(7);
    expect(resources.rooms.map((r) => r.id)).toEqual([room1, room2]);
    // Archive and restore are soft.
    await call(h, 'agenda.rooms.archive', { roomId: room2, reason: 'reforma' }, { session: mgr, tenant: c.tenant });
    expect((await call<{ rooms: unknown[] }>(h, 'agenda.resources.get', { clinicId: c.clinicId }, { session: rec, tenant: c.tenant })).rooms).toHaveLength(1);
    await call(h, 'agenda.rooms.restore', { roomId: room2 }, { session: mgr, tenant: c.tenant });
    await call(h, 'agenda.rooms.update', { roomId: room2, color: '#1F9B84' }, { session: mgr, tenant: c.tenant });
  });
});

describe('booking and conflicts (server-side)', () => {
  let first: Appt;
  it('books in the clinic time zone and reports professional, room and patient overlaps', async () => {
    first = await book(rec, { patientId: patients.ana, professionalId: pro.userId, startsAt: at(tomorrow, '10:00'), durationMinutes: 30 });
    expect(first).toMatchObject({ status: 'scheduled', room: { id: room1 }, confirmation: { status: 'unconfirmed' }, patient: { firstVisit: true, noShowCount: 0 } });
    expect(new Date(first.endsAt).getTime() - new Date(first.startsAt).getTime()).toBe(30 * 60_000);
    // Same professional, overlapping.
    expect((await conflictsOf(book(rec, { patientId: patients.bia, professionalId: pro.userId, roomId: room2, startsAt: at(tomorrow, '10:15') }))).map((x) => x.kind)).toEqual(['professional']);
    // Same room with another professional.
    const roomConflict = await conflictsOf(book(rec, { patientId: patients.bia, professionalId: pro2.userId, roomId: room1, startsAt: at(tomorrow, '10:15') }));
    expect(roomConflict).toEqual([expect.objectContaining({ kind: 'room', appointmentId: first.id })]);
    // Same patient elsewhere.
    expect((await conflictsOf(book(rec, { patientId: patients.ana, professionalId: pro2.userId, roomId: room2, startsAt: at(tomorrow, '10:00') }))).map((x) => x.kind)).toEqual(['patient']);
    // Back-to-back is fine.
    const next = await book(rec, { patientId: patients.bia, professionalId: pro.userId, startsAt: at(tomorrow, '10:30'), durationMinutes: 30 });
    expect(next.room?.id).toBe(room1);
    // Outside working hours needs an explicit decision.
    expect((await conflictsOf(book(rec, { patientId: patients.cris, professionalId: pro2.userId, roomId: room2, startsAt: at(tomorrow, '19:00') }))).map((x) => x.kind)).toEqual(['outside_hours']);
    const late = await book(rec, { patientId: patients.cris, professionalId: pro2.userId, roomId: room2, startsAt: at(tomorrow, '19:00'), allowOutsideHours: true });
    await call(h, 'agenda.appointments.cancel', { appointmentId: late.id, reason: 'teste de horário' }, { session: rec, tenant: c.tenant });
    // Time off blocks.
    const off = await call<{ id: string }>(h, 'agenda.exceptions.create', { profileId: pro2Profile, kind: 'unavailable', startsAt: at(tomorrow, '14:00'), endsAt: at(tomorrow, '16:00'), reason: 'congresso' }, { session: rec, tenant: c.tenant });
    expect((await conflictsOf(book(rec, { patientId: patients.cris, professionalId: pro2.userId, startsAt: at(tomorrow, '15:00') }))).map((x) => x.kind)).toEqual(['unavailable']);
    const slots = await call<{ items: { startsAt: string }[] }>(h, 'agenda.slots.find', { clinicId: c.clinicId, professionalId: pro2.userId, from: tomorrow, days: 1, durationMinutes: 60 }, { session: rec, tenant: c.tenant });
    expect(slots.items.length).toBeGreaterThan(0);
    expect(slots.items.some((s) => s.startsAt >= at(tomorrow, '13:01') && s.startsAt < at(tomorrow, '16:00'))).toBe(false);
    await call(h, 'agenda.exceptions.remove', { exceptionId: off.id, reason: 'congresso cancelado' }, { session: rec, tenant: c.tenant });
    await call(h, 'agenda.exceptions.restore', { exceptionId: off.id }, { session: rec, tenant: c.tenant });
    const exc = await call<{ items: unknown[] }>(h, 'agenda.exceptions.list', { clinicId: c.clinicId, from: tomorrow, to: tomorrow }, { session: rec, tenant: c.tenant });
    expect(exc.items).toHaveLength(1);
    // Not in the past, not with a professional who does not attend here.
    await expectCode(book(rec, { patientId: patients.cris, professionalId: pro2.userId, startsAt: at(localDay(-1), '10:00'), allowOutsideHours: true }), 'validation_failed');
    await expectCode(book(rec, { patientId: patients.cris, professionalId: rec.userId, startsAt: at(tomorrow, '10:00') }), 'validation_failed');
  });

  it('drag to reschedule: conflicts checked, stale versions refused, confirmation reset', async () => {
    await call(h, 'agenda.confirmations.record', { appointmentId: first.id, status: 'confirmed', via: 'phone' }, { session: rec, tenant: c.tenant });
    await expectCode(call(h, 'agenda.appointments.reschedule', { appointmentId: first.id, startsAt: at(tomorrow, '10:30') }, { session: rec, tenant: c.tenant }), 'schedule_conflict');
    const moved = await call<Appt>(h, 'agenda.appointments.reschedule', { appointmentId: first.id, startsAt: at(tomorrow, '11:00'), expectedVersion: first.version }, { session: rec, tenant: c.tenant }).catch(async (e: unknown) => {
      // The confirmation above changed the version: an offline edit made before it is a conflict.
      expect((e as { code: string }).code).toBe('conflict');
      const fresh = await call<Appt>(h, 'agenda.appointments.get', { appointmentId: first.id }, { session: rec, tenant: c.tenant });
      return call<Appt>(h, 'agenda.appointments.reschedule', { appointmentId: first.id, startsAt: at(tomorrow, '11:00'), expectedVersion: fresh.version }, { session: rec, tenant: c.tenant });
    });
    expect(moved.startsAt).toBe(at(tomorrow, '11:00'));
    expect(moved.confirmation.status).toBe('unconfirmed');
    // Moving to another room/professional is one call too.
    const swapped = await call<Appt>(h, 'agenda.appointments.reschedule', { appointmentId: first.id, startsAt: at(tomorrow, '11:00'), professionalId: pro2.userId, roomId: room2 }, { session: rec, tenant: c.tenant });
    expect(swapped).toMatchObject({ professional: { id: pro2.userId }, room: { id: room2 } });
    first = await call<Appt>(h, 'agenda.appointments.reschedule', { appointmentId: first.id, startsAt: at(tomorrow, '11:00'), professionalId: pro.userId, roomId: room1 }, { session: rec, tenant: c.tenant });
    expect(h.realtime.published.some((p) => p.channel === `clinic:${c.orgId}:${c.clinicId}:agenda` && p.event.data.appointmentId === first.id)).toBe(true);
    expect(h.realtime.published.some((p) => p.channel === `user:${pro.userId}` && p.event.type === 'appointment.changed')).toBe(true);
  });

  it('cancels with a reason (soft) and restores when the slot is still free', async () => {
    const cancelled = await call<Appt>(h, 'agenda.appointments.cancel', { appointmentId: first.id, reason: 'paciente viajou', byPatient: true }, { session: rec, tenant: c.tenant });
    expect(cancelled).toMatchObject({ status: 'cancelled', cancellationReason: 'paciente viajou' });
    await expectCode(call(h, 'agenda.appointments.cancel', { appointmentId: first.id, reason: 'de novo' }, { session: rec, tenant: c.tenant }), 'invalid_state');
    const taker = await book(rec, { patientId: patients.dora, professionalId: pro.userId, startsAt: at(tomorrow, '11:00') });
    await expectCode(call(h, 'agenda.appointments.restore', { appointmentId: first.id }, { session: rec, tenant: c.tenant }), 'schedule_conflict');
    await call(h, 'agenda.appointments.cancel', { appointmentId: taker.id, reason: 'liberar horário' }, { session: rec, tenant: c.tenant });
    const restored = await call<Appt>(h, 'agenda.appointments.restore', { appointmentId: first.id }, { session: rec, tenant: c.tenant });
    expect(restored).toMatchObject({ status: 'scheduled', cancellationReason: null });
    const list = await call<{ items: Appt[] }>(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: tomorrow, to: tomorrow }, { session: rec, tenant: c.tenant });
    expect(list.items.map((a) => a.id)).toContain(first.id);
    expect(list.items.every((a) => a.status !== 'cancelled')).toBe(true);
    const withCancelled = await call<{ items: Appt[] }>(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: tomorrow, to: tomorrow, includeCancelled: true }, { session: rec, tenant: c.tenant });
    expect(withCancelled.items.length).toBeGreaterThan(list.items.length);
    const month = await call<{ days: { date: string; total: number; cancelled: number }[] }>(h, 'agenda.month', { clinicId: c.clinicId, month: tomorrow.slice(0, 7) }, { session: rec, tenant: c.tenant });
    expect(month.days.find((d) => d.date === tomorrow)).toMatchObject({ total: 2, cancelled: 2 });
    await expectCode(call(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: tomorrow, to: addDays(tomorrow, 8) }, { session: rec, tenant: c.tenant }), 'validation_failed');
  });

  it('check-in, late and no-show with history and counts per patient', async () => {
    const soon = await book(rec, { patientId: patients.eva, professionalId: pro2.userId, startsAt: new Date(Date.now() + h.services.now().getTime() - Date.now() + 5 * 60_000).toISOString(), allowOutsideHours: true });
    await expectCode(call(h, 'agenda.appointments.no_show', { appointmentId: soon.id }, { session: rec, tenant: c.tenant }), 'validation_failed');
    h.advance(21 * 60_000);
    const late = await call<Appt>(h, 'agenda.appointments.get', { appointmentId: soon.id }, { session: rec, tenant: c.tenant });
    expect(late.late).toBe(true);
    const noShow = await call<Appt>(h, 'agenda.appointments.no_show', { appointmentId: soon.id }, { session: rec, tenant: c.tenant });
    expect(noShow.status).toBe('no_show');
    const undone = await call<Appt>(h, 'agenda.appointments.no_show', { appointmentId: soon.id, undo: true }, { session: rec, tenant: c.tenant });
    expect(undone.status).toBe('scheduled');
    const arrived = await call<Appt>(h, 'agenda.appointments.check_in', { appointmentId: soon.id }, { session: rec, tenant: c.tenant });
    expect(arrived.checkedInAt).not.toBeNull();
    expect(arrived.late).toBe(false);
    await call(h, 'agenda.appointments.check_in', { appointmentId: soon.id, arrived: false }, { session: rec, tenant: c.tenant });
    await call(h, 'agenda.appointments.no_show', { appointmentId: soon.id }, { session: rec, tenant: c.tenant });
    const history = await call<{ noShows: number; items: Appt[] }>(h, 'agenda.patients.attendance', { patientId: patients.eva }, { session: rec, tenant: c.tenant });
    expect(history.noShows).toBe(1);
    expect(history.items[0]?.id).toBe(soon.id);
    const detail = await call<{ attendance: { noShows: number }; patient: { noShowCount: number }; notes: string | null }>(h, 'agenda.appointments.notes', { appointmentId: soon.id, notes: 'ligar para remarcar' }, { session: rec, tenant: c.tenant });
    expect(detail).toMatchObject({ attendance: { noShows: 1 }, patient: { noShowCount: 1 }, notes: 'ligar para remarcar' });
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: string }>(sql`select notes_ciphertext n from agenda_bookings where session_id = ${soon.id}`));
    expect(raw.rows[0]?.n).not.toContain('ligar');
    // Audit trail: who did what, with before/after.
    const audit = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ action: string; before: unknown; after: unknown }>(sql`select action, before, after from audit_events where target_id = ${soon.id} order by occurred_at`));
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['agenda.appointments.book', 'agenda.appointments.no_show', 'agenda.appointments.check_in']));
  });

  it('keeps the iPhone sessions contract for agenda appointments', async () => {
    const day = await call<{ items: Record<string, unknown>[] }>(h, 'agenda.sessions.list', { clinicId: c.clinicId, date: tomorrow }, { session: pro, tenant: c.tenant });
    const one = day.items.find((s) => s.id === first.id)!;
    expect(Object.keys(one).sort()).toEqual(['appointmentId', 'checklist', 'clinicId', 'completedAt', 'endsAt', 'id', 'number', 'patient', 'procedureId', 'procedureSummary', 'professionalId', 'professionalName', 'startedAt', 'startsAt', 'status'].sort());
    expect(one.startsAt).toBe(at(tomorrow, '11:00'));
  });
});

describe('permissions and own scope', () => {
  let paulas: Appt;
  let rafaels: Appt;
  beforeAll(async () => {
    const d = localDay(2);
    paulas = await book(pro, { patientId: patients.cris, professionalId: pro.userId, startsAt: at(d, '09:00') });
    rafaels = await book(rec, { patientId: patients.dora, professionalId: pro2.userId, startsAt: at(d, '09:00') });
  });

  it('a professional with an own grant sees and handles only their own appointments', async () => {
    const d = localDay(2);
    const mine = await call<{ items: Appt[] }>(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: d, to: d }, { session: pro, tenant: c.tenant });
    expect(mine.items.map((a) => a.id)).toEqual([paulas.id]);
    const all = await call<{ items: Appt[] }>(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: d, to: d }, { session: rec, tenant: c.tenant });
    expect(all.items.map((a) => a.id).sort()).toEqual([paulas.id, rafaels.id].sort());
    await expectCode(call(h, 'agenda.appointments.get', { appointmentId: rafaels.id }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await expectCode(book(pro, { patientId: patients.bia, professionalId: pro2.userId, startsAt: at(d, '11:00') }), 'permission_denied');
    await expectCode(call(h, 'agenda.appointments.cancel', { appointmentId: rafaels.id, reason: 'não é meu' }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'agenda.slots.find', { clinicId: c.clinicId, professionalId: pro2.userId, from: d }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'agenda.exceptions.create', { profileId: pro2Profile, kind: 'unavailable', startsAt: at(d, '12:00'), endsAt: at(d, '13:00') }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await call(h, 'agenda.exceptions.create', { profileId: proProfile, kind: 'unavailable', startsAt: at(d, '12:00'), endsAt: at(d, '13:00'), reason: 'almoço' }, { session: pro, tenant: c.tenant });
    const month = await call<{ days: { total: number }[] }>(h, 'agenda.month', { clinicId: c.clinicId, month: d.slice(0, 7) }, { session: pro, tenant: c.tenant });
    expect(month.days.reduce((n, x) => n + x.total, 0)).toBeGreaterThanOrEqual(1);
    // Finance has no agenda access; other organizations never see it.
    await expectCode(call(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: d, to: d }, { session: fin, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'agenda.appointments.get', { appointmentId: paulas.id }, { session: ny.owner, tenant: ny.tenant }), 'not_found');
    await expectCode(call(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: d, to: d }, { session: rec, tenant: { orgId: c.orgId, clinicId: c.clinicIds[1]! } }), 'permission_denied');
    await expectCode(call(h, 'agenda.appointments.list', { clinicId: c.clinicId, from: d, to: d }, { session: c.owner, tenant: { orgId: c.orgId, clinicId: c.clinicIds[1]! } }), 'tenant_invalid');
  });

  it('scope helpers: wide, own, denied (unit)', async () => {
    const ORG = '01900000-0000-7000-8000-00000000000a';
    const C1 = '01900000-0000-7000-8000-0000000000c1';
    const C2 = '01900000-0000-7000-8000-0000000000c2';
    const ME = '01900000-0000-7000-8000-0000000000e1';
    const YOU = '01900000-0000-7000-8000-0000000000e2';
    const g = (key: string, scopeType: 'organization' | 'clinic' | 'own', clinicId: string | null = null) => ({ id: `${key}:${scopeType}:${clinicId ?? ''}`, key, scopeType, orgId: ORG, clinicId, expiresAt: null });
    const ctxOf = (grants: ReturnType<typeof g>[], actor: string | null = ME) => ({ perms: new UserPermissions(ME, false, grants), tenant: { orgId: ORG, clinicId: C1 }, actor: actor ? { userId: actor } : null }) as unknown as ActionContext;
    const k = 'agenda.appointment.read';
    expect(agendaReach(ctxOf([g(k, 'clinic', C1)]), k, C1)).toEqual({ wide: true, userId: ME });
    expect(agendaReach(ctxOf([g(k, 'organization')]), k, C2)).toEqual({ wide: true, userId: ME });
    expect(agendaReach(ctxOf([g(k, 'own')]), k, C1)).toEqual({ wide: false, userId: ME });
    expect(() => agendaReach(ctxOf([g(k, 'clinic', C2)]), k, C1)).toThrow('permission_denied');
    expect(() => agendaReach(ctxOf([]), k, C1)).toThrow('permission_denied');
    expect(() => agendaReach(ctxOf([g(k, 'own')], null), k, C1)).toThrow('unauthenticated');
    expect(canOnAppointment(ctxOf([g(k, 'own')]), k, { clinicId: C1, professionalId: ME })).toBe(true);
    expect(canOnAppointment(ctxOf([g(k, 'own')]), k, { clinicId: C1, professionalId: YOU })).toBe(false);
    expect(canOnAppointment(ctxOf([g(k, 'own')]), k, { clinicId: C1, professionalId: null })).toBe(false);
    expect(() => requireOnAppointment(ctxOf([g(k, 'own')]), k, { clinicId: C1, professionalId: YOU })).toThrow('permission_denied');
    expect(() => requireOnAppointment(ctxOf([g(k, 'clinic', C1)]), k, { clinicId: C1, professionalId: YOU })).not.toThrow();
    const { treatmentSessions } = await import('@af/db');
    expect(reachFilter({ wide: true, userId: ME }, treatmentSessions.professionalId)).toBeUndefined();
    expect(reachFilter({ wide: false, userId: ME }, treatmentSessions.professionalId)).toBeDefined();
    expect(reachCovers({ wide: true, userId: ME }, YOU)).toBe(true);
    expect(reachCovers({ wide: false, userId: ME }, ME)).toBe(true);
    expect(reachCovers({ wide: false, userId: ME }, YOU)).toBe(false);
    expect(reachCovers({ wide: false, userId: ME }, null)).toBe(false);
  });

  it('exposes reads to the AI and mutations only as proposals a person confirms', async () => {
    for (const id of ['agenda.appointments.list', 'agenda.appointments.get', 'agenda.slots.find', 'agenda.waitlist.matches', 'briefing.daily', 'agenda.resources.get']) expect(registry.get(id)?.ai).toBe('read');
    for (const id of ['agenda.appointments.book', 'agenda.appointments.reschedule', 'agenda.appointments.cancel', 'agenda.series.create', 'agenda.waitlist.book', 'agenda.confirmations.request']) expect(registry.get(id)?.ai).toBe('propose');
    for (const id of ['agenda.confirmation_link.respond', 'agenda.portal.respond', 'agenda.appointments.notes']) expect(registry.get(id)?.ai).toBe('never');
    const d = localDay(2);
    const p = await call<{ id: string; status: string; effects: string[] }>(h, 'ai.proposal.create', { actionId: 'agenda.appointments.reschedule', input: { appointmentId: rafaels.id, startsAt: at(d, '10:00') }, rationale: 'Paciente pediu para remarcar para as 10h' }, { session: rec, tenant: c.tenant });
    expect(p.status).toBe('pending');
    expect(proposalEffects('agenda.appointments.reschedule', { startsAt: at(d, '10:00') }, 'pt-BR')[0]).toContain('Consulta remarcada para');
    // Nothing moved until a person confirms.
    expect((await call<Appt>(h, 'agenda.appointments.get', { appointmentId: rafaels.id }, { session: rec, tenant: c.tenant })).startsAt).toBe(at(d, '09:00'));
    const done = await call<{ status: string }>(h, 'ai.proposal.confirm', { proposalId: p.id }, { session: rec, tenant: c.tenant });
    expect(done.status).toBe('executed');
    expect((await call<Appt>(h, 'agenda.appointments.get', { appointmentId: rafaels.id }, { session: rec, tenant: c.tenant })).startsAt).toBe(at(d, '10:00'));
  });
});

describe('recurring series (DST-correct, edit this/following/all)', () => {
  let owner: Session;
  let p1: string;
  let p2: string;
  type SeriesOut = { series: { id: string; until: string | null; splitFromId: string | null }; created: Appt[]; skipped: { date: string }[] };
  beforeAll(async () => {
    owner = ny.owner;
    await call(h, 'agenda.professionals.add', { userId: owner.userId }, { session: owner, tenant: ny.tenant });
    p1 = await patient(ny, 'Mary Jones');
    p2 = await patient(ny, 'John Smith');
  });

  it('keeps 09:00 local across the DST change and reports per-date conflicts', async () => {
    await book(owner, { patientId: p2, professionalId: owner.userId, startsAt: at('2027-03-14', '09:00', NY), durationMinutes: 30 }, ny);
    const input = { patientId: p1, professionalId: owner.userId, startsOn: '2027-03-07', localTime: '09:00', durationMinutes: 45, frequency: 'weekly', weekdays: [0], count: 4 };
    const e = await expectCode(call(h, 'agenda.series.create', input, { session: owner, tenant: ny.tenant }), 'schedule_conflict');
    expect((e.details as { occurrences: { date: string }[] }).occurrences.map((o) => o.date)).toEqual(['2027-03-14']);
    const s = await call<SeriesOut>(h, 'agenda.series.create', { ...input, skipConflicts: true }, { session: owner, tenant: ny.tenant });
    expect(s.skipped.map((x) => x.date)).toEqual(['2027-03-14']);
    expect(s.created.map((a) => a.startsAt)).toEqual(['2027-03-07T14:00:00.000Z', '2027-03-21T13:00:00.000Z', '2027-03-28T13:00:00.000Z']);
    expect(s.created.every((a) => localParts(new Date(a.startsAt), NY).time === '09:00')).toBe(true);
    const day = await call<{ items: Appt[]; timeZone: string }>(h, 'agenda.appointments.list', { clinicId: ny.clinicId, from: '2027-03-14', to: '2027-03-14' }, { session: owner, tenant: ny.tenant });
    expect(day.timeZone).toBe(NY);
    expect(day.items).toHaveLength(1);
    // Fall back: 01:30 on the ambiguous day is its first occurrence.
    const daily = await call<SeriesOut>(h, 'agenda.series.create', { patientId: p2, professionalId: owner.userId, startsOn: '2027-11-06', localTime: '01:30', durationMinutes: 30, frequency: 'daily', until: '2027-11-08' }, { session: owner, tenant: ny.tenant });
    expect(daily.created.map((a) => a.startsAt)).toEqual(['2027-11-06T05:30:00.000Z', '2027-11-07T05:30:00.000Z', '2027-11-08T06:30:00.000Z']);
    await expectCode(call(h, 'agenda.series.create', { ...input, count: 2, until: '2027-04-01' }, { session: owner, tenant: ny.tenant }), 'validation_failed');
  });

  it('moves this and the following (split), all, and cancels the following', async () => {
    const list = async () => (await call<{ items: Appt[] }>(h, 'agenda.appointments.list', { clinicId: ny.clinicId, from: '2027-03-21', to: '2027-03-27' }, { session: owner, tenant: ny.tenant })).items.concat((await call<{ items: Appt[] }>(h, 'agenda.appointments.list', { clinicId: ny.clinicId, from: '2027-03-28', to: '2027-03-28' }, { session: owner, tenant: ny.tenant })).items).filter((a) => a.patient.id === p1);
    const [third, fourth] = await list();
    const origSeries = third!.series!.id;
    const moved = await call<Appt>(h, 'agenda.appointments.reschedule', { appointmentId: third!.id, startsAt: at('2027-03-21', '10:00', NY), applyTo: 'following' }, { session: owner, tenant: ny.tenant });
    expect(localParts(new Date(moved.startsAt), NY).time).toBe('10:00');
    const after = await list();
    expect(after.map((a) => localParts(new Date(a.startsAt), NY).time)).toEqual(['10:00', '10:00']);
    expect(after[0]!.series!.id).not.toBe(origSeries);
    const split = await call<{ series: { splitFromId: string | null; localTime: string }; occurrences: Appt[] }>(h, 'agenda.series.get', { seriesId: after[0]!.series!.id }, { session: owner, tenant: ny.tenant });
    expect(split.series).toMatchObject({ splitFromId: origSeries, localTime: '10:00' });
    const orig = await call<{ series: { until: string | null }; occurrences: Appt[] }>(h, 'agenda.series.get', { seriesId: origSeries }, { session: owner, tenant: ny.tenant });
    expect(orig.series.until).toBe('2027-03-20');
    // "All" on the original series moves its remaining occurrence one day later.
    const firstOcc = orig.occurrences.find((o) => o.status === 'scheduled')!;
    const allMoved = await call<Appt>(h, 'agenda.appointments.reschedule', { appointmentId: firstOcc.id, startsAt: at('2027-03-08', '11:00', NY), applyTo: 'all' }, { session: owner, tenant: ny.tenant });
    expect(allMoved.startsAt).toBe(zonedToUtc('2027-03-08', '11:00', NY).toISOString());
    expect(allMoved.series?.occurrenceOn).toBe('2027-03-08');
    // A move that conflicts anywhere changes nothing.
    await expectCode(call(h, 'agenda.appointments.reschedule', { appointmentId: after[0]!.id, startsAt: at('2027-03-14', '09:00', NY), applyTo: 'following' }, { session: owner, tenant: ny.tenant }), 'schedule_conflict');
    expect((await list()).map((a) => a.startsAt)).toEqual(after.map((a) => a.startsAt));
    const cancelled = await call<Appt>(h, 'agenda.appointments.cancel', { appointmentId: after[0]!.id, reason: 'tratamento encerrado', applyTo: 'following' }, { session: owner, tenant: ny.tenant });
    expect(cancelled.status).toBe('cancelled');
    expect((await call<Appt>(h, 'agenda.appointments.get', { appointmentId: fourth!.id }, { session: owner, tenant: ny.tenant })).status).toBe('cancelled');
  });
});

describe('waitlist: freed slots propose matches, a person books', () => {
  it('matches preferences, notifies managers and books on confirmation', async () => {
    const d = localDay(3);
    const appt = await book(rec, { patientId: patients.ana, professionalId: pro.userId, startsAt: at(d, '10:00'), durationMinutes: 30 });
    const fit = await call<{ id: string }>(h, 'agenda.waitlist.add', { patientId: patients.bia, professionalId: pro.userId, durationMinutes: 30, windowStart: '08:00', windowEnd: '12:00', priority: 1, notes: 'prefere manhã' }, { session: rec, tenant: c.tenant });
    await call(h, 'agenda.waitlist.add', { patientId: patients.cris, durationMinutes: 30, windowStart: '14:00', windowEnd: '16:00' }, { session: rec, tenant: c.tenant });
    await call(h, 'agenda.waitlist.add', { patientId: patients.dora, durationMinutes: 60 }, { session: rec, tenant: c.tenant });
    await expectCode(call(h, 'agenda.waitlist.add', { patientId: patients.dora, windowStart: '12:00', windowEnd: '10:00' }, { session: rec, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'agenda.waitlist.add', { patientId: patients.dora }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await call(h, 'agenda.appointments.cancel', { appointmentId: appt.id, reason: 'paciente pediu' }, { session: rec, tenant: c.tenant });
    const matches = await call<{ items: { id: string; patient: { id: string }; notes: string | null }[] }>(h, 'agenda.waitlist.matches', { clinicId: c.clinicId, appointmentId: appt.id }, { session: rec, tenant: c.tenant });
    expect(matches.items.map((m) => m.patient.id)).toEqual([patients.bia]);
    expect(matches.items[0]?.notes).toBe('prefere manhã');
    const notes = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ user_id: string; link: string }>(sql`select user_id, link from notifications where category = 'agenda.waitlist_match'`));
    expect(notes.rows.map((r) => r.user_id)).toEqual(expect.arrayContaining([mgr.userId, c.owner.userId]));
    expect(notes.rows.map((r) => r.user_id)).not.toContain(rec.userId);
    expect(notes.rows[0]?.link).toBe(`/agenda/lista-de-espera?vaga=${appt.id}`);
    const booked = await call<Appt>(h, 'agenda.waitlist.book', { entryId: fit.id, professionalId: pro.userId, startsAt: at(d, '10:00') }, { session: rec, tenant: c.tenant });
    expect(booked.patient.id).toBe(patients.bia);
    const waiting = await call<{ items: { id: string }[] }>(h, 'agenda.waitlist.list', { clinicId: c.clinicId }, { session: rec, tenant: c.tenant });
    expect(waiting.items.map((w) => w.id)).not.toContain(fit.id);
    const done = await call<{ items: { id: string; bookedAppointmentId: string }[] }>(h, 'agenda.waitlist.list', { clinicId: c.clinicId, status: 'booked' }, { session: rec, tenant: c.tenant });
    expect(done.items[0]).toMatchObject({ id: fit.id, bookedAppointmentId: booked.id });
    await expectCode(call(h, 'agenda.waitlist.book', { entryId: fit.id, professionalId: pro.userId, startsAt: at(d, '11:00') }, { session: rec, tenant: c.tenant }), 'invalid_state');
    const removed = await call<{ removed: boolean }>(h, 'agenda.waitlist.remove', { entryId: waiting.items[0]!.id, reason: 'desistiu' }, { session: rec, tenant: c.tenant });
    expect(removed.removed).toBe(true);
    await call(h, 'agenda.waitlist.restore', { entryId: waiting.items[0]!.id }, { session: rec, tenant: c.tenant });
    await call(h, 'agenda.waitlist.update', { entryId: waiting.items[0]!.id, priority: 2 }, { session: rec, tenant: c.tenant });
  });
});

describe('confirmations: only a person or a configured rule sends; the patient answers', () => {
  let appt: Appt;
  let token: string;
  it('asks for consent, sends through the messenger, and records the patient answer by link', async () => {
    const d = localDay(4);
    const noConsent = await book(rec, { patientId: patients.dora, professionalId: pro.userId, startsAt: at(d, '09:00') });
    await expectCode(call(h, 'agenda.confirmations.request', { appointmentId: noConsent.id }, { session: rec, tenant: c.tenant }), 'consent_required');
    appt = await book(rec, { patientId: patients.cris, professionalId: pro.userId, startsAt: at(d, '10:00') });
    const before = sent.length;
    const requested = await call<Appt>(h, 'agenda.confirmations.request', { appointmentId: appt.id }, { session: rec, tenant: c.tenant });
    expect(requested.confirmation.status).toBe('requested');
    expect(sent).toHaveLength(before + 1);
    const msg = sent[sent.length - 1]!;
    expect(msg).toMatchObject({ purpose: 'appointment', patientId: patients.cris, actorUserId: rec.userId, template: { key: 'appointment_confirmation' } });
    token = /confirmacao\/([A-Za-z0-9_-]{43})/.exec(msg.text)![1]!;
    expect(msg.text).toContain('Cristina');
    const run = (id: string, input: unknown) => executeAction(registry.get(id)!, input, { services: h.services, actor: null, tenant: { orgId: null, clinicId: null }, request: request(), locale: 'pt-BR' });
    const view = (await run('agenda.confirmation_link.view', { token })).output as { status: string; patientFirstName: string; clinicName: string };
    expect(view).toMatchObject({ status: 'open', patientFirstName: 'Cristina' });
    await expectCode(run('agenda.confirmation_link.view', { token: 'x'.repeat(43) }), 'not_found');
    const declined = (await run('agenda.confirmation_link.respond', { token, response: 'declined' })).output as { status: string };
    expect(declined.status).toBe('declined');
    const notified = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ user_id: string; link: string }>(sql`select user_id, link from notifications where category = 'agenda.patient_response'`));
    expect(notified.rows.map((r) => r.user_id)).toEqual(expect.arrayContaining([pro.userId, rec.userId]));
    expect(notified.rows[0]?.link).toBe(`/agenda/consultas/${appt.id}`);
    // The appointment is never cancelled by itself.
    expect((await call<Appt>(h, 'agenda.appointments.get', { appointmentId: appt.id }, { session: rec, tenant: c.tenant })).status).toBe('scheduled');
    const confirmed = (await run('agenda.confirmation_link.respond', { token, response: 'confirmed' })).output as { status: string };
    expect(confirmed.status).toBe('confirmed');
    expect((await call<Appt>(h, 'agenda.appointments.get', { appointmentId: appt.id }, { session: rec, tenant: c.tenant })).confirmation).toMatchObject({ status: 'confirmed', via: 'link' });
  });

  it('the patient portal lists and answers the patient’s own appointments only', async () => {
    const patient = { accountId: crypto.randomUUID(), sessionId: crypto.randomUUID(), patients: [{ orgId: c.orgId, patientId: patients.cris! }], locale: 'pt-BR' as const };
    const run = (id: string, input: unknown) => executeAction(registry.get(id)!, input, { services: h.services, actor: null, tenant: { orgId: null, clinicId: null }, request: request(), locale: 'pt-BR', patient });
    const mine = (await run('agenda.portal.appointments', { patientId: patients.cris })).output as { items: { id: string; confirmation: string }[] };
    expect(mine.items.map((i) => i.id)).toContain(appt.id);
    const r = (await run('agenda.portal.respond', { appointmentId: appt.id, patientId: patients.cris, response: 'declined' })).output as { confirmation: string };
    expect(r.confirmation).toBe('declined');
    await expectCode(run('agenda.portal.appointments', { patientId: patients.ana }), 'not_found');
  });

  it('reminder rules are configured by a person (step-up) and the dispatcher sends once', async () => {
    const rule = { id: confirmationRule };
    const startsAt = new Date(h.services.now().getTime() + 3 * 3_600_000);
    startsAt.setUTCSeconds(0, 0);
    const a = await book(rec, { patientId: patients.ana, professionalId: pro2.userId, startsAt: startsAt.toISOString(), allowOutsideHours: true });
    const n0 = sent.length;
    const r1 = await dispatchAppointmentReminders(h.services);
    const mineSent = sent.slice(n0).filter((m) => m.source.type === 'agenda_confirmation_request');
    expect(r1.sent).toBeGreaterThanOrEqual(1);
    expect(mineSent.some((m) => m.patientId === patients.ana && m.actorUserId === null)).toBe(true);
    // Patients without messaging consent are never messaged automatically.
    expect(sent.slice(n0).some((m) => m.patientId === patients.dora)).toBe(false);
    const n1 = sent.length;
    expect((await dispatchAppointmentReminders(h.services)).sent).toBe(0);
    expect(sent.length).toBe(n1);
    h.advance(65 * 60_000);
    const r3 = await dispatchAppointmentReminders(h.services);
    expect(sent.slice(n1).some((m) => m.patientId === patients.ana && m.template?.key === 'appointment_reminder')).toBe(true);
    expect(r3.sent).toBeGreaterThanOrEqual(1);
    const detail = await call<{ messages: { kind: string; automatic: boolean }[] }>(h, 'agenda.appointments.get', { appointmentId: a.id }, { session: rec, tenant: c.tenant });
    expect(detail.messages.map((m) => [m.kind, m.automatic])).toEqual(expect.arrayContaining([['confirmation', true], ['reminder', true]]));
    // Changing rules later needs a new re-authentication.
    await expectCode(call(h, 'agenda.reminder_rules.update', { ruleId: rule.id, active: false }, { session: mgr, tenant: c.tenant }), 'step_up_required');
    const rules = await call<{ items: { id: string; active: boolean; kind: string }[] }>(h, 'agenda.reminder_rules.list', { clinicId: c.clinicId }, { session: rec, tenant: c.tenant });
    expect(rules.items.find((r) => r.id === rule.id)?.active).toBe(true);
    expect(rules.items.map((r) => r.kind).sort()).toEqual(['confirmation', 'reminder']);
  });
});

describe('Daily Briefing', () => {
  it('merges the sources the person may read, by severity then source order', async () => {
    // A past session with an unsigned draft record (clinical source).
    const past = await call<{ id: string }>(h, 'sessions.create', { patientId: patients.eva, professionalId: pro.userId, startsAt: new Date(Date.now() - 3 * 86_400_000).toISOString() }, { session: pro, tenant: c.tenant });
    await call(h, 'sessions.status', { sessionId: past.id, status: 'in_progress' }, { session: pro, tenant: c.tenant });
    await call(h, 'records.create', { sessionId: past.id, transcript: 'Avaliação.', applications: [], intercurrences: [], unparsedFragments: [], warnings: [] }, { session: pro, tenant: c.tenant });
    // The harness clock may have moved forward in earlier tests: "today" is the clinic's day on that clock.
    const today = localParts(h.services.now(), SP).date;
    const ownerView = await call<{ date: string; items: { source: string; kind: string; severity: string; href: string }[]; sources: { key: string; failed: boolean }[] }>(h, 'briefing.daily', { clinicId: c.clinicId }, { session: c.owner, tenant: c.tenant });
    expect(ownerView.date).toBe(today);
    expect(ownerView.sources.map((s) => s.key)).toEqual(expect.arrayContaining(['agenda', 'clinical']));
    expect(ownerView.sources.every((s) => !s.failed)).toBe(true);
    const ranks = ownerView.items.map((i) => ({ urgent: 0, attention: 1, info: 2 })[i.severity as 'urgent']);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(ownerView.items.some((i) => i.kind === 'clinical.unsigned_record' && i.href.startsWith(`/pacientes/${patients.eva}?secao=prontuario`))).toBe(true);
    expect(ownerView.items.some((i) => i.kind === 'agenda.no_show_follow_up')).toBe(true);
    // Tomorrow's view: today's appointments list and the unconfirmed count.
    const tomorrowView = await call<{ items: { kind: string; params: Record<string, string | number>; href: string }[] }>(h, 'briefing.daily', { clinicId: c.clinicId, date: tomorrow }, { session: rec, tenant: c.tenant });
    const appts = tomorrowView.items.filter((i) => i.kind === 'agenda.appointment');
    expect(appts.length).toBeGreaterThan(0);
    expect(appts[0]!.href).toMatch(/^\/agenda\/consultas\//);
    expect(tomorrowView.items.find((i) => i.kind === 'agenda.unconfirmed_today')?.href).toBe(`/agenda?dia=${tomorrow}&filtro=nao-confirmadas`);
    // Own scope: the professional's briefing only has their own appointments.
    const proView = await call<{ items: { kind: string; params: Record<string, string | number> }[] }>(h, 'briefing.daily', { clinicId: c.clinicId, date: tomorrow }, { session: pro, tenant: c.tenant });
    expect(proView.items.filter((i) => i.kind === 'agenda.appointment').every((i) => i.params.professional === 'Dra. Paula')).toBe(true);
    // Finance may open the home page but sees no agenda or clinical items.
    const finView = await call<{ items: unknown[]; sources: unknown[] }>(h, 'briefing.daily', { clinicId: c.clinicId }, { session: fin, tenant: c.tenant });
    expect(finView.sources).toEqual([]);
    expect(finView.items).toEqual([]);
    await expectCode(call(h, 'briefing.daily', { clinicId: c.clinicId, date: '2027-02-30' }, { session: rec, tenant: c.tenant }), 'validation_failed');
  });

  it('booking rows mirror their session (trigger) for room conflicts', async () => {
    const rows = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(agendaBookings).limit(500));
    const s = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ id: string; starts_at: Date; status: string }>(sql`select id, starts_at, status from treatment_sessions`));
    for (const b of rows) {
      const session = s.rows.find((x) => x.id === b.sessionId)!;
      expect(new Date(session.starts_at).getTime()).toBe(b.startsAt.getTime());
      expect(b.blocking).toBe(session.status === 'scheduled' || session.status === 'in_progress');
    }
  });
});
