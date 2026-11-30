import { bootstrapFounder, registerPatientMessenger, type PatientMessage } from '@af/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, ORIGIN, browserSignIn, createTestApi, type TestApi } from './setup';

const PASSWORD = 'correct horse battery staple 42';
let api: TestApi;
let owner: Browser;
let orgId: string;
let clinicId: string;
let ownerId: string;
const sent: PatientMessage[] = [];

beforeAll(async () => {
  api = await createTestApi('apiagenda');
  await bootstrapFounder(api.runtime.services, { email: 'founder@example.com', displayName: 'Founder', password: PASSWORD });
  const founder = new Browser(api);
  await browserSignIn(founder, 'founder@example.com', PASSWORD);
  const created = await founder.req('POST', '/v1/founder/organizations', { name: 'Clínica Aurora', clinics: [{ name: 'Centro' }], owner: { email: 'owner@aurora.com.br', displayName: 'Dra. Marina' } });
  if (created.statusCode !== 201) throw new Error(created.body);
  const o = created.json<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>();
  orgId = o.organizationId;
  clinicId = o.clinicIds[0]!;
  const accept = await new Browser(api).req('POST', '/v1/auth/invitations/accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1], displayName: 'Dra. Marina', password: PASSWORD });
  if (accept.statusCode >= 300) throw new Error(accept.body);
  owner = new Browser(api);
  await browserSignIn(owner, 'owner@aurora.com.br', PASSWORD);
  ownerId = (await owner.req('GET', '/v1/auth/session')).json<{ user: { id: string } }>().user.id;
  registerPatientMessenger({
    send: (_ctx, m) => {
      sent.push(m);
      return Promise.resolve({ channel: 'whatsapp', messageId: `wamid.${sent.length}`, status: 'queued' });
    },
  });
}, 120_000);
afterAll(() => api.close());

const tenant = () => ({ 'x-org-id': orgId, 'x-clinic-id': clinicId });

describe('agenda over HTTP', () => {
  let token: string;
  it('books, asks for confirmation and serves the Daily Briefing', async () => {
    expect((await owner.req('POST', '/v1/agenda/professionals', { userId: ownerId }, tenant())).statusCode).toBe(201);
    const p = await owner.req('POST', '/v1/patients', { fullName: 'Helena Duarte', contacts: [{ kind: 'phone', value: '+55 11 98765-4321', isPrimary: true, whatsapp: true }] }, tenant());
    const patientId = p.json<{ id: string }>().id;
    await owner.req('POST', `/v1/patients/${patientId}/consents`, { purpose: 'messaging', textVersion: '2026-11' }, tenant());
    const startsAt = new Date(Date.now() + 2 * 86_400_000);
    startsAt.setUTCHours(13, 0, 0, 0);
    const booked = await owner.req('POST', '/v1/agenda/appointments', { patientId, professionalId: ownerId, startsAt: startsAt.toISOString(), durationMinutes: 45 }, { ...tenant(), 'idempotency-key': 'book-1' });
    expect(booked.statusCode).toBe(201);
    const id = booked.json<{ id: string }>().id;
    const clash = await owner.req('POST', '/v1/agenda/appointments', { patientId, professionalId: ownerId, startsAt: startsAt.toISOString() }, tenant());
    expect(clash.statusCode).toBe(409);
    expect(clash.json<{ error: { code: string; details: { conflicts: { kind: string }[] } } }>().error).toMatchObject({ code: 'schedule_conflict', details: { conflicts: [{ kind: 'professional' }, { kind: 'patient' }] } });
    const ask = await owner.req('POST', `/v1/agenda/appointments/${id}/confirmation-request`, {}, tenant());
    expect(ask.statusCode).toBe(201);
    token = /confirmacao\/([A-Za-z0-9_-]{43})/.exec(sent[0]!.text)![1]!;
    const briefing = await owner.req('GET', `/v1/clinics/${clinicId}/briefing?date=${startsAt.toISOString().slice(0, 10)}`, undefined, tenant());
    expect(briefing.statusCode).toBe(200);
    expect(briefing.json<{ items: { kind: string; href: string }[] }>().items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'agenda.appointment', href: `/agenda/consultas/${id}` })]));
  });

  it('serves the patient confirmation page without script and records the answer', async () => {
    const page = await api.app.inject({ method: 'GET', url: `/v1/agenda/confirmacao/${token}` });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.headers['content-security-policy']).toMatch(/default-src 'none'; style-src 'nonce-/);
    expect(page.body).toContain('Olá, Helena!');
    expect(page.body).toContain('Confirmar presença');
    expect(page.body).not.toContain('<script');
    const answer = await api.app.inject({ method: 'POST', url: `/v1/agenda/confirmacao/${token}`, headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'response=confirmed' });
    expect(answer.statusCode).toBe(200);
    expect(answer.body).toContain('Presença confirmada');
    const cross = await api.app.inject({ method: 'POST', url: `/v1/agenda/confirmacao/${token}`, headers: { origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, payload: 'response=declined' });
    expect(cross.statusCode).toBe(403);
    const invalid = await api.app.inject({ method: 'GET', url: `/v1/agenda/confirmacao/${'a'.repeat(43)}` });
    expect(invalid.statusCode).toBe(404);
    expect(invalid.body).toContain('Link inválido');
  });
});
