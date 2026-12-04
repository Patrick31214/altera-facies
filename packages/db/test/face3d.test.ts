import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext, type Tx } from '../src/client';
import { dbErrorCode } from '../src/errors';
import { newId } from '../src/ids';
import { clinics, faceAnalyses, faceReconstructions, faceResultFiles, facePacks, organizations, patientConsents, patients, users } from '../src/schema/index';
import { createDatabase } from '../src/client';
import { cloneTestDatabase } from './clone';

/** Build 3B · row-level security and integrity of the 3D face tables (migrations 0300, 0302 and 0310). */
// Its own clone of the migrated template: the organizations created here stay out of the other test files.
const database = createDatabase({ url: (await cloneTestDatabase('face3d')).appUrl, max: 4, applicationName: 'af-test-face3d' });
const { db } = database;
afterAll(() => database.close());

const orgA = newId();
const orgB = newId();
const clinicA = newId();
const clinicB = newId();
const user = newId();
const reconA = newId();
const reconB = newId();
const builtin = newId();
const sha = 'a'.repeat(64);
const patientA = newId();
const patientB = newId();
const consentA = newId();
const consentB = newId();

beforeAll(async () => {
  await withContext(db, { scope: 'system' }, async (tx) => {
    await tx.insert(users).values({ id: user, emailCiphertext: 'ct-f3d', emailBidx: Buffer.from(`bidx-f3d-${user}`), displayName: 'F3D' });
    await tx.insert(organizations).values([
      { id: orgA, name: 'F3D A', slug: `f3d-a-${orgA.slice(-6)}` },
      { id: orgB, name: 'F3D B', slug: `f3d-b-${orgB.slice(-6)}` },
    ]);
    await tx.insert(clinics).values([
      { id: clinicA, organizationId: orgA, name: 'Unit A', slug: 'unit-a' },
      { id: clinicB, organizationId: orgB, name: 'Unit B', slug: 'unit-b' },
    ]);
    await tx.insert(patients).values([
      { id: patientA, organizationId: orgA, recordNumber: 1, subjectRef: `subjA${patientA.replace(/-/g, '')}`, fullNameCiphertext: 'ct' },
      { id: patientB, organizationId: orgB, recordNumber: 1, subjectRef: `subjB${patientB.replace(/-/g, '')}`, fullNameCiphertext: 'ct' },
    ]);
    await tx.insert(patientConsents).values([
      { id: consentA, patientId: patientA, organizationId: orgA, purpose: 'face_capture', textVersion: 'test', method: 'attested' },
      { id: consentB, patientId: patientB, organizationId: orgB, purpose: 'face_capture', textVersion: 'test', method: 'attested' },
    ]);
    await tx.insert(faceReconstructions).values([
      { id: reconA, organizationId: orgA, clinicId: clinicA, patientId: patientA, consentId: consentA, source: 'patient_photos', requestedBy: user },
      { id: reconB, organizationId: orgB, clinicId: clinicB, patientId: patientB, consentId: consentB, source: 'patient_scan', requestedBy: user },
      { id: builtin, organizationId: null, clinicId: null, source: 'model_female', state: 'succeeded', fidelity: 'reference' },
    ]);
    await tx.insert(faceResultFiles).values([
      { id: newId(), organizationId: orgA, reconstructionId: reconA, name: 'head.glb', contentType: 'model/gltf-binary', byteSize: 10, sha256: sha, storageRef: 'a' },
      { id: newId(), organizationId: null, reconstructionId: builtin, name: 'head.glb', contentType: 'model/gltf-binary', byteSize: 10, sha256: sha, storageRef: 'b' },
    ]);
  });
});

