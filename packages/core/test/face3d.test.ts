import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { facePacks, faceReconstructions, newId, withContext } from '@af/db';
import { runPackInstall, runReconstruction, writeZip, type Face3dServices } from '../src/index';
import { face3dFakes, insertPatientWithFaceConsent, type Face3dFakes } from './face3d-fakes';
import { auditCount, call, createHarness, expectCode, makeFounder, signIn, stepUp, STRONG_PASSWORD, type Harness, type Session } from './harness';

/** Build 3B · 3D faces: engine control, licensed packs, built-in heads, reconstructions (integration, PostgreSQL 17). */
let h: Harness;
let f: Face3dFakes;
let founder: Session;
let owner: Session;
let reception: Session;
let orgId: string;
let clinicId: string;
let otherOrg: string;
let otherClinic: string;

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

async function storedPack(kind: 'anatomy' | 'builtin_head' | 'ar_layer', target: string, bytes: Uint8Array, licence: Record<string, unknown> = {}): Promise<string> {
  const ref = await f.storage.put({ organizationId: null, purpose: 'face3d_pack', name: `pack-${target}`, contentType: 'application/zip', bytes, sha256: sha(bytes) });
  const id = newId();
  await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.insert(facePacks).values({ id, kind, target, sha256: sha(bytes), byteSize: bytes.byteLength, storageRef: ref, licence, fileName: `${target}.zip`, createdBy: founder.userId }),
  );
  return id;
}

async function recon(org: string, clinic: string, requestedBy: string, source: 'patient_photos' | 'patient_scan' = 'patient_photos'): Promise<string> {
  const front = new Uint8Array([1, 2, 3]);
  const ref = await f.storage.put({ organizationId: org, purpose: 'face3d_result', name: 'in/front.jpg', contentType: 'image/jpeg', bytes: front, sha256: sha(front) });
  const id = newId();
  const { patientId, consentId } = await insertPatientWithFaceConsent(h.services.db, org);
  await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.insert(faceReconstructions).values({ id, organizationId: org, clinicId: clinic, patientId, consentId, source, requestedBy, inputs: [{ role: source === 'patient_scan' ? 'scan' : 'front', objectId: ref, sha256: sha(front), byteSize: 3 }] }),
  );
  return id;
}

type Pack = { id: string; status: string; commercialUse: boolean; errorCode: string | null; verification: Record<string, unknown> | null };
type Recon = { id: string; state: string; fidelity: string | null; layers: { id: string; status: string }[]; errorCode: string | null; anatomyOutdated: boolean; deletedAt: string | null };

beforeAll(async () => {
  h = await createHarness('face3d');
  f = face3dFakes();
  (h.services as { face3d?: Face3dServices }).face3d = f.services;
  founder = await makeFounder(h);
  const ents = [
    { key: 'module.studio_3d', enabled: true },
    { key: 'module.ar_live', enabled: true },
  ];
  const plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'studio', name: 'Studio', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, status: 'active', entitlements: ents }, { session: founder });
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(h, 'platform.organization.create', { name: 'Clínica Aurora', clinics: [{ name: 'Centro' }], owner: { email: 'owner@aurora3d.com.br', displayName: 'Owner' } }, { session: founder });
  orgId = o.organizationId;
  clinicId = o.clinicIds[0]!;
  await call(h, 'platform.subscription.create', { organizationId: orgId, planId: plan.id, billingCycle: 'monthly' }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Owner', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@aurora3d.com.br');
  const roles = await call<{ items: { id: string; systemKey: string | null }[] }>(h, 'team.role.list', {}, { session: owner, tenant: { orgId } });
  const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'rec@aurora3d.com.br', roleId: roles.items.find((r) => r.systemKey === 'reception')!.id, clinicIds: [clinicId] }, { session: owner, tenant: { orgId } });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(inv.link)![1]!, displayName: 'Rita', password: STRONG_PASSWORD });
  reception = await signIn(h, 'rec@aurora3d.com.br');
  const other = await call<{ organizationId: string; clinicIds: string[] }>(h, 'platform.organization.create', { name: 'Outra', clinics: [{ name: 'Unidade X' }], owner: { email: 'o@outra.com', displayName: 'Outra Owner' } }, { session: founder });
  otherOrg = other.organizationId;
  otherClinic = other.clinicIds[0]!;
});
afterAll(() => h.close());

