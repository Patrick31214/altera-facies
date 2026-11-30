import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/** Emergency Assist: calls the next responder of an incident nobody has taken over yet (law 10). */
export const emergencyEscalate = defineJob({
  name: 'emergency.escalate',
  queue: 'clinical',
  schema: z.object({ incidentId: z.uuid(), level: z.number().int().min(1).max(20), organizationId: z.uuid() }),
  idempotencyKey: (d) => `${d.incidentId}.${d.level}`,
  attempts: 10,
  backoffMs: 5_000,
  timeoutMs: 60_000,
  audit: 'all',
});

/** Emergency Assist: protocols, referral contacts, incidents: background jobs. */
export const jobs: JobDefinition[] = [emergencyEscalate];
