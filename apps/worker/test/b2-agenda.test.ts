import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { aadFor, AppError, registerPatientMessenger, type PatientMessage } from '@af/core';
import { newId, withContext } from '@af/db';
import { cloneTestDatabase } from '@af/db/test-clone';
import { agendaJobs, BUILD2_JOBS } from '@af/jobs';
import { loadWorkerEnv } from '../src/env';
import { agendaRemindersHandler } from '../src/handlers/build2/agenda';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime';
import { testPlatformEnv } from './platform-env';

const key = (n: number) => Buffer.alloc(32, n).toString('base64');
const log = pino({ level: 'silent' });
let rt: WorkerRuntime;
const ids = { org: newId(), clinic: newId(), patient: newId(), session: newId(), rule: newId(), user: newId() };

beforeAll(async () => {
  const { appUrl } = await cloneTestDatabase('workeragenda');
  const env = loadWorkerEnv({ NODE_ENV: 'test', DATABASE_URL: appUrl, REDIS_URL: inject('redisUrl'), ENCRYPTION_KEKS: `test:${key(7)}`, ENCRYPTION_ACTIVE_KEK: 'test', BLIND_INDEX_KEY: key(9), SECRET_KEY: key(3), WORKER_CONCURRENCY: '1', ...testPlatformEnv() });
  rt = await createWorkerRuntime(env, log, { prefix: `a${Date.now()}` });
  const name = rt.services.crypto.encrypt('Helena Duarte', aadFor('patients', 'full_name', ids.patient));
  const startsAt = new Date(Date.now() + 3 * 3_600_000);
  await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
    await tx.execute(sql`insert into organizations (id, name, slug) values (${ids.org}, 'Aurora', ${'o' + ids.org.slice(-8)})`);
    await tx.execute(sql`insert into clinics (id, organization_id, name, slug, time_zone) values (${ids.clinic}, ${ids.org}, 'Centro', 'centro', 'America/Sao_Paulo')`);
    await tx.execute(sql`insert into users (id, email_ciphertext, email_bidx, display_name) values (${ids.user}, 'x', ${randomBytes(32)}, 'Dra. Marina')`);
    await tx.execute(sql`insert into patients (id, organization_id, primary_clinic_id, record_number, subject_ref, full_name_ciphertext) values (${ids.patient}, ${ids.org}, ${ids.clinic}, 1, ${randomBytes(18).toString('base64url')}, ${name})`);
    await tx.execute(sql`insert into patient_consents (patient_id, organization_id, purpose, text_version, method) values (${ids.patient}, ${ids.org}, 'messaging', '2026-11', 'attested')`);
    await tx.execute(sql`insert into treatment_sessions (id, organization_id, clinic_id, patient_id, number, professional_id, starts_at, ends_at) values (${ids.session}, ${ids.org}, ${ids.clinic}, ${ids.patient}, 1, ${ids.user}, ${startsAt}, ${new Date(startsAt.getTime() + 30 * 60_000)})`);
    await tx.execute(sql`insert into agenda_reminder_rules (id, organization_id, clinic_id, kind, minutes_before, created_by) values (${ids.rule}, ${ids.org}, ${ids.clinic}, 'confirmation', 1440, ${ids.user})`);
  });
});
afterAll(() => rt.close());

const run = () => agendaRemindersHandler({ data: { runAt: 'scheduled' }, job: {} as never, services: rt.services, log, idempotencyKey: 'test' }) as Promise<{ sent: number; due: number; stopped: string | null }>;

describe('agenda.reminders_dispatch', () => {
  it('is a repeating messaging job', () => {
    expect(agendaJobs.agendaRemindersDispatch).toMatchObject({ name: 'agenda.reminders_dispatch', queue: 'messaging', repeat: { pattern: '*/5 * * * *' } });
    expect(BUILD2_JOBS.map((j) => j.name)).toContain('agenda.reminders_dispatch');
  });

  it('stops without a messaging channel and records nothing', async () => {
    // A clinic with no channel that can reach the patient: the messenger refuses.
    registerPatientMessenger({ send: () => Promise.reject(new AppError('channel_not_connected')) });
    const r = await run();
    expect(r).toMatchObject({ due: 1, sent: 0, stopped: 'channel_not_connected' });
    const n = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int n from agenda_confirmation_requests`));
    expect(n.rows[0]?.n).toBe(0);
  });

  it('sends once per appointment and rule through the patient messenger', async () => {
    const sent: PatientMessage[] = [];
    registerPatientMessenger({
      send: (_ctx, m) => {
        sent.push(m);
        return Promise.resolve({ channel: 'whatsapp', messageId: 'wamid.1', status: 'queued' });
      },
    });
    expect(await run()).toMatchObject({ due: 1, sent: 1, stopped: null });
    expect(sent[0]).toMatchObject({ purpose: 'appointment', patientId: ids.patient, actorUserId: null, source: { type: 'agenda_confirmation_request' } });
    expect(sent[0]?.text).toContain('Helena');
    expect(await run()).toMatchObject({ due: 0, sent: 0 });
    const audit = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute<{ actor_type: string }>(sql`select actor_type from audit_events where action = 'agenda.reminders.send'`));
    expect(audit.rows).toEqual([{ actor_type: 'system' }]);
  });
});
