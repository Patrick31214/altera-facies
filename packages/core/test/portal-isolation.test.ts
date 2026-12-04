import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { PORTAL_PUSH_JOB, TransientDeliveryError, deliverPortalPush, patientMessenger, purgeExpiredCodes, runSystem, type PushSender, type PushTarget } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, makeFounder, type Harness, type Session } from './harness';
import { asPatient, freshIp, invitedAndSignedIn, portalCall, portalPatient, type PortalClient, type PortalPatient } from './portal-fixture';

let h: Harness;
let a: ClinicFixture;
let b: ClinicFixture;
let pro: Session;
let helena: PortalPatient;
let iris: PortalPatient;
let other: PortalPatient;
let hc: PortalClient & { accountId: string };
let ic: PortalClient & { accountId: string };

const db = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);

class FakePush implements PushSender {
  readonly sent: { target: PushTarget; payload: Record<string, unknown> }[] = [];
  gone = false;
  failing = false;
  send(target: PushTarget, payload: string) {
    if (this.failing) return Promise.resolve({ ok: false as const, gone: false, error: 'unavailable' });
    this.sent.push({ target, payload: JSON.parse(payload) as Record<string, unknown> });
    return Promise.resolve(this.gone ? { ok: false as const, gone: true, error: 'gone' } : { ok: true as const });
  }
}

const consented = new Set<string>();
/** A standardized (or clinical) photo, uploaded and made available. */
async function photo(patientId: string, kind: 'standardized' | 'clinical' = 'standardized') {
  if (!consented.has(patientId)) {
    await call(h, 'consents.record', { patientId, purpose: 'photo_capture', textVersion: '2026-11' }, { session: pro, tenant: a.tenant });
    consented.add(patientId);
  }
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(200)]);
  const sha = createHash('sha256').update(png).digest('hex');
  const u = await call<{ uploadId: string }>(h, 'uploads.create', { kind: 'patient_photo', patientId, contentType: 'image/png', byteSize: png.length, sha256: sha }, { session: pro, tenant: a.tenant });
  const part = await call<{ partNumber: number; etag: string; sha256: string }>(h, 'uploads.parts.put', { uploadId: u.uploadId, partNumber: 1, sha256: sha }, { session: pro, tenant: a.tenant, rawBody: png });
  const done = await call<{ objectId: string }>(h, 'uploads.complete', { uploadId: u.uploadId, parts: [part] }, { session: pro, tenant: a.tenant });
  await db((tx) => tx.execute(sql`update stored_objects set status = 'available', content_type = 'image/png', dek_ciphertext = 'test', iv = decode('00', 'hex'), auth_tag = decode('00', 'hex'), derivatives = '[{"variant":"w1280.avif","contentType":"image/avif","byteSize":10},{"variant":"w320.webp","contentType":"image/webp","byteSize":5}]'::jsonb where id = ${done.objectId}`));
  return (await call<{ id: string }>(h, 'patients.photos.create', { patientId, objectId: done.objectId, angle: 'front', kind }, { session: pro, tenant: a.tenant })).id;
}

beforeAll(async () => {
  h = await createHarness('portaliso');
  const founder = await makeFounder(h);
  a = await clinicFixture(h, { founder, name: 'Clínica Aurora' });
  b = await clinicFixture(h, { founder, name: 'Clínica Boreal' });
  pro = await a.member('professional', 'pro@iso.test', 'Dra. Paula');
  helena = await portalPatient(h, a, { name: 'Helena Prado', email: 'helena@iso.test', responsibleProfessionalId: pro.userId });
  iris = await portalPatient(h, a, { name: 'Iris Lago', email: 'iris@iso.test' });
  other = await portalPatient(h, b, { name: 'Olga Brandão', email: 'olga@iso.test' });
  hc = await invitedAndSignedIn(h, a, helena);
  ic = await invitedAndSignedIn(h, a, iris);
  await invitedAndSignedIn(h, b, other);
});
afterAll(() => h.close());

