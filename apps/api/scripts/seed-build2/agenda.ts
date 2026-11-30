import type { SeedContext } from './types';

/**
 * Agenda development data: rooms, the professionals who attend (with working hours), appointments
 * for today and the coming days (some confirmed, one cancelled with the waitlist fitting it), a
 * weekly series and waitlist entries. No reminder rule is seeded: automatic messages exist only
 * when a person turns them on.
 */
export async function seed(ctx: SeedContext): Promise<void> {
  const { run, orgId, clinics, actors } = ctx;
  const centro = { orgId, clinicId: clinics.centro };
  const jardins = { orgId, clinicId: clinics.jardins };
  const patients = ctx.data.patients as Record<string, string>;
  const procedures = ctx.data.procedures as Record<string, string>;
  const SP = 'America/Sao_Paulo';
  const localDate = (offsetDays: number) => new Intl.DateTimeFormat('en-CA', { timeZone: SP, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + offsetDays * 86_400_000));
  // São Paulo has no daylight saving time: local = UTC−3.
  const at = (offsetDays: number, hhmm: string) => new Date(`${localDate(offsetDays)}T${hhmm}:00-03:00`).toISOString();
  const soon = (minutes: number) => {
    const t = new Date(Date.now() + minutes * 60_000);
    t.setUTCMinutes(Math.ceil(t.getUTCMinutes() / 15) * 15, 0, 0);
    return t.toISOString();
  };
  const week = [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => [
    { weekday, start: '08:00', end: '12:00', roomId: null },
    { weekday, start: '13:00', end: '20:00', roomId: null },
  ]);

  const rooms: Record<string, string> = {};
  for (const [key, name, color, tenant] of [
    ['sala1', 'Sala 1', '#7F6BE6', centro],
    ['sala2', 'Sala 2', '#2FAE98', centro],
    ['jardins1', 'Sala Jardins', '#C98A22', jardins],
  ] as const) {
    rooms[key] = (await run<{ id: string }>('agenda.rooms.create', { name, color }, tenant, actors.owner)).id;
  }
  const marina = await run<{ id: string }>('agenda.professionals.add', { userId: actors.owner.userId, color: '#7F6BE6', defaultRoomId: rooms.sala1, slotMinutes: 15 }, centro, actors.owner);
  const rafael = await run<{ id: string }>('agenda.professionals.add', { userId: actors.professional.userId, color: '#2FAE98', defaultRoomId: rooms.sala2, slotMinutes: 15 }, centro, actors.owner);
  const rafaelJardins = await run<{ id: string }>('agenda.professionals.add', { userId: actors.professional.userId, color: '#2FAE98', defaultRoomId: rooms.jardins1 }, jardins, actors.owner);
  for (const [profileId, tenant] of [
    [marina.id, centro],
    [rafael.id, centro],
    [rafaelJardins.id, jardins],
  ] as const) {
    await run('agenda.professionals.hours', { profileId, intervals: week }, tenant, actors.owner);
  }
  await run('agenda.exceptions.create', { profileId: rafael.id, kind: 'unavailable', startsAt: at(5, '13:00'), endsAt: at(5, '18:00'), reason: 'Congresso de harmonização' }, centro, actors.owner);

  // Development data must load whatever the weekday: bookings may fall outside working hours on purpose.
  const book = (input: Record<string, unknown>, tenant = centro) => run<{ id: string }>('agenda.appointments.book', { allowOutsideHours: true, ...input }, tenant, actors.owner);
  // Today with Dra. Marina (times from now on, so they can always be booked).
  const today1 = await book({ patientId: patients['Rodrigo Alves'], professionalId: actors.owner.userId, procedureId: procedures.consultation, startsAt: soon(60), allowOutsideHours: true });
  await run('agenda.confirmations.record', { appointmentId: today1.id, status: 'confirmed', via: 'phone' }, centro, actors.owner);
  await book({ patientId: patients['Patrícia Gomes'], professionalId: actors.owner.userId, procedureId: procedures.filler, startsAt: soon(150), allowOutsideHours: true, notes: 'Prefere anestesia tópica.' });
  // The coming days.
  const t1 = await book({ patientId: patients['Juliana Prado'], professionalId: actors.owner.userId, procedureId: procedures.toxin, startsAt: at(1, '09:00') });
  await run('agenda.confirmations.record', { appointmentId: t1.id, status: 'confirmed', via: 'in_person' }, centro, actors.owner);
  await book({ patientId: patients['Fernanda Lima'], professionalId: actors.professional.userId, procedureId: procedures.biostimulator, startsAt: at(1, '14:00') });
  const freed = await book({ patientId: patients['Camila Torres'], professionalId: actors.professional.userId, procedureId: procedures.consultation, startsAt: at(2, '10:00') });
  await book({ patientId: patients['Helena Duarte'], professionalId: actors.professional.userId, procedureId: procedures.follow_up, startsAt: at(2, '15:00') }, jardins);
  // A weekly series (four sessions) on the same weekday as tomorrow.
  await run('agenda.series.create', { patientId: patients['Patrícia Gomes'], professionalId: actors.owner.userId, procedureId: procedures.biostimulator, startsOn: localDate(7), localTime: '08:30', frequency: 'weekly', count: 4, skipConflicts: true, allowOutsideHours: true }, centro, actors.owner);
  // Waitlist: Rodrigo wants a morning with Dr. Rafael; the cancellation below fits him.
  await run('agenda.waitlist.add', { patientId: patients['Rodrigo Alves'], professionalId: actors.professional.userId, procedureId: procedures.consultation, windowStart: '08:00', windowEnd: '12:00', priority: 1, notes: 'Pode vir em cima da hora.' }, centro, actors.owner);
  await run('agenda.waitlist.add', { patientId: patients['Fernanda Lima'], procedureId: procedures.follow_up, weekdays: [1, 3, 5], windowStart: '17:00', windowEnd: '20:00' }, centro, actors.owner);
  await run('agenda.appointments.cancel', { appointmentId: freed.id, reason: 'Paciente viajou', byPatient: true }, centro, actors.owner);

  Object.assign(ctx.data, { agenda: { rooms, professionals: { marina: marina.id, rafael: rafael.id, rafaelJardins: rafaelJardins.id }, appointments: { today1: today1.id, tomorrow: t1.id, freed: freed.id } } });
}
