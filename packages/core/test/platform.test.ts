import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import {
  authorizeChannel,
  clinicChannel,
  deliverNotification,
  defineRealtimeTopic,
  newObjectKey,
  notify,
  openBuffer,
  openObjectKey,
  openStream,
  quietUntil,
  sealBuffer,
  sealStream,
  signFileUrl,
  sniffContentType,
  userChannel,
  verifyFileUrl,
  type PushSender,
} from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, type Harness, type Session } from './harness';
import { Readable } from 'node:stream';

let h: Harness;
let c: ClinicFixture;
let pro: Session;
let rec: Session;

beforeAll(async () => {
  h = await createHarness('platform');
  c = await clinicFixture(h);
  pro = await c.member('professional', 'pro@platform.test', 'Dra. Paula');
  rec = await c.member('reception', 'rec@platform.test', 'Rita');
});
afterAll(() => h.close());

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(1000)]);

describe('content sniffing', () => {
  it('recognises real types from magic bytes, never from the declared type', () => {
    expect(sniffContentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
    expect(sniffContentType(PNG)).toBe('image/png');
    expect(sniffContentType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffContentType(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
    expect(sniffContentType(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toBe('application/zip');
    expect(sniffContentType(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic'))).toBe('image/heic');
    expect(sniffContentType(Buffer.from('\0\0\0\x18ftypavif\0\0\0\0'))).toBe('image/avif');
    expect(sniffContentType(Buffer.from('\0\0\0\x18ftypqt  \0\0\0\0'))).toBe('video/quicktime');
    expect(sniffContentType(Buffer.from('\0\0\0\x18ftypisom\0\0\0\0'))).toBe('video/mp4');
    expect(sniffContentType(Buffer.from('OggS\0\x02'))).toBe('audio/ogg');
    expect(sniffContentType(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0]))).toBe('audio/webm');
    expect(sniffContentType(Buffer.from('hello world'))).toBe('text/plain');
    expect(sniffContentType(Buffer.from([0, 1, 2, 3, 4]))).toBeNull();
    expect(sniffContentType(Buffer.from([1]))).toBeNull();
  });
});

describe('envelope encryption of clinical files', () => {
  it('round-trips buffers and streams; ciphertext is bound to object and variant', async () => {
    const sealed = newObjectKey(h.services.crypto, 'obj-1');
    const dek = await openObjectKey(h.services.crypto, 'obj-1', sealed.dekCiphertext);
    expect(dek.equals(sealed.dek)).toBe(true);
    const data = randomBytes(70_000);
    const b = sealBuffer(dek, 'obj-1', 'original', data);
    expect(openBuffer(dek, 'obj-1', 'original', b.ciphertext, b.iv, b.authTag).equals(data)).toBe(true);
    expect(() => openBuffer(dek, 'obj-2', 'original', b.ciphertext, b.iv, b.authTag)).toThrow();
    expect(() => openBuffer(dek, 'obj-1', 'w640.webp', b.ciphertext, b.iv, b.authTag)).toThrow();

    const s = sealStream(dek, 'obj-1', 'original');
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      Readable.from([data.subarray(0, 30_000), data.subarray(30_000)]).pipe(s.stream).on('data', (c: Buffer) => chunks.push(c)).on('end', resolve).on('error', reject);
    });
    const cipher = Buffer.concat(chunks);
    const plain: Buffer[] = [];
    for await (const chunk of openStream(Readable.from([cipher.subarray(0, 1000), cipher.subarray(1000)]), dek, 'obj-1', 'original', s.iv, s.authTag())) plain.push(chunk as Buffer);
    expect(Buffer.concat(plain).equals(data)).toBe(true);
    // Tampering is detected before the tail is released.
    const tampered = Buffer.from(cipher);
    tampered[100] = tampered[100]! ^ 1;
    await expect(async () => {
      for await (const _ of openStream(Readable.from([tampered]), dek, 'obj-1', 'original', s.iv, s.authTag())) void _;
    }).rejects.toThrow();
  });
});

describe('signed file URLs', () => {
  it('are short-lived and bound to object and variant', () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const { url } = signFileUrl(h.services.config.secretKey, 'o1', 'w640.avif', now);
    const q = new URL(url, 'http://x').searchParams;
    const exp = Number(q.get('exp'));
    const sig = q.get('sig')!;
    expect(verifyFileUrl(h.services.config.secretKey, 'o1', 'w640.avif', exp, sig, now)).toBe('ok');
    expect(verifyFileUrl(h.services.config.secretKey, 'o2', 'w640.avif', exp, sig, now)).toBe('invalid');
    expect(verifyFileUrl(h.services.config.secretKey, 'o1', 'original', exp, sig, now)).toBe('invalid');
    expect(verifyFileUrl(h.services.config.secretKey, 'o1', 'w640.avif', exp + 1, sig, now)).toBe('invalid');
    expect(verifyFileUrl(h.services.config.secretKey, 'o1', 'w640.avif', exp, 'zz', now)).toBe('invalid');
    expect(verifyFileUrl(h.services.config.secretKey, 'o1', 'w640.avif', exp, sig, new Date(now.getTime() + 301_000))).toBe('expired');
  });
});

describe('resumable uploads (iOS UploadService protocol)', () => {
  const put = (s: Session, uploadId: string, partNumber: number, body: Buffer, hash = sha(body)) =>
    call<{ partNumber: number; etag: string; sha256: string }>(h, 'uploads.parts.put', { uploadId, partNumber, sha256: hash }, { session: s, tenant: c.tenant, rawBody: body });

  it('create → parts → status → complete, with per-part and whole-file SHA-256', async () => {
    const file = Buffer.concat([PNG, randomBytes(6 * 1024 * 1024)]);
    const created = await call<{ uploadId: string; partSize: number; partCount: number; expiresAt: string }>(
      h,
      'uploads.create',
      { kind: 'clinic_asset', contentType: 'image/png', byteSize: file.length, sha256: sha(file).toUpperCase(), metadata: { purpose: 'logo' } },
      { session: c.owner, tenant: c.tenant },
    );
    expect(created.partSize).toBe(5 * 1024 * 1024);
    expect(created.partCount).toBe(2);
    const p1 = file.subarray(0, created.partSize);
    const p2 = file.subarray(created.partSize);
    await expectCode(put(c.owner, created.uploadId, 1, p1, sha(p2)), 'checksum_mismatch');
    await expectCode(put(c.owner, created.uploadId, 3, p2), 'validation_failed');
    await expectCode(put(c.owner, created.uploadId, 1, p2), 'validation_failed'); // wrong size for part 1
    const r1 = await put(c.owner, created.uploadId, 1, p1);
    expect(r1.sha256).toBe(sha(p1));
    // Resume: the server tells which parts it holds.
    const status = await call<{ state: string; receivedParts: { partNumber: number }[] }>(h, 'uploads.get', { uploadId: created.uploadId }, { session: c.owner, tenant: c.tenant });
    expect(status.state).toBe('open');
    expect(status.receivedParts.map((p) => p.partNumber)).toEqual([1]);
    // Someone else cannot see or continue the upload.
    await expectCode(call(h, 'uploads.get', { uploadId: created.uploadId }, { session: rec, tenant: c.tenant }), 'not_found');
    const r2 = await put(c.owner, created.uploadId, 2, p2);
    await expectCode(call(h, 'uploads.complete', { uploadId: created.uploadId, parts: [r1, { ...r2, sha256: sha(p1) }] }, { session: c.owner, tenant: c.tenant }), 'checksum_mismatch');
    const done = await call<{ objectId: string; kind: string; byteSize: number }>(h, 'uploads.complete', { uploadId: created.uploadId, parts: [r1, r2] }, { session: c.owner, tenant: c.tenant });
    expect(done).toMatchObject({ kind: 'clinic_asset', byteSize: file.length });
    expect(h.jobs.take('media.process')).toEqual([{ name: 'media.process', data: { objectId: done.objectId }, delayMs: undefined }]);
    // Completing again replays the same result (idempotent).
    const again = await call<{ objectId: string }>(h, 'uploads.complete', { uploadId: created.uploadId, parts: [r1, r2] }, { session: c.owner, tenant: c.tenant });
    expect(again.objectId).toBe(done.objectId);
    expect((await call<{ state: string }>(h, 'uploads.get', { uploadId: created.uploadId }, { session: c.owner, tenant: c.tenant })).state).toBe('completed');
    // Not available before the worker scanned it.
    await expectCode(call(h, 'files.link.create', { objectId: done.objectId }, { session: c.owner, tenant: c.tenant }), 'file_not_ready');
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update stored_objects set status = 'available', content_type = 'image/png' where id = ${done.objectId}`));
    const link = await call<{ url: string; status: string }>(h, 'files.link.create', { objectId: done.objectId }, { session: c.owner, tenant: c.tenant });
    expect(link.url).toMatch(new RegExp(`^/v1/files/${done.objectId}/content\\?v=original&exp=\\d+&sig=[0-9a-f]{64}$`));
    await expectCode(call(h, 'files.link.create', { objectId: done.objectId, variant: 'w640.avif' }, { session: c.owner, tenant: c.tenant }), 'not_found');
  });

  it('a corrupted whole file fails the upload', async () => {
    const file = Buffer.concat([PNG, randomBytes(100)]);
    const created = await call<{ uploadId: string }>(h, 'uploads.create', { kind: 'clinic_asset', contentType: 'image/png', byteSize: file.length, sha256: sha(Buffer.from('other')) }, { session: c.owner, tenant: c.tenant });
    const r = await put(c.owner, created.uploadId, 1, file);
    await expectCode(call(h, 'uploads.complete', { uploadId: created.uploadId, parts: [r] }, { session: c.owner, tenant: c.tenant }), 'checksum_mismatch');
    expect((await call<{ state: string }>(h, 'uploads.get', { uploadId: created.uploadId }, { session: c.owner, tenant: c.tenant })).state).toBe('expired');
  });

  it('enforces kinds, sizes, content types, permissions, patients and expiry', async () => {
    const base = { contentType: 'image/png', byteSize: 100, sha256: sha(Buffer.from('x')) };
    await expectCode(call(h, 'uploads.create', { ...base, kind: 'nope' }, { session: c.owner, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'uploads.create', { ...base, kind: 'clinic_asset', byteSize: 11 * 1024 * 1024 }, { session: c.owner, tenant: c.tenant }), 'file_too_large');
    await expectCode(call(h, 'uploads.create', { ...base, kind: 'clinic_asset', contentType: 'application/x-msdownload' }, { session: c.owner, tenant: c.tenant }), 'content_type_not_allowed');
    // Reception may upload message attachments but not clinic assets.
    await expectCode(call(h, 'uploads.create', { ...base, kind: 'clinic_asset' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    expect(await auditCount(h, { action: 'uploads.create', outcome: 'denied' })).toBeGreaterThan(0);
    // Patient-bound kinds need a patient of this organization (and consent, from the clinical module).
    await expectCode(call(h, 'uploads.create', { ...base, kind: 'patient_photo' }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'uploads.create', { ...base, kind: 'patient_photo', patientId: '01900000-0000-7000-8000-000000000001' }, { session: pro, tenant: c.tenant }), 'not_found');
    // Expiry
    const created = await call<{ uploadId: string }>(h, 'uploads.create', { ...base, kind: 'message_attachment', contentType: 'image/png' }, { session: rec, tenant: c.tenant });
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update uploads set expires_at = now() - interval '1 minute' where id = ${created.uploadId}`));
    await expectCode(put(rec, created.uploadId, 1, Buffer.alloc(100)), 'upload_expired');
    expect((await call<{ state: string }>(h, 'uploads.get', { uploadId: created.uploadId }, { session: rec, tenant: c.tenant })).state).toBe('expired');
  });
});