describe('the Founder controls the 3D engine (law 15)', () => {
  it('reports the engine, pauses intake and stops everything, audited', async () => {
    const status = await call<{ configured: boolean; reachable: boolean; intakePaused: boolean }>(h, 'platform.face_engine.status', {}, { session: founder });
    expect(status).toMatchObject({ configured: true, reachable: true, intakePaused: false });
    await call(h, 'platform.face_engine.intake', { paused: true, reason: 'Manutenção do servidor' }, { session: founder });
    expect(f.engine.intakePaused).toBe(true);
    await call(h, 'platform.face_engine.intake', { paused: false, reason: 'Manutenção concluída' }, { session: founder });
    const queued = await recon(orgId, clinicId, owner.userId);
    const out = await call<{ cancelledRecords: number }>(h, 'platform.face_engine.cancel_all', { reason: 'Gasto inesperado' }, { session: founder });
    expect(out.cancelledRecords).toBeGreaterThanOrEqual(1);
    const [row] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, queued)));
    expect(row!.state).toBe('cancelled');
    expect(await auditCount(h, { action: 'platform.face_engine.cancel_all', outcome: 'success' })).toBe(1);
  });

  it('nobody else may touch the engine, and an unreachable engine is reported, not hidden', async () => {
    await expectCode(call(h, 'platform.face_engine.intake', { paused: true, reason: 'tentativa' }, { session: owner }), 'permission_denied');
    f.engine.down = true;
    const status = await call<{ reachable: boolean; errorCode: string }>(h, 'platform.face_engine.status', {}, { session: founder });
    expect(status).toMatchObject({ reachable: false, errorCode: 'engine_unreachable' });
    await expectCode(call(h, 'platform.face_engine.intake', { paused: true, reason: 'engine down' }, { session: founder }), 'face_engine_unavailable');
    f.engine.down = false;
  });
});