describe('a patient reaches only their own records (tenant isolation)', () => {
  it('home, history, photos and messages refuse another patient of the same or another clinic', async () => {
    for (const id of ['portal.home', 'portal.appointments.history', 'portal.photos.list', 'portal.messages.mark_read']) {
      await asPatient(h, hc, id, { patientId: helena.patientId });
      await expectCode(asPatient(h, hc, id, { patientId: iris.patientId }), 'not_found');
      await expectCode(asPatient(h, hc, id, { patientId: other.patientId }), 'not_found');
    }
    // The patient actions of the other modules follow the same rule.
    await expectCode(asPatient(h, hc, 'messaging.portal.messages', { patientId: iris.patientId }), 'not_found');
    await expectCode(asPatient(h, hc, 'care.portal.plans', { patientId: other.patientId }), 'not_found');
    // Reads are audited as the patient, in the patient's organization.
    const audit = await db((tx) => tx.execute<{ actor_type: string; organization_id: string }>(sql`select distinct actor_type, organization_id from audit_events where action = 'portal.home' and outcome = 'success'`));
    expect(audit.rows).toEqual([{ actor_type: 'patient', organization_id: a.orgId }]);
  });

  it('staff of another organization cannot share, list or revoke this patient’s photos or access', async () => {
    await expectCode(call(h, 'portal.photos.shared', { patientId: helena.patientId }, { session: b.owner, tenant: b.tenant }), 'not_found');
    await expectCode(call(h, 'portal.access.get', { patientId: helena.patientId }, { session: b.owner, tenant: b.tenant }), 'not_found');
    const rows = await withContext(h.services.db, { scope: 'tenant', orgId: b.orgId }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_links`));
    expect(rows.rows[0]!.n).toBe(1);
  });
});

describe('home and appointments', () => {
  it('shows the clinic, the next appointments and the history', async () => {
    const day = 86_400_000;
    const now = h.services.now().getTime();
    for (const offset of [2 * day, 9 * day, 20 * day, 40 * day, -7 * day]) {
      await call(h, 'sessions.create', { patientId: helena.patientId, startsAt: new Date(now + offset).toISOString(), professionalId: pro.userId }, { session: pro, tenant: a.tenant });
    }
    const home = await asPatient<{ clinic: { name: string }; nextAppointments: { startsAt: string; professionalName: string | null; confirmation: string }[]; care: unknown[]; messages: { unread: number } }>(h, hc, 'portal.home', { patientId: helena.patientId });
    expect(home.clinic.name).toBe('Centro');
    expect(home.nextAppointments).toHaveLength(3);
    expect(home.nextAppointments[0]).toMatchObject({ professionalName: 'Dra. Paula', confirmation: 'unconfirmed' });
    expect(new Date(home.nextAppointments[0]!.startsAt).getTime()).toBeLessThan(new Date(home.nextAppointments[1]!.startsAt).getTime());
    expect(home.care).toEqual([]);
    const history = await asPatient<{ items: { startsAt: string }[]; nextCursor: string | null }>(h, hc, 'portal.appointments.history', { patientId: helena.patientId, limit: 1 });
    expect(history.items).toHaveLength(1);
    expect(history.nextCursor).toBeNull();
    // Another patient sees nothing of it.
    expect((await asPatient<{ nextAppointments: unknown[] }>(h, ic, 'portal.home', { patientId: iris.patientId })).nextAppointments).toEqual([]);
  });
});

describe('photos the clinic chose to share', () => {
  it('lists only shared standardized photos with signed relative URLs; unshare and restore', async () => {
    const [p1, p2, clinical] = [await photo(helena.patientId), await photo(helena.patientId), await photo(helena.patientId, 'clinical')];
    expect((await asPatient<{ items: unknown[] }>(h, hc, 'portal.photos.list', { patientId: helena.patientId })).items).toEqual([]);
    await expectCode(call(h, 'portal.photos.share', { patientId: helena.patientId, photoIds: [clinical] }, { session: pro, tenant: a.tenant }), 'validation_failed');
    await expectCode(call(h, 'portal.photos.share', { patientId: iris.patientId, photoIds: [p1] }, { session: a.owner, tenant: a.tenant }), 'not_found');
    expect(await call(h, 'portal.photos.share', { patientId: helena.patientId, photoIds: [p1, p2] }, { session: pro, tenant: a.tenant })).toMatchObject({ shared: 2, alreadyShared: 0 });
    expect(await call(h, 'portal.photos.share', { patientId: helena.patientId, photoIds: [p1] }, { session: pro, tenant: a.tenant })).toMatchObject({ shared: 0, alreadyShared: 1 });
    const list = await asPatient<{ items: { id: string; url: string; thumbnailUrl: string | null }[] }>(h, hc, 'portal.photos.list', { patientId: helena.patientId });
    expect(list.items.map((x) => x.id).sort()).toEqual([p1, p2].sort());
    expect(list.items[0]!.url).toMatch(/^\/v1\/files\/[0-9a-f-]+\/content\?v=w1280\.avif&exp=\d+&sig=/);
    expect(list.items[0]!.thumbnailUrl).toMatch(/v=w320\.webp/);
    expect((await asPatient<{ sharedPhotos: number }>(h, hc, 'portal.home', { patientId: helena.patientId })).sharedPhotos).toBe(2);

    await call(h, 'portal.photos.unshare', { patientId: helena.patientId, photoId: p2, reason: 'Foto escolhida por engano' }, { session: pro, tenant: a.tenant });
    expect((await asPatient<{ items: { id: string }[] }>(h, hc, 'portal.photos.list', { patientId: helena.patientId })).items.map((x) => x.id)).toEqual([p1]);
    await expectCode(call(h, 'portal.photos.unshare', { patientId: helena.patientId, photoId: p2, reason: 'De novo' }, { session: pro, tenant: a.tenant }), 'not_found');
    // Nothing is hard-deleted: the unshared row is still there, soft-deleted.
    const rows = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_photo_shares where photo_id = ${p2} and deleted_at is not null`));
    expect(rows.rows[0]!.n).toBe(1);
    await call(h, 'portal.photos.restore', { patientId: helena.patientId, photoId: p2 }, { session: pro, tenant: a.tenant });
    await expectCode(call(h, 'portal.photos.restore', { patientId: helena.patientId, photoId: p2 }, { session: pro, tenant: a.tenant }), 'already_exists');
    expect((await call<{ items: unknown[] }>(h, 'portal.photos.shared', { patientId: helena.patientId }, { session: pro, tenant: a.tenant })).items).toHaveLength(2);
    expect(await auditCount(h, { action: 'portal.photos.unshare', outcome: 'success' })).toBe(1);
    expect(await auditCount(h, { action: 'portal.photos.unshare', outcome: 'failure' })).toBe(1);
  });
});