describe('notifications', () => {
  class FakePush implements PushSender {
    sent: { endpoint: string; payload: Record<string, unknown> }[] = [];
    mode: 'ok' | 'gone' | 'fail' = 'ok';
    send(target: { endpoint: string }, payload: string) {
      if (this.mode === 'gone') return Promise.resolve({ ok: false as const, gone: true, error: '410 Gone' });
      if (this.mode === 'fail') return Promise.resolve({ ok: false as const, gone: false, error: '503' });
      this.sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload) as Record<string, unknown> });
      return Promise.resolve({ ok: true as const });
    }
  }
  const push = new FakePush();
  const keys = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };

  it('turning push on lists one subscription per device and sends an immediate test to that device', async () => {
    const dev = { ...pro, deviceUuid: '0193aaaa-0000-7000-8000-000000000001' };
    const sub = await call<{ id: string; current: boolean; label: string }>(h, 'notifications.devices.subscribe', { endpoint: 'https://push.example/abc', keys }, { session: dev });
    expect(sub.current).toBe(true);
    // Subscribing again from the same device replaces the subscription.
    const sub2 = await call<{ id: string }>(h, 'notifications.devices.subscribe', { endpoint: 'https://push.example/def', keys }, { session: dev });
    const list = await call<{ items: { id: string; current: boolean }[] }>(h, 'notifications.devices.list', {}, { session: dev });
    expect(list.items.map((d) => d.id)).toEqual([sub2.id]);
    const jobs = h.jobs.take('notifications.deliver');
    expect(jobs.length).toBe(2);
    const testId = (jobs[1]!.data as { notificationId: string }).notificationId;
    const outcome = await deliverNotification(h.services, push, testId);
    expect(outcome?.push.sent).toBe(1);
    expect(push.sent[0]).toMatchObject({ endpoint: 'https://push.example/def', payload: { link: '/conta/notificacoes', category: 'platform.test' } });
    // Delivery is idempotent under retries.
    expect((await deliverNotification(h.services, push, testId))?.push.sent).toBe(0);
    expect(h.realtime.published.some((p) => p.channel === userChannel(pro.userId) && p.event.type === 'notification.created')).toBe(true);
    // "remover este aparelho"
    await call(h, 'notifications.devices.remove', { subscriptionId: sub2.id }, { session: dev });
    expect((await call<{ items: unknown[] }>(h, 'notifications.devices.list', {}, { session: dev })).items).toEqual([]);
    await expectCode(call(h, 'notifications.devices.remove', { subscriptionId: sub2.id }, { session: dev }), 'not_found');
    await expectCode(call(h, 'notifications.devices.subscribe', { endpoint: 'https://push.example/x', keys }, { session: { ...pro, deviceUuid: null as unknown as string } }), 'bad_request');
  });

  it('inbox, unread counts, read and read-all', async () => {
    const ids = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      notify(
        { tx, services: h.services, afterCommit: (fn) => void fn() },
        { userIds: [rec.userId], category: 'ai.proposal_pending', orgId: c.orgId, clinicId: c.clinicId, title: { 'pt-BR': 'Proposta {n}', en: 'Proposal {n}', es: 'Propuesta {n}' }, params: { n: 1 }, link: '/ia/propostas/1', source: { type: 'x', id: '1' } },
      ),
    );
    expect(ids.length).toBe(1);
    // The same source never notifies twice.
    const dup = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      notify({ tx, services: h.services, afterCommit: () => undefined }, { userIds: [rec.userId], category: 'ai.proposal_pending', orgId: c.orgId, title: 'x', link: '/x', source: { type: 'x', id: '1' } }),
    );
    expect(dup).toEqual([]);
    const inbox = await call<{ items: { id: string; title: string; link: string }[]; unreadCount: number }>(h, 'notifications.list', { unread: true }, { session: rec });
    expect(inbox.items[0]).toMatchObject({ title: 'Proposta 1', link: '/ia/propostas/1' });
    expect(inbox.unreadCount).toBe(1);
    expect((await call<{ unreadCount: number }>(h, 'notifications.read', { notificationId: ids[0] }, { session: rec })).unreadCount).toBe(0);
    await expectCode(call(h, 'notifications.read', { notificationId: ids[0] }, { session: pro }), 'not_found');
    expect((await call<{ unreadCount: number }>(h, 'notifications.read_all', {}, { session: rec })).unreadCount).toBe(0);
    await expect(withContext(h.services.db, { scope: 'system' }, (tx) => notify({ tx, services: h.services, afterCommit: () => undefined }, { userIds: [rec.userId], category: 'nope.x', orgId: null, title: 'x', link: '/x' }))).rejects.toThrow();
    await expect(withContext(h.services.db, { scope: 'system' }, (tx) => notify({ tx, services: h.services, afterCommit: () => undefined }, { userIds: [rec.userId], category: 'platform.test', orgId: null, title: 'x', link: 'https://evil' }))).rejects.toThrow();
  });

  it('preferences per category and quiet hours (urgent ones still go out)', async () => {
    const prefs = await call<{ categories: { category: string; required: boolean; inApp: boolean; email: boolean }[] }>(h, 'notifications.preferences.get', {}, { session: rec });
    expect(prefs.categories.find((p) => p.category === 'platform.test')?.required).toBe(true);
    const updated = await call<{ categories: { category: string; inApp: boolean; email: boolean }[]; quietHours: { enabled: boolean; start: string } }>(
      h,
      'notifications.preferences.update',
      { categories: [{ category: 'ai.proposal_pending', inApp: true, push: true, email: true }, { category: 'platform.test', inApp: false, push: true, email: false }], quietHours: { enabled: true, start: '00:00', end: '23:59', timeZone: 'America/Sao_Paulo' } },
      { session: rec },
    );
    expect(updated.categories.find((p) => p.category === 'ai.proposal_pending')?.email).toBe(true);
    expect(updated.categories.find((p) => p.category === 'platform.test')?.inApp).toBe(true); // required stays on
    expect(updated.quietHours).toMatchObject({ enabled: true, start: '00:00' });
    await expectCode(call(h, 'notifications.preferences.update', { categories: [{ category: 'nope.x', inApp: true, push: true, email: true }] }, { session: rec }), 'validation_failed');
    const [id] = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      notify({ tx, services: h.services, afterCommit: () => undefined }, { userIds: [rec.userId], category: 'ai.proposal_pending', orgId: c.orgId, title: 'P', body: 'Detalhe clínico', link: '/x', source: { type: 'y', id: '2' } }),
    );
    const out = await deliverNotification(h.services, push, id!);
    expect(out?.email.deferredUntil).toBeInstanceOf(Date);
    expect(h.jobs.take('notifications.deliver').some((j) => (j.data as { channel: string }).channel !== 'all')).toBe(true);

    expect(quietUntil({ enabled: true, start: '22:00', end: '07:00', timeZone: 'UTC' }, new Date('2026-11-30T23:30:00Z'))?.toISOString()).toBe('2026-12-01T07:00:00.000Z');
    expect(quietUntil({ enabled: true, start: '22:00', end: '07:00', timeZone: 'UTC' }, new Date('2026-11-30T12:00:00Z'))).toBeNull();
    expect(quietUntil({ enabled: true, start: '12:00', end: '14:00', timeZone: 'America/Sao_Paulo' }, new Date('2026-11-30T16:00:00Z'))?.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(quietUntil({ enabled: false, start: '00:00', end: '23:00', timeZone: 'UTC' }, new Date())).toBeNull();
    expect(quietUntil({ enabled: true, start: '10:00', end: '10:00', timeZone: 'UTC' }, new Date())).toBeNull();
  });

  it('e-mail and generic lock-screen text; expired subscriptions are retired; transient failures retry', async () => {
    await call(h, 'notifications.preferences.update', { categories: [], quietHours: { enabled: false, start: '22:00', end: '07:00', timeZone: 'UTC' } }, { session: rec });
    const dev = { ...rec, deviceUuid: '0193aaaa-0000-7000-8000-000000000002' };
    await call(h, 'notifications.devices.subscribe', { endpoint: 'https://push.example/rec', keys }, { session: dev });
    h.jobs.take('notifications.deliver');
    const [id] = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      notify({ tx, services: h.services, afterCommit: () => undefined }, { userIds: [rec.userId], category: 'ai.proposal_pending', orgId: c.orgId, title: 'Helena · botox', body: 'Detalhe clínico', link: '/x', source: { type: 'z', id: '3' } }),
    );
    push.sent = [];
    const out = await deliverNotification(h.services, push, id!);
    expect(out?.email.sent).toBe(true);
    expect(push.sent[0]?.payload.title).toBe('Propostas da IA para confirmar'); // no clinical detail on the lock screen
    const mail = h.mailer.last();
    expect(mail?.kind).toBe('notification');
    expect(mail?.text).not.toContain('Detalhe clínico');
    const [id2] = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      notify({ tx, services: h.services, afterCommit: () => undefined }, { userIds: [rec.userId], category: 'platform.test', orgId: null, title: 'T', link: '/x', source: { type: 'z', id: '4' } }),
    );
    push.mode = 'fail';
    await expect(deliverNotification(h.services, push, id2!)).rejects.toThrow('push delivery failed');
    push.mode = 'gone';
    await deliverNotification(h.services, push, id2!);
    const devices = await call<{ items: { status: string }[] }>(h, 'notifications.devices.list', {}, { session: dev });
    expect(devices.items[0]?.status).toBe('expired');
    push.mode = 'ok';
    expect(await deliverNotification(h.services, push, '01900000-0000-7000-8000-000000000099')).toBeNull();
  });
});