describe('face3d tables', () => {
  it('isolates reconstructions per organization and shares only the built-in heads', async () => {
    const seen = await withContext(db, { scope: 'tenant', userId: user, orgId: orgA }, (tx) =>
      tx.select({ id: faceReconstructions.id }).from(faceReconstructions),
    );
    expect(seen.map((r) => r.id).sort()).toEqual([reconA, builtin].sort());
    const files = await withContext(db, { scope: 'tenant', userId: user, orgId: orgA }, (tx) =>
      tx.select({ id: faceResultFiles.reconstructionId }).from(faceResultFiles),
    );
    expect(files.map((r) => r.id).sort()).toEqual([reconA, builtin].sort());
  });

  it('never lets a tenant write or change the built-in heads', async () => {
    const changed = await withContext(db, { scope: 'tenant', userId: user, orgId: orgA }, (tx) =>
      tx.update(faceReconstructions).set({ stage: 'x' }).where(eq(faceReconstructions.id, builtin)).returning(),
    );
    expect(changed).toEqual([]);
    await expect(
      withContext(db, { scope: 'tenant', userId: user, orgId: orgA }, (tx) =>
        tx.insert(faceReconstructions).values({ id: newId(), organizationId: null, source: 'model_male' }),
      ),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'insufficient_privilege');
  });

  it('refuses rows in another organization and patient rows without a clinic', async () => {
    await expect(
      withContext(db, { scope: 'tenant', userId: user, orgId: orgA }, (tx) =>
        tx.insert(faceReconstructions).values({ id: newId(), organizationId: orgB, clinicId: clinicB, patientId: patientB, consentId: consentB, source: 'patient_photos' }),
      ),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'insufficient_privilege');
    await expect(
      withContext(db, { scope: 'system' }, (tx) =>
        tx.insert(faceReconstructions).values({ id: newId(), organizationId: orgA, clinicId: null, patientId: patientA, consentId: consentA, source: 'patient_photos' }),
      ),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'check_violation');
    await expect(
      withContext(db, { scope: 'system' }, (tx) => tx.insert(faceReconstructions).values({ id: newId(), organizationId: orgA, clinicId: clinicA, source: 'patient_scan' })),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'check_violation');
    await expect(
      withContext(db, { scope: 'system' }, (tx) => tx.insert(faceReconstructions).values({ id: newId(), organizationId: null, source: 'patient_scan' })),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'check_violation');
  });

  it('never hard-deletes reconstructions or packs', async () => {
    await expect(withContext(db, { scope: 'system' }, (tx) => tx.delete(faceReconstructions).where(eq(faceReconstructions.id, reconA)))).rejects.toSatisfy((e: unknown) => ['hard_delete_forbidden', 'insufficient_privilege'].includes(dbErrorCode(e) ?? ''));
    const pack = newId();
    await withContext(db, { scope: 'system' }, (tx) =>
      tx.insert(facePacks).values({ id: pack, kind: 'anatomy', target: 'anatomy', sha256: sha, byteSize: 1, storageRef: 'p' }),
    );
    await expect(withContext(db, { scope: 'system' }, (tx) => tx.delete(facePacks).where(eq(facePacks.id, pack)))).rejects.toSatisfy((e: unknown) => ['hard_delete_forbidden', 'insufficient_privilege'].includes(dbErrorCode(e) ?? ''));
  });

  it('installs a pack only when its licence allows commercial use, one per target', async () => {
    const a = newId();
    await withContext(db, { scope: 'system' }, (tx) =>
      tx.insert(facePacks).values({ id: a, kind: 'builtin_head', target: 'model_male', sha256: sha, byteSize: 1, storageRef: 'p', status: 'verified' }),
    );
    await expect(
      withContext(db, { scope: 'system' }, (tx) => tx.update(facePacks).set({ status: 'installed' }).where(eq(facePacks.id, a))),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'check_violation');
    await withContext(db, { scope: 'system' }, (tx) => tx.update(facePacks).set({ status: 'installed', commercialUse: true }).where(eq(facePacks.id, a)));
    await expect(
      withContext(db, { scope: 'system' }, (tx) =>
        tx.insert(facePacks).values({ id: newId(), kind: 'builtin_head', target: 'model_male', sha256: sha, byteSize: 1, storageRef: 'q', status: 'installed', commercialUse: true }),
      ),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'unique_violation');
  });

  it('stores no face processing of a patient without the consent it relied on (0310)', async () => {
    const isCheck = (e: unknown) => dbErrorCode(e) === 'check_violation';
    const system = <T>(fn: (tx: Tx) => Promise<T>) => withContext(db, { scope: 'system' }, fn);
    // Reconstructions of patients and Face AI / Photo AI analyses.
    await expect(system((tx) => tx.insert(faceReconstructions).values({ id: newId(), organizationId: orgA, clinicId: clinicA, patientId: patientA, source: 'patient_photos' }))).rejects.toSatisfy(isCheck);
    await expect(system((tx) => tx.insert(faceAnalyses).values({ id: newId(), organizationId: orgA, clinicId: clinicA, patientId: patientA, kind: 'face_ai' }))).rejects.toSatisfy(isCheck);
    const analysis = newId();
    await system((tx) => tx.insert(faceAnalyses).values({ id: analysis, organizationId: orgA, clinicId: clinicA, patientId: patientA, consentId: consentA, kind: 'photo_check' }));
    // The legacy mark is for rows created before the rule only: never on a new row, never added later.
    await expect(
      system((tx) => tx.insert(faceAnalyses).values({ id: newId(), organizationId: orgA, clinicId: clinicA, patientId: patientA, kind: 'face_ai', consentLegacy: true })),
    ).rejects.toSatisfy(isCheck);
    await expect(
      system((tx) => tx.insert(faceReconstructions).values({ id: newId(), organizationId: orgA, clinicId: clinicA, patientId: patientA, source: 'patient_scan', consentLegacy: true })),
    ).rejects.toSatisfy(isCheck);
    await expect(system((tx) => tx.update(faceAnalyses).set({ consentLegacy: true, consentId: null }).where(eq(faceAnalyses.id, analysis)))).rejects.toSatisfy(isCheck);
    await expect(system((tx) => tx.update(faceReconstructions).set({ consentLegacy: true }).where(eq(faceReconstructions.id, reconA)))).rejects.toSatisfy(isCheck);
    // Built-in heads are not about a patient and need none.
    const [head] = await system((tx) => tx.select({ consentId: faceReconstructions.consentId, legacy: faceReconstructions.consentLegacy }).from(faceReconstructions).where(eq(faceReconstructions.id, builtin)));
    expect(head).toEqual({ consentId: null, legacy: false });
  });
});