describe('licensed packs: upload → verify → install → retire', () => {
  it('nothing is installed: every pack layer is "not_installed" and the models are not offered', async () => {
    const layers = await call<{ items: { id: string; status: string }[] }>(h, 'face3d.layer.list', {}, { session: owner, tenant: { orgId, clinicId } });
    expect(layers.items.filter((l) => l.status !== 'not_installed').map((l) => l.id)).toEqual(['skin', 'planned_points']);
    const models = await call<{ items: { id: string; status: string }[] }>(h, 'face3d.builtin.list', {}, { session: owner, tenant: { orgId, clinicId } });
    expect(models.items.map((m) => m.status)).toEqual(['not_installed', 'not_installed']);
    const packs = await call<{ layerId: string; status: string }[]>(h, 'anatomy.layer_packs.list', { platform: 'ios_arkit_face' }, { session: owner, tenant: { orgId, clinicId } });
    expect(packs).toHaveLength(10);
    expect(packs.every((p) => p.status === 'not_installed')).toBe(true);
  });

  it('refuses a pack whose licence does not allow commercial use', async () => {
    const id = await storedPack('anatomy', 'anatomy', new Uint8Array([1, 2, 3, 4]));
    f.engine.verifyResult = { kind: 'anatomy', ok: true, licence: { id: 'cc-by-nc', commercialUse: false }, commercialUse: false, layers: ['muscles'], problems: [] };
    const p = await call<Pack>(h, 'platform.face_pack.verify', { packId: id }, { session: founder });
    expect(p).toMatchObject({ status: 'rejected', commercialUse: false, errorCode: 'licence_not_commercial' });
    await expectCode(call(h, 'platform.face_pack.install', { packId: id }, { session: founder }), 'face_pack_state');
    f.engine.verifyResult = null;
  });

  it('installs an anatomy pack through the engine and bakes the web AR layers', async () => {
    const id = await storedPack('anatomy', 'anatomy', new Uint8Array([9, 9, 9, 9, 9]));
    const verified = await call<Pack>(h, 'platform.face_pack.verify', { packId: id }, { session: founder });
    expect(verified).toMatchObject({ status: 'verified', commercialUse: true });
    const installing = await call<Pack>(h, 'platform.face_pack.install', { packId: id }, { session: founder });
    expect(installing.status).toBe('installing');
    expect(f.enqueued.at(-1)).toEqual({ kind: 'pack', id });
    await expect(runPackInstall(h.services, id, founder.userId)).resolves.toEqual({ status: 'installed' });
    const layers = await call<{ items: { id: string; status: string }[] }>(h, 'face3d.layer.list', {}, { session: owner, tenant: { orgId, clinicId } });
    expect(layers.items.filter((l) => l.status === 'installed').map((l) => l.id)).toEqual(['muscles', 'arteries']);
    const web = await call<{ layerId: string; status: string; downloadURL?: string; sha256?: string }[]>(h, 'anatomy.layer_packs.list', { platform: 'web_mediapipe_face' }, { session: owner, tenant: { orgId, clinicId } });
    const muscles = web.find((p) => p.layerId === 'muscles')!;
    expect(muscles).toMatchObject({ status: 'installed', sha256: sha(new TextEncoder().encode('zip:muscles')) });
    expect(muscles.downloadURL).toMatch(/^https:\/\/storage\.test\//);
    const ios = await call<{ status: string }[]>(h, 'anatomy.layer_packs.list', {}, { session: owner, tenant: { orgId, clinicId } });
    expect(ios.every((p) => p.status === 'not_installed')).toBe(true);
  });

  it('accepts an ARKit texture pack for the iOS mirror only with valid checksums and a commercial licence', async () => {
    const manifest = { layerId: 'muscles', version: '1.0.0', uvLayout: 'arkit_face_v1', texture: 'texture.png', textureSHA256: sha(PNG), licence: 'Vendor 2026' };
    const good = writeZip([
      { name: 'pack.json', data: new TextEncoder().encode(JSON.stringify(manifest)) },
      { name: 'texture.png', data: PNG },
    ]);
    const bad = writeZip([
      { name: 'pack.json', data: new TextEncoder().encode(JSON.stringify({ ...manifest, textureSHA256: '0'.repeat(64) })) },
      { name: 'texture.png', data: PNG },
    ]);
    const badId = await storedPack('ar_layer', 'arkit_face_v1:muscles', bad, { commercialUse: true, attribution: 'Vendor' });
    expect((await call<Pack>(h, 'platform.face_pack.verify', { packId: badId }, { session: founder })).status).toBe('rejected');
    const goodId = await storedPack('ar_layer', 'arkit_face_v1:muscles', good, { commercialUse: true, attribution: 'Vendor 2026' });
    expect((await call<Pack>(h, 'platform.face_pack.verify', { packId: goodId }, { session: founder })).status).toBe('verified');
    expect((await call<Pack>(h, 'platform.face_pack.install', { packId: goodId }, { session: founder })).status).toBe('installed');
    const ios = await call<{ layerId: string; status: string; licence?: string; byteSize?: number }[]>(h, 'anatomy.layer_packs.list', { platform: 'ios_arkit_face' }, { session: owner, tenant: { orgId, clinicId } });
    expect(ios.find((p) => p.layerId === 'muscles')).toMatchObject({ status: 'installed', licence: 'Vendor 2026', byteSize: good.byteLength });
    // Reception has no AR permission.
    await expectCode(call(h, 'anatomy.layer_packs.list', {}, { session: reception, tenant: { orgId, clinicId } }), 'permission_denied');
  });
});

describe('built-in reference heads', () => {
  it('processes an installed head on request only, meters it and serves it to every clinic', async () => {
    await expectCode(call(h, 'platform.face_builtin.process', { modelId: 'model_female' }, { session: founder }), 'builtin_not_installed');
    const id = await storedPack('builtin_head', 'model_female', new Uint8Array([7, 7, 7]));
    await call(h, 'platform.face_pack.verify', { packId: id }, { session: founder });
    f.engine.verifyResult = null;
    // The fake engine reports the anatomy kind for verify; a built-in head must hold the expected id.
    const [packRow] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(facePacks).where(eq(facePacks.id, id)));
    expect(packRow!.status).toBe('rejected');
    f.engine.verifyResult = { kind: 'builtin_head', ok: true, headId: 'model_female', licence: { commercialUse: true, attribution: 'Vendor' }, commercialUse: true, problems: [] };
    await call(h, 'platform.face_pack.verify', { packId: id }, { session: founder });
    f.engine.verifyResult = null;
    await call(h, 'platform.face_pack.install', { packId: id }, { session: founder });
    await runPackInstall(h.services, id, founder.userId);
    const started = await call<Recon>(h, 'platform.face_builtin.process', { modelId: 'model_female' }, { session: founder });
    expect(started.state).toBe('queued');
    await expectCode(call(h, 'platform.face_builtin.process', { modelId: 'model_female' }, { session: founder }), 'reconstruction_state');
    await expect(runReconstruction(h.services, started.id, { pollMs: 1000, sleep: () => Promise.resolve() })).resolves.toEqual({ state: 'succeeded' });
    const models = await call<{ items: { id: string; status: string; head: { headUrl: string; layers: { id: string; url: string | null }[] } | null; reconstruction: Recon | null }[] }>(
      h,
      'face3d.builtin.list',
      {},
      { session: owner, tenant: { orgId, clinicId } },
    );
    const female = models.items.find((m) => m.id === 'model_female')!;
    expect(female.status).toBe('ready');
    expect(female.reconstruction).toMatchObject({ fidelity: 'reference', anatomyOutdated: false });
    expect(female.head!.headUrl).toMatch(/storage\.test/);
    expect(female.head!.layers.find((l) => l.id === 'muscles')!.url).toMatch(/storage\.test/);
    expect(female.head!.layers.find((l) => l.id === 'nerves')!.url).toBeNull();
    // Metered once, to the platform (no organisation).
    const ledger = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ n: number; org: string | null }>(sql`select count(*)::int as n, max(organization_id::text) as org from spend_ledger where source_id = ${started.id}`),
    );
    expect(ledger.rows[0]).toEqual({ n: 1, org: null });
    expect(f.engine.jobs.size).toBeGreaterThan(0);
    expect([...f.engine.jobs.values()].at(-1)!.orgId).toBe('00000000-0000-0000-0000-000000000000');
  });
});