describe('realtime channel authorisation', () => {
  defineRealtimeTopic({ topic: 'test_agenda', level: 'clinic', permission: 'org.clinic.read' });
  it('tenant-scoped, permission-checked, default deny', async () => {
    const perms = await h.services.permissions.forUser(rec.userId);
    const member = (o: string) => o === c.orgId;
    expect(authorizeChannel(userChannel(rec.userId), rec.userId, perms, member).ok).toBe(true);
    expect(authorizeChannel(userChannel(pro.userId), rec.userId, perms, member)).toEqual({ ok: false, reason: 'permission_denied' });
    expect(authorizeChannel(clinicChannel(c.orgId, c.clinicId, 'test_agenda'), rec.userId, perms, member).ok).toBe(true);
    expect(authorizeChannel(clinicChannel(c.orgId, c.clinicId, 'unknown'), rec.userId, perms, member)).toEqual({ ok: false, reason: 'unknown_topic' });
    expect(authorizeChannel(clinicChannel(c.orgId, c.clinicId, 'test_agenda'), rec.userId, perms, () => false)).toEqual({ ok: false, reason: 'not_member' });
    expect(authorizeChannel(clinicChannel(c.orgId, '01900000-0000-7000-8000-000000000001', 'test_agenda'), rec.userId, perms, member)).toEqual({ ok: false, reason: 'permission_denied' });
    expect(authorizeChannel('nope', rec.userId, perms, member)).toEqual({ ok: false, reason: 'malformed' });
    expect(() => defineRealtimeTopic({ topic: 'test_agenda', level: 'clinic', permission: 'team.member.read' })).toThrow();
    expect(() => defineRealtimeTopic({ topic: 'Bad', level: 'clinic', permission: 'team.member.read' })).toThrow();
  });
});
