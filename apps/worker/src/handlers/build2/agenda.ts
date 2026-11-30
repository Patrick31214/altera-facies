import { dispatchAppointmentReminders } from '@af/core';
import { agendaJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobHandler, JobRuntime } from '../../framework';

/** Sends due appointment confirmations and reminders (only from rules a person configured). */
export const agendaRemindersHandler: JobHandler<typeof agendaJobs.agendaRemindersDispatch.schema> = async ({ services, log }) => {
  const result = await dispatchAppointmentReminders(services);
  if (result.stopped) log.warn({ ...result }, 'appointment reminders stopped');
  else if (result.failed) log.warn({ ...result }, 'some appointment reminders failed');
  return result;
};

/** Agenda (professionals, rooms, appointments, waitlist) and the Daily Briefing: registers this module's job handlers. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs.register(agendaJobs.agendaRemindersDispatch, agendaRemindersHandler);
}
