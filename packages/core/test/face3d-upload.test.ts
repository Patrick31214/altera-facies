import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { PlatformObjectStore, syncFace3dEngine } from '../src/index';
import { call, createHarness, expectCode, makeFounder, signIn, STRONG_PASSWORD, type Harness, type Session } from './harness';

/** Build 3B · the Founder's resumable upload of licensed packs (platform files up to 1 GB). */
let h: Harness;
let founder: Session;
let owner: Session;
const PART = 8 * 1024 * 1024;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

type Start = { pack: { id: string; status: string }; partSize: number; partCount: number };
type Pack = { id: string; status: string; sha256: string | null; byteSize: number };

beforeAll(async () => {
  h = await createHarness('face3d-upload');
  founder = await makeFounder(h);
  const o = await call<{ ownerInvitationLink: string }>(h, 'platform.organization.create', { name: 'Clínica Upload', clinics: [{ name: 'Centro' }], owner: { email: 'owner@upload3d.com', displayName: 'Owner Upload' } }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Owner Upload', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@upload3d.com');
});
afterAll(() => h.close());

async function putPart(packId: string, partNumber: number, body: Buffer, hash = sha(body)) {
  return call<{ received: number }>(h, 'platform.face_pack.upload_part', { packId, partNumber, sha256: hash }, { session: founder, rawBody: body });
}

describe('licensed pack upload', () => {
  it('uploads in parts, resumes, assembles, hashes and encrypts the whole file', async () => {
    const file = Buffer.concat([Buffer.alloc(PART, 7), Buffer.from('tail of the anatomy pack')]);
    const start = await call<Start>(h, 'platform.face_pack.upload_start', { kind: 'anatomy', target: 'anatomy', fileName: 'anatomy.zip', byteSize: file.length, sha256: sha(file) }, { session: founder });
    expect(start).toMatchObject({ partSize: PART, partCount: 2, pack: { status: 'uploading' } });
    const id = start.pack.id;
    await putPart(id, 2, file.subarray(PART));
    const state = await call<{ receivedParts: { partNumber: number }[] }>(h, 'platform.face_pack.upload_get', { packId: id }, { session: founder });
    expect(state.receivedParts.map((p) => p.partNumber)).toEqual([2]);
    await expectCode(call(h, 'platform.face_pack.upload_complete', { packId: id }, { session: founder }), 'validation_failed');
    await expectCode(putPart(id, 1, file.subarray(0, PART), '0'.repeat(64)), 'checksum_mismatch');
    await expectCode(putPart(id, 1, file.subarray(0, PART - 1)), 'validation_failed');
    await expectCode(putPart(id, 3, file.subarray(PART)), 'validation_failed');
    await putPart(id, 1, file.subarray(0, PART));
    const done = await call<Pack>(h, 'platform.face_pack.upload_complete', { packId: id }, { session: founder });
    expect(done).toMatchObject({ status: 'uploaded', sha256: sha(file), byteSize: file.length });
    const [row] = (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ storage_ref: string }>(sql`select storage_ref from face_packs where id = ${id}`))).rows;
    expect(Buffer.from(await new PlatformObjectStore(h.services).read(row!.storage_ref)).equals(file)).toBe(true);
    await expectCode(putPart(id, 1, file.subarray(0, PART)), 'face_pack_state');
  });

  it('refuses a file whose whole SHA-256 differs from the declared one', async () => {
    const file = Buffer.from('a small builtin head');
    const start = await call<Start>(h, 'platform.face_pack.upload_start', { kind: 'builtin_head', target: 'model_male', fileName: 'm.zip', byteSize: file.length, sha256: '1'.repeat(64) }, { session: founder });
    await putPart(start.pack.id, 1, file);
    await expectCode(call(h, 'platform.face_pack.upload_complete', { packId: start.pack.id }, { session: founder }), 'checksum_mismatch');
  });

  it('validates the target and asks the licence of iOS texture packs', async () => {
    const base = { fileName: 'p.zip', byteSize: 10 };
    await expectCode(call(h, 'platform.face_pack.upload_start', { ...base, kind: 'anatomy', target: 'model_male' }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.face_pack.upload_start', { ...base, kind: 'builtin_head', target: 'model_x' }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.face_pack.upload_start', { ...base, kind: 'ar_layer', target: 'mediapipe_face_v1:muscles' }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.face_pack.upload_start', { ...base, kind: 'ar_layer', target: 'arkit_face_v1:skin' }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.face_pack.upload_start', { ...base, kind: 'ar_layer', target: 'arkit_face_v1:muscles' }, { session: founder }), 'validation_failed');
    const ok = await call<Start>(h, 'platform.face_pack.upload_start', { ...base, kind: 'ar_layer', target: 'arkit_face_v1:muscles', licence: { id: 'vendor', attribution: 'Vendor 2026', commercialUse: true } }, { session: founder });
    expect(ok.partCount).toBe(1);
    await expectCode(call(h, 'platform.face_pack.upload_start', { ...base, kind: 'anatomy', target: 'anatomy' }, { session: owner }), 'permission_denied');
  });

  it('expires abandoned uploads and removes their staged parts', async () => {
    const start = await call<Start>(h, 'platform.face_pack.upload_start', { kind: 'anatomy', target: 'anatomy', fileName: 'late.zip', byteSize: 5 }, { session: founder });
    await putPart(start.pack.id, 1, Buffer.from('12345'));
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update face_packs set upload_expires_at = now() - interval '1 hour' where id = ${start.pack.id}`));
    await expectCode(putPart(start.pack.id, 1, Buffer.from('12345')), 'upload_expired');
    const out = await syncFace3dEngine(h.services);
    expect(out.expiredUploads).toBeGreaterThanOrEqual(1);
    const [row] = (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ status: string; error_code: string }>(sql`select status, error_code from face_packs where id = ${start.pack.id}`))).rows;
    expect(row).toEqual({ status: 'failed', error_code: 'upload_expired' });
    expect([...h.storage.objects.keys()].some((k) => k.includes(start.pack.id))).toBe(false);
  });
});
