import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clinics, newId, organizations, storedObjects, users, withContext } from '@af/db';
import { concatParts, FACE3D_READY_CATEGORY, platformFace3dEvents, PlatformObjectStore, setReconstructionLinkResolver, verifyFileUrl } from '../src/index';
import { createHarness, type Harness } from './harness';

/** Build 3B · the 3D modules on the platform layer (Build 2): encrypted stored objects, signed URLs, realtime, notifications. */
let h: Harness;
const orgId = newId();
const clinicId = newId();
const userId = newId();
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

beforeAll(async () => {
  h = await createHarness('face3d-platform');
  await withContext(h.services.db, { scope: 'system' }, async (tx) => {
    await tx.insert(users).values({ id: userId, emailCiphertext: 'ct', emailBidx: Buffer.from(`b-${userId}`), displayName: 'Dra. Teste' });
    await tx.insert(organizations).values({ id: orgId, name: 'P', slug: `p-${orgId.slice(-6)}` });
    await tx.insert(clinics).values({ id: clinicId, organizationId: orgId, name: 'U', slug: 'u' });
  });
});
afterAll(() => h.close());

describe('3D files in the platform object storage', () => {
  it('stores results envelope-encrypted and reads them back', async () => {
    const store = new PlatformObjectStore(h.services);
    const bytes = new TextEncoder().encode('glTF head of a patient');
    const ref = await store.put({ organizationId: orgId, purpose: 'face3d_result', name: 'face3d/r/head.glb', contentType: 'model/gltf-binary', bytes, sha256: sha(bytes) });
    const [row] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(storedObjects).where(eq(storedObjects.id, ref)));
    expect(row).toMatchObject({ kind: 'face3d_result', clinical: true, status: 'available', organizationId: orgId, sha256: sha(bytes) });
    const raw = await h.services.storage.getBuffer(row!.objectKey);
    expect(raw.includes(Buffer.from('patient'))).toBe(false);
    expect(new TextDecoder().decode(await store.read(ref))).toBe('glTF head of a patient');
    await expect(store.put({ organizationId: orgId, purpose: 'face3d_result', name: 'x', contentType: 'application/json', bytes, sha256: '0'.repeat(64) })).rejects.toMatchObject({ code: 'checksum_mismatch' });
    await expect(store.read(newId())).rejects.toMatchObject({ code: 'not_found' });
  });

  it('signs absolute, short-lived URLs the platform file route accepts', async () => {
    const store = new PlatformObjectStore(h.services);
    const { url, expiresAt } = await store.signedUrl('0193a5f2-0000-7000-8000-000000000001', { ttlSeconds: 600 });
    expect(url.startsWith(`${h.services.config.appUrl}/v1/files/0193a5f2-0000-7000-8000-000000000001/content?`)).toBe(true);
    const q = new URL(url).searchParams;
    expect(verifyFileUrl(h.services.config.secretKey, '0193a5f2-0000-7000-8000-000000000001', 'original', Number(q.get('exp')), q.get('sig')!, h.services.now())).toBe('ok');
    expect(expiresAt.getTime() - h.services.now().getTime()).toBeGreaterThan(590_000);
  });

  it('streams a pack from its parts, hashing it, and refuses a different file', async () => {
    const store = new PlatformObjectStore(h.services);
    const parts = [Buffer.alloc(1000, 1), Buffer.alloc(1000, 2), Buffer.alloc(10, 3)];
    const whole = Buffer.concat(parts);
    const out = await store.putStream({ organizationId: null, purpose: 'face3d_pack', name: 'anatomy.zip', contentType: 'application/zip', source: concatParts((i) => Promise.resolve(parts[i]!), 3), expectedSha256: sha(whole) });
    expect(out).toMatchObject({ sha256: sha(whole), byteSize: 2010 });
    expect(Buffer.from(await store.read(out.ref)).equals(whole)).toBe(true);
    await expect(store.putStream({ organizationId: null, purpose: 'face3d_pack', name: 'x.zip', contentType: 'application/zip', source: Readable.from([whole]), expectedSha256: '1'.repeat(64) })).rejects.toMatchObject({
      code: 'checksum_mismatch',
    });
    const failing = concatParts((i) => (i === 1 ? Promise.reject(new Error('part lost')) : Promise.resolve(parts[i]!)), 3);
    await expect(store.putStream({ organizationId: null, purpose: 'face3d_pack', name: 'y.zip', contentType: 'application/zip', source: failing })).rejects.toThrow(/part lost/);
  });
});

describe('3D events on the platform', () => {
  it('publishes progress to the unit channel and notifies the requester with a generic lock-screen text', async () => {
    const events = platformFace3dEvents(h.services);
    const reconstructionId = newId();
    await events.reconstructionProgress({ reconstructionId, organizationId: orgId, clinicId, state: 'running', stage: 'fitting', progress: 0.4567 });
    await events.reconstructionProgress({ reconstructionId, organizationId: null, clinicId: null, state: 'running', stage: 'fitting', progress: 0.5 });
    const channel = `clinic:${orgId}:${clinicId}:face3d`;
    expect(h.realtime.published.filter((p) => p.channel === channel).map((p) => p.event)).toEqual([
      { type: 'face3d.reconstruction.progress', data: { reconstructionId, state: 'running', stage: 'fitting', progress: 0.46 } },
    ]);
    setReconstructionLinkResolver((_s, id) => Promise.resolve(`/estudio-3d/paciente?reconstrucao=${id}`));
    await events.reconstructionFinished({ reconstructionId, organizationId: orgId, clinicId, requestedBy: userId, state: 'succeeded', errorCode: null });
    await events.reconstructionFinished({ reconstructionId: newId(), organizationId: orgId, clinicId, requestedBy: null, state: 'failed', errorCode: 'quality_rejected' });
    const n = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ category: string; link: string; title: string }>(sql`select category, link, title from notifications where user_id = ${userId}`),
    );
    expect(n.rows).toEqual([{ category: FACE3D_READY_CATEGORY.key, link: `/estudio-3d/paciente?reconstrucao=${reconstructionId}`, title: 'O rosto 3D está pronto' }]);
    expect(FACE3D_READY_CATEGORY.pushPrivacy).toBe('generic');
    expect(h.jobs.take('notifications.deliver')).toHaveLength(1);
  });
});