describe('notifications and push', () => {
  it('a message only the portal carries becomes a notification, pushed with a neutral text', async () => {
    const push = new FakePush();
    const device = await asPatient<{ id: string; label: string }>(h, hc, 'portal.push.subscribe', {
      endpoint: 'https://push.example.com/send/abc',
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    });
    expect(device.label).toBe('iPhone · Safari');
    // The confirmation push goes to that device only, with its full text.
    const test = h.jobs.take(PORTAL_PUSH_JOB);
    expect(test).toHaveLength(1);
    const outcome = await deliverPortalPush(h.services, push, (test[0]!.data as { notificationId: string }).notificationId);
    expect(outcome).toMatchObject({ status: 'sent', sent: 1 });
    expect(push.sent[0]!.target.endpoint).toBe('https://push.example.com/send/abc');
    expect(push.sent[0]!.payload).toMatchObject({ title: 'Notificações ativadas neste aparelho', link: '/perfil' });

    // A clinic message with no WhatsApp connected lands in the portal inbox.
    await call(h, 'consents.record', { patientId: helena.patientId, purpose: 'messaging', textVersion: '2026-11' }, { session: a.owner, tenant: a.tenant });
    const sent = await runSystem(h.services, (dc) =>
      patientMessenger().send(dc, { orgId: a.orgId, clinicId: a.clinicId, patientId: helena.patientId, purpose: 'appointment', text: 'Sua consulta é amanhã às 10h.', preferredChannel: 'portal', source: { type: 'test', id: helena.patientId }, actorUserId: null }),
    );
    expect(sent.channel).toBe('portal');
    const jobs = h.jobs.take(PORTAL_PUSH_JOB);
    expect(jobs).toHaveLength(1);
    const list = await asPatient<{ items: { title: string; link: string; read: boolean; category: string }[]; unread: number }>(h, hc, 'portal.notifications.list');
    expect(list.unread).toBe(1);
    expect(list.items[0]).toMatchObject({ category: 'portal.appointment', title: 'Aviso sobre a sua consulta em Centro', read: false });
    const pushed = await deliverPortalPush(h.services, push, (jobs[0]!.data as { notificationId: string }).notificationId);
    expect(pushed).toMatchObject({ status: 'sent' });
    // No clinical content on a lock screen: the category's name, not the message.
    expect(push.sent[1]!.payload).toMatchObject({ title: 'Consultas', body: 'Abra o portal para ver.', badge: 1 });
    expect(JSON.stringify(push.sent[1]!.payload)).not.toContain('10h');
    // Delivered once.
    expect(await deliverPortalPush(h.services, push, (jobs[0]!.data as { notificationId: string }).notificationId)).toBeNull();
    const home = await asPatient<{ messages: { unread: number }; notificationsUnread: number }>(h, hc, 'portal.home', { patientId: helena.patientId });
    expect(home.messages.unread).toBe(1);
    await asPatient(h, hc, 'portal.notifications.read', {});
    expect((await asPatient<{ unread: number }>(h, hc, 'portal.notifications.list')).unread).toBe(0);
    await asPatient(h, hc, 'portal.messages.mark_read', { patientId: helena.patientId });
    expect((await asPatient<{ messages: { unread: number } }>(h, hc, 'portal.home', { patientId: helena.patientId })).messages.unread).toBe(0);
    // Other accounts got nothing.
    expect((await asPatient<{ unread: number }>(h, ic, 'portal.notifications.list')).unread).toBe(0);
  });

  it('honours preferences and quiet hours; a gone device is marked expired', async () => {
    const push = new FakePush();
    const prefs = await asPatient<{ categories: { key: string; push: boolean }[] }>(h, hc, 'portal.notifications.preferences.get');
    expect(prefs.categories.map((c) => c.key)).toEqual(['portal.message', 'portal.care', 'portal.appointment', 'portal.privacy', 'portal.plan']);
    await expectCode(asPatient(h, hc, 'portal.notifications.preferences.update', { categories: { 'portal.test': false } }), 'validation_failed');
    await asPatient(h, hc, 'portal.notifications.preferences.update', { categories: { 'portal.appointment': false } });
    const send = (id: string) =>
      runSystem(h.services, (dc) => patientMessenger().send(dc, { orgId: a.orgId, clinicId: a.clinicId, patientId: helena.patientId, purpose: 'appointment', text: 'Lembrete', preferredChannel: 'portal', source: { type: 'test', id }, actorUserId: null }));
    await send('01900000-0000-7000-8000-000000000001');
    const off = h.jobs.take(PORTAL_PUSH_JOB);
    expect(await deliverPortalPush(h.services, push, (off[0]!.data as { notificationId: string }).notificationId)).toMatchObject({ status: 'skipped', reason: 'preference_off' });

    // Quiet all day long: a normal notification waits, an urgent one does not.
    await asPatient(h, hc, 'portal.notifications.preferences.update', { categories: { 'portal.appointment': true }, quietHours: { enabled: true, start: '00:00', end: '23:59' } });
    await send('01900000-0000-7000-8000-000000000002');
    const quiet = h.jobs.take(PORTAL_PUSH_JOB);
    const deferred = await deliverPortalPush(h.services, push, (quiet[0]!.data as { notificationId: string }).notificationId);
    expect(deferred).toMatchObject({ status: 'deferred', reason: 'quiet_hours' });
    const again = h.jobs.take(PORTAL_PUSH_JOB);
    expect(again).toHaveLength(1);
    expect(again[0]!.delayMs).toBeGreaterThan(0);
    expect(push.sent).toHaveLength(0);

    await asPatient(h, hc, 'portal.notifications.preferences.update', { quietHours: { enabled: false, start: '22:00', end: '07:00' } });
    // A temporary failure is retried by the queue; a device that is gone is marked expired.
    push.failing = true;
    await expect(deliverPortalPush(h.services, push, (again[0]!.data as { notificationId: string }).notificationId)).rejects.toBeInstanceOf(TransientDeliveryError);
    push.failing = false;
    push.gone = true;
    expect(await deliverPortalPush(h.services, push, (again[0]!.data as { notificationId: string }).notificationId)).toMatchObject({ status: 'failed', failed: 1 });
    const devices = await asPatient<{ items: { status: string }[] }>(h, hc, 'portal.push.devices');
    expect(devices.items.map((d) => d.status)).toEqual(['expired']);
  });

  it('a device can be removed; a notification without devices is skipped', async () => {
    const devices = await asPatient<{ items: { id: string }[] }>(h, hc, 'portal.push.devices');
    await asPatient(h, hc, 'portal.push.remove', { subscriptionId: devices.items[0]!.id });
    await expectCode(asPatient(h, hc, 'portal.push.remove', { subscriptionId: devices.items[0]!.id }), 'not_found');
    // Someone else's device id is not found either.
    await expectCode(asPatient(h, ic, 'portal.push.remove', { subscriptionId: devices.items[0]!.id }), 'not_found');
    await runSystem(h.services, (dc) => patientMessenger().send(dc, { orgId: a.orgId, clinicId: a.clinicId, patientId: helena.patientId, purpose: 'appointment', text: 'Outro lembrete', preferredChannel: 'portal', source: { type: 'test', id: '01900000-0000-7000-8000-000000000003' }, actorUserId: null }));
    const jobs = h.jobs.take(PORTAL_PUSH_JOB);
    expect(await deliverPortalPush(h.services, new FakePush(), (jobs[0]!.data as { notificationId: string }).notificationId)).toMatchObject({ status: 'skipped', reason: 'no_device' });
    expect(await portalCall(h, 'portal.push.config', {}, { token: hc.token })).toMatchObject({ available: expect.any(Boolean) });
  });
});

describe('maintenance', () => {
  it('purges expired codes (secrets never linger)', async () => {
    await portalCall(h, 'portal.sign_in.request_code', { kind: 'email', value: 'someone@iso.test' }, { ip: freshIp() });
    expect(await purgeExpiredCodes(h.services)).toBe(0);
    h.advance(11 * 60_000);
    expect(await purgeExpiredCodes(h.services)).toBeGreaterThanOrEqual(1);
    const rows = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_codes`));
    expect(rows.rows[0]!.n).toBe(0);
  });
});