describe('reconstructions of a clinic', () => {
  it('runs, stores encrypted results, meters once and reports progress', async () => {
    const id = await recon(orgId, clinicId, owner.userId, 'patient_scan');
    await expect(runReconstruction(h.services, id, { sleep: () => Promise.resolve() })).resolves.toEqual({ state: 'succeeded' });
    await expect(runReconstruction(h.services, id, { sleep: () => Promise.resolve() })).resolves.toEqual({ state: 'succeeded' });
    const got = await call<Recon & { summary: Record<string, unknown>; head: { headUrl: string } }>(h, 'face3d.reconstruction.get', { reconstructionId: id, include: 'head' }, { session: owner, tenant: { orgId, clinicId } });
    expect(got).toMatchObject({ state: 'succeeded', fidelity: 'precise' });
    expect(got.summary).toMatchObject({ measurements: { bizygomaticMm: 131.2 } });
    const [row] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, id)));
    expect(row!.summaryCt).not.toContain('131.2');
    const ledger = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from spend_ledger where source_id = ${id}`));
    expect(ledger.rows[0]!.n).toBe(1);
    const progress = f.events.filter((e) => e.kind === 'progress' && (e.payload as { reconstructionId: string }).reconstructionId === id);
    expect(progress.map((e) => (e.payload as { state: string }).state)).toEqual(expect.arrayContaining(['submitted', 'running', 'storing']));
    expect(f.events.some((e) => e.kind === 'finished' && (e.payload as { reconstructionId: string; state: string }).state === 'succeeded')).toBe(true);
    expect(await auditCount(h, { action: 'face3d.reconstruction.get' })).toBeGreaterThan(0);
  });

  it('keeps the quality gate reasons when the engine rejects the photos, and does not charge', async () => {
    const id = await recon(orgId, clinicId, owner.userId);
    f.engine.failNext = { code: 'quality_rejected', details: { photos: [{ view: 'front', reasons: ['Iluminação irregular'] }] } };
    await expect(runReconstruction(h.services, id, { sleep: () => Promise.resolve() })).resolves.toEqual({ state: 'failed' });
    f.engine.failNext = null;
    const got = await call<Recon & { errorDetails: Record<string, unknown> }>(h, 'face3d.reconstruction.get', { reconstructionId: id }, { session: owner, tenant: { orgId, clinicId } });
    expect(got).toMatchObject({ state: 'failed', errorCode: 'quality_rejected', errorDetails: { photos: [{ view: 'front' }] } });
    const ledger = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from spend_ledger where source_id = ${id}`));
    expect(ledger.rows[0]!.n).toBe(0);
  });

  it('cancels before the engine starts, and nothing is submitted', async () => {
    const id = await recon(orgId, clinicId, owner.userId);
    const before = f.engine.jobs.size;
    const out = await call<Recon>(h, 'face3d.reconstruction.cancel', { reconstructionId: id }, { session: owner, tenant: { orgId, clinicId } });
    expect(out.state).toBe('cancelled');
    await expect(runReconstruction(h.services, id)).resolves.toEqual({ state: 'cancelled' });
    expect(f.engine.jobs.size).toBe(before);
    await expectCode(call(h, 'face3d.reconstruction.cancel', { reconstructionId: id }, { session: owner, tenant: { orgId, clinicId } }), 'reconstruction_state');
  });

  it('deletes by soft delete, restores, and exports (LGPD) with step-up', async () => {
    const id = await recon(orgId, clinicId, owner.userId);
    await runReconstruction(h.services, id, { sleep: () => Promise.resolve() });
    h.advance(11 * 60_000); // past the step-up window of the sign-in
    await expectCode(call(h, 'face3d.reconstruction.delete', { reconstructionId: id, reason: 'Pedido da paciente' }, { session: owner, tenant: { orgId, clinicId } }), 'step_up_required');
    await stepUp(h, owner);
    const exported = await call<{ files: { name: string; url: string }[]; summary: unknown }>(h, 'face3d.reconstruction.export', { reconstructionId: id }, { session: owner, tenant: { orgId, clinicId } });
    expect(exported.files.map((x) => x.name)).toEqual(expect.arrayContaining(['head.glb', 'measurements.json', 'anatomy/muscles.glb']));
    const deleted = await call<Recon>(h, 'face3d.reconstruction.delete', { reconstructionId: id, reason: 'Pedido da paciente' }, { session: owner, tenant: { orgId, clinicId } });
    expect(deleted.deletedAt).not.toBeNull();
    await expectCode(call(h, 'face3d.reconstruction.get', { reconstructionId: id }, { session: owner, tenant: { orgId, clinicId } }), 'not_found');
    const listed = await call<{ items: Recon[] }>(h, 'face3d.reconstruction.list', { deleted: 'only' }, { session: owner, tenant: { orgId, clinicId } });
    expect(listed.items.map((r) => r.id)).toContain(id);
    await call(h, 'face3d.reconstruction.restore', { reconstructionId: id }, { session: owner, tenant: { orgId, clinicId } });
    const again = await call<Recon & { head: { headUrl: string } }>(h, 'face3d.reconstruction.get', { reconstructionId: id, include: 'head' }, { session: owner, tenant: { orgId, clinicId } });
    expect(again.head.headUrl).toMatch(/storage\.test/);
  });

  it('isolates organisations and denies people without the permission', async () => {
    const foreign = await recon(otherOrg, otherClinic, founder.userId);
    await expectCode(call(h, 'face3d.reconstruction.get', { reconstructionId: foreign }, { session: owner, tenant: { orgId, clinicId } }), 'not_found');
    await expectCode(call(h, 'face3d.reconstruction.list', {}, { session: reception, tenant: { orgId, clinicId } }), 'permission_denied');
    const page = await call<{ items: Recon[]; nextCursor: string | null }>(h, 'face3d.reconstruction.list', { limit: 2 }, { session: owner, tenant: { orgId, clinicId } });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    const next = await call<{ items: Recon[] }>(h, 'face3d.reconstruction.list', { limit: 2, cursor: page.nextCursor }, { session: owner, tenant: { orgId, clinicId } });
    expect(next.items.map((r) => r.id)).not.toContain(page.items[0]!.id);
  });

  it('retiring the anatomy pack retires its AR layers and marks processed heads as outdated', async () => {
    const [installed] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(facePacks).where(sql`kind = 'anatomy' and status = 'installed'`));
    await stepUp(h, founder); // the clock moved past the Founder's step-up window in an earlier test
    await call(h, 'platform.face_pack.retire', { packId: installed!.id, reason: 'Nova versão do fornecedor' }, { session: founder });
    const web = await call<{ status: string }[]>(h, 'anatomy.layer_packs.list', { platform: 'web_mediapipe_face' }, { session: owner, tenant: { orgId, clinicId } });
    expect(web.every((p) => p.status === 'not_installed')).toBe(true);
    const models = await call<{ items: { id: string; reconstruction: Recon | null }[] }>(h, 'face3d.builtin.list', { include: 'none' }, { session: owner, tenant: { orgId, clinicId } });
    expect(models.items.find((m) => m.id === 'model_female')!.reconstruction!.anatomyOutdated).toBe(true);
  });
});
