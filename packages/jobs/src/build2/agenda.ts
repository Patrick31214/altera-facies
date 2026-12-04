import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Agenda (professionals, rooms, appointments, waitlist) and the Daily Briefing: background jobs.
 *
 * `agenda.reminders_dispatch` sends what the units' reminder rules ask for (rules a person
 * configured; without a rule nothing is sent). Every message is metered by the patient
 * messenger; the dispatcher stops when the channel is missing or spending is paused.
 */
export const agendaRemindersDispatch = defineJob({
  name: 'agenda.reminders_dispatch',
  queue: 'messaging',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/5 * * * *' },
  attempts: 3,
  backoffMs: 30_000,
  timeoutMs: 4 * 60_000,
});

export const jobs: JobDefinition[] = [agendaRemindersDispatch];
