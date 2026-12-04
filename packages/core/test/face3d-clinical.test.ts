import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { faceAnalyses, facePlannedPoints, faceReconstructions, newId, patientPhotos, storedObjects, withContext } from '@af/db';
import { PlatformObjectStore, runAnalysis, runReconstruction, type Face3dServices } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { face3dFakes, type Face3dFakes } from './face3d-fakes';
import { auditCount, call, createHarness, expectCode, type Harness, type Session } from './harness';

/**
 * Build 3B · the 3D modules on the clinical records (PostgreSQL 17): 3D from photos and TrueDepth scans with
 * consent and the plan's allowance, the Studio's data, the Smart Face Map through to the clinical record,
 * Beauty Evolution, Face AI and Photo AI.
 */
let h: Harness;
let f: Face3dFakes;
let c: ClinicFixture;
let pro: Session;
let patientId: string;
let sessionId: string;
let photoFront: string;
let photoFrown: string;
let subscriptionId: string;
const BRL = (amountCents: number) => ({ amountCents, currency: 'BRL' });
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const HEAD = new Uint8Array(readFileSync(join(import.meta.dirname, '../../../apps/web/e2e/fixtures/face3d/synthetic_head.glb')));
const fast = { sleep: () => Promise.resolve(), pollMs: 1000 };

type Recon = { id: string; state: string; source: string };

async function storedPhoto(angle: 'front' | 'left_45' | 'right_45', expression: 'neutral' | 'frown' = 'neutral'): Promise<string> {
  const bytes = new TextEncoder().encode(`jpeg ${angle} ${expression} ${newId()}`);
  const objectId = await new PlatformObjectStore(h.services).put({ organizationId: c.orgId, purpose: 'face3d_result', name: 'photo.jpg', contentType: 'image/jpeg', bytes, sha256: sha(bytes) });
  const id = newId();
  await withContext(h.services.db, { scope: 'system' }, async (tx) => {
    await tx.update(storedObjects).set({ kind: 'patient_photo', patientId, clinicId: c.clinicId }).where(eq(storedObjects.id, objectId));
    await tx.insert(patientPhotos).values({ id, organizationId: c.orgId, clinicId: c.clinicId, patientId, objectId, angle, expression, takenAt: new Date() });
  });
  return id;
}

async function storedScan(): Promise<string> {
  const bytes = new TextEncoder().encode(`afscan ${newId()}`);
  const objectId = await new PlatformObjectStore(h.services).put({ organizationId: c.orgId, purpose: 'face3d_result', name: 'scan.afscan', contentType: 'application/zip', bytes, sha256: sha(bytes) });
  await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(storedObjects).set({ kind: 'scan_package', patientId, clinicId: c.clinicId }).where(eq(storedObjects.id, objectId)));
  return objectId;
}

beforeAll(async () => {
  h = await createHarness('face3d-clinical');
  f = face3dFakes();
  // The platform's own encrypted object storage (not the fakes' in-memory store) and the platform's events.
  (h.services as { face3d?: Face3dServices }).face3d = { ...f.services, storage: undefined, events: undefined };
  f.engine.fileOverrides = {
    'head.glb': HEAD,
    'landmarks.json': new TextEncoder().encode(JSON.stringify({ named: { glabella: [0, 0.03, 0.1] } })),
    'regions.json': null,
    'regions.u8': null,
  };
  c = await clinicFixture(h);
  const plan = await call<{ id: string }>(
    h,
    'platform.plan.create',
    {
      code: 'studio-3d-clinic',
      name: 'Studio',
      priceMonthlyCents: 29_900,
      priceAnnualCents: 299_000,
      status: 'active',
      entitlements: [
        { key: 'module.studio_3d', enabled: true },
        { key: 'module.face_ai', enabled: true },
        { key: 'module.photo_ai', enabled: true },
        { key: 'limit.reconstructions_3d_month', enabled: true, limitValue: 3 },
      ],
    },
    { session: c.founder },
  );
  subscriptionId = (await call<{ id: string }>(h, 'platform.subscription.create', { organizationId: c.orgId, planId: plan.id, billingCycle: 'monthly' }, { session: c.founder })).id;
  pro = await c.member('professional', 'rafael@clinic3d.com', 'Dr. Rafael');
  patientId = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Helena Duarte', responsibleProfessionalId: pro.userId }, { session: pro, tenant: c.tenant })).id;
  sessionId = (await call<{ id: string }>(h, 'sessions.create', { patientId, startsAt: new Date().toISOString(), procedureSummary: 'Toxina e preenchimento' }, { session: pro, tenant: c.tenant })).id;
  photoFront = await storedPhoto('front');
  photoFrown = await storedPhoto('front', 'frown');
});
afterAll(() => h.close());

describe('3D from photos and scans', () => {
  it('needs the patient’s consent for 3D face capture, then queues the metered reconstruction', async () => {
    await expectCode(call(h, 'face3d.reconstruction.create_from_photos', { patientId, photos: { front: photoFront }, confirmedPrice: null }, { session: pro, tenant: c.tenant }), 'consent_required');
    await call(h, 'consents.record', { patientId, purpose: 'face_capture', textVersion: '2026-11' }, { session: pro, tenant: c.tenant });
    const left = await storedPhoto('left_45');
    // No price is set yet: the person saw "no price" and confirmed that; a price they did not see is refused.
    await expectCode(call(h, 'face3d.reconstruction.create_from_photos', { patientId, photos: { front: photoFront, left }, sessionId, confirmedPrice: BRL(1500) }, { session: pro, tenant: c.tenant }), 'price_changed');
    const r = await call<Recon>(h, 'face3d.reconstruction.create_from_photos', { patientId, photos: { front: photoFront, left }, sessionId, confirmedPrice: null }, { session: pro, tenant: c.tenant });
    expect(r).toMatchObject({ state: 'queued', source: 'patient_photos' });
    expect(f.enqueued.at(-1)).toEqual({ kind: 'reconstruction', id: r.id });
    await expect(runReconstruction(h.services, r.id, fast)).resolves.toEqual({ state: 'succeeded' });
    const job = [...f.engine.jobs.values()].at(-1)!;
    expect(job.fileNames.sort()).toEqual(['front', 'left']);
    const n = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ link: string }>(sql`select link from notifications where user_id = ${pro.userId} and category = 'face3d.reconstruction_finished'`));
    expect(n.rows[0]!.link).toBe(`/estudio-3d/${patientId}?rosto=patient_photos&reconstrucao=${r.id}`);
    // Someone else's patient photo is refused.
    await expectCode(call(h, 'face3d.reconstruction.create_from_photos', { patientId, photos: { front: newId() }, confirmedPrice: null }, { session: pro, tenant: c.tenant }), 'not_found');
    // The reconstruction keeps the consent it relied on.
    const [rec] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select({ consentId: faceReconstructions.consentId }).from(faceReconstructions).where(eq(faceReconstructions.id, r.id)));
    expect(rec!.consentId).toBeTruthy();
  });

  it('processes an iPhone TrueDepth scan exactly as the app calls it, once per scan', async () => {
    // Before the price is set the screens can only say that it costs; afterwards they show the amount.
    expect(await call(h, 'face3d.reconstruction.price', {}, { session: pro, tenant: c.tenant })).toMatchObject({ unitPrice: null });
    await call(h, 'platform.usage_price.set', { meterKey: 'face3d.reconstruction', unitPriceCents: 1500, perQuantity: 1 }, { session: c.founder });
    expect(await call(h, 'face3d.reconstruction.price', {}, { session: pro, tenant: c.tenant })).toMatchObject({ unitPrice: { amountCents: 1500, currency: 'BRL' } });
    await call(h, 'platform.usage_price.set', { meterKey: 'face_ai.analysis', unitPriceCents: 900, perQuantity: 3 }, { session: c.founder });
    expect(await call(h, 'face_ai.photo.check_price', {}, { session: pro, tenant: c.tenant })).toMatchObject({ unitPrice: { amountCents: 300, currency: 'BRL' } });
    const scanId = await storedScan();
    // The price of processing this scan is known before the tap (law 15).
    expect(await call(h, 'scans.price', { scanId }, { session: pro, tenant: c.tenant })).toMatchObject({ unitPrice: BRL(1500), existingJob: null });
    // A client that sends the price it showed is refused when the price changed; the iPhone app sends none.
    await expectCode(call(h, 'scans.process', { scanId, confirmedPrice: BRL(1200) }, { session: pro, tenant: c.tenant }), 'price_changed');
    const first = await call<{ jobId: string; scanId: string; state: string; estimatedCost: { amountCents: number; currency: string } }>(h, 'scans.process', { scanId }, { session: pro, tenant: c.tenant });
    expect(first).toMatchObject({ scanId, state: 'queued', estimatedCost: { amountCents: 1500, currency: 'BRL' } });
    const again = await call<{ jobId: string }>(h, 'scans.process', { scanId }, { session: pro, tenant: c.tenant });
    expect(again.jobId).toBe(first.jobId);
    // Tapping again costs nothing: the price endpoint says so.
    expect(await call(h, 'scans.price', { scanId }, { session: pro, tenant: c.tenant })).toMatchObject({ unitPrice: BRL(1500), existingJob: { jobId: first.jobId, state: 'queued' } });
    await expectCode(call(h, 'scans.price', { scanId: newId() }, { session: pro, tenant: c.tenant }), 'not_found');
    await runReconstruction(h.services, first.jobId, fast);
    expect((await call<{ state: string }>(h, 'scans.process', { scanId }, { session: pro, tenant: c.tenant })).state).toBe('done');
    await expectCode(call(h, 'scans.process', { scanId: newId() }, { session: pro, tenant: c.tenant }), 'not_found');
  });

  it('stops at the plan’s monthly allowance of reconstructions', async () => {
    await expectCode(call(h, 'face3d.reconstruction.create_from_photos', { patientId, photos: { front: photoFront }, confirmedPrice: null }, { session: pro, tenant: c.tenant }), 'price_changed');
    await call<Recon>(h, 'face3d.reconstruction.create_from_photos', { patientId, photos: { front: photoFront }, confirmedPrice: BRL(1500) }, { session: pro, tenant: c.tenant });
    await expectCode(call(h, 'face3d.reconstruction.create_from_photos', { patientId, photos: { front: photoFront }, confirmedPrice: BRL(1500) }, { session: pro, tenant: c.tenant }), 'spend_limit_reached');
  });

  it('gives the Studio the patient, the face sources with their heads and the sessions', async () => {
    const s = await call<{ patient: { name: string }; consent: { faceCapture: boolean }; sources: { id: string; status: string; head: { headUrl: string } | null }[]; sessions: { id: string }[] }>(
      h,
      'face3d.studio.patient',
      { patientId },
      { session: pro, tenant: c.tenant },
    );
    expect(s.patient.name).toBe('Helena Duarte');
    expect(s.consent.faceCapture).toBe(true);
    expect(s.sources.map((x) => `${x.id}:${x.status}`)).toEqual(['patient_scan:ready', 'patient_photos:ready', 'model_female:not_installed', 'model_male:not_installed']);
    expect(s.sources[0]!.head!.headUrl).toContain('/v1/files/');
    expect(s.sessions.map((x) => x.id)).toContain(sessionId);
  });

  it('compares two heads of the patient (Beauty Evolution) and caches the result', async () => {
    const list = await call<{ items: (Recon & { sessionId: string | null })[] }>(h, 'face3d.reconstruction.by_patient', { patientId }, { session: pro, tenant: c.tenant });
    const done = list.items.filter((r) => r.state === 'succeeded');
    const evo = await call<{ totalVolumeMl: number; displacement: string; regions: unknown[] }>(h, 'face3d.evolution.compare', { patientId, baselineId: done[1]!.id, compareId: done[0]!.id }, { session: pro, tenant: c.tenant });
    expect(Math.abs(evo.totalVolumeMl)).toBeLessThan(1e-6);
    expect(Buffer.from(evo.displacement, 'base64').byteLength % 4).toBe(0);
    const again = await call<{ displacement: string }>(h, 'face3d.evolution.compare', { patientId, baselineId: done[1]!.id, compareId: done[0]!.id }, { session: pro, tenant: c.tenant });
    expect(again.displacement).toBe(evo.displacement);
    const cached = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from face_comparisons where patient_id = ${patientId}`));
    expect(cached.rows[0]!.n).toBe(1);
    await expectCode(call(h, 'face3d.evolution.compare', { patientId, baselineId: done[0]!.id, compareId: done[0]!.id }, { session: pro, tenant: c.tenant }), 'validation_failed');
    // Beauty Evolution is part of the 3D Studio: without the module in the plan it is refused, like the Studio.
    await call(h, 'platform.subscription.set_overrides', { subscriptionId, overrides: [{ key: 'module.studio_3d', enabled: false, reason: 'teste' }] }, { session: c.founder });
    try {
      const denied = await call(h, 'face3d.evolution.compare', { patientId, baselineId: done[1]!.id, compareId: done[0]!.id }, { session: pro, tenant: c.tenant }).catch((e: unknown) => e);
      expect(denied).toMatchObject({ code: 'permission_denied', details: { entitlement: 'module.studio_3d' } });
      await expectCode(call(h, 'face3d.studio.patient', { patientId }, { session: pro, tenant: c.tenant }), 'permission_denied');
    } finally {
      await call(h, 'platform.subscription.set_overrides', { subscriptionId, overrides: [] }, { session: c.founder });
    }
    await call(h, 'face3d.evolution.compare', { patientId, baselineId: done[1]!.id, compareId: done[0]!.id }, { session: pro, tenant: c.tenant });
  });
});

describe('Smart Face Map', () => {
  type Point = { id: string; label: string; status: string; productKind: string; sites: number[][]; quantity: { value: number; unit: string }; plannedBy: string | null };
  const anchor = { vertices: [0, 1, 2], barycentric: [0.4, 0.3, 0.3], depthMm: 2 };

  it('plans labelled points per family, with ARKit sites for the iPhone mirror', async () => {
    const list = await call<{ items: Recon[] }>(h, 'face3d.reconstruction.by_patient', { patientId }, { session: pro, tenant: c.tenant });
    const head = list.items.find((r) => r.state === 'succeeded')!;
    const t1 = await call<Point>(h, 'treatment_plans.points.create', { sessionId, regionId: 'glabella', side: 'midline', productKind: 'toxin', productName: 'Toxina A', quantity: { value: 4, unit: 'U' }, depth: 'intramuscular', anchor, reconstructionId: head.id }, { session: pro, tenant: c.tenant });
    const t2 = await call<Point>(h, 'treatment_plans.points.create', { sessionId, regionId: 'crows_feet', side: 'left', productKind: 'toxin', quantity: { value: 3, unit: 'U' }, anchor }, { session: pro, tenant: c.tenant });
    const f1 = await call<Point>(h, 'treatment_plans.points.create', { sessionId, regionId: 'upper_lip', side: 'midline', productKind: 'skinbooster', quantity: { value: 0.4, unit: 'ml' }, anchor }, { session: pro, tenant: c.tenant });
    expect([t1.label, t2.label, f1.label]).toEqual(['T1', 'T2', 'S1']);
    expect(t1.sites).toHaveLength(1);
    expect(t1.sites[0]!.every(Number.isFinite)).toBe(true);
    expect(t2.sites).toEqual([]);
    // The iPhone app gets its own product kinds (unknown ones as "other") and the planner's name.
    const ios = await call<Point[]>(h, 'treatment_plans.points.list', { sessionId }, { session: pro, tenant: c.tenant });
    expect(ios.map((p) => `${p.label}:${p.productKind}`)).toEqual(['T1:toxin', 'T2:toxin', 'S1:other']);
    expect(ios[0]!.plannedBy).toBe('Dr. Rafael');
    const web = await call<Point[]>(h, 'treatment_plans.points.list', { sessionId, client: 'web' }, { session: pro, tenant: c.tenant });
    expect(web[2]!.productKind).toBe('skinbooster');
    // Clinical content is sealed.
    const [raw] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(facePlannedPoints).where(eq(facePlannedPoints.id, t1.id)));
    expect(raw!.contentCt).not.toContain('Toxina');
  });

  it('edits and removes points; a change of family takes the next label', async () => {
    const points = await call<Point[]>(h, 'treatment_plans.points.list', { sessionId, client: 'web' }, { session: pro, tenant: c.tenant });
    const s1 = points.find((p) => p.label === 'S1')!;
    const changed = await call<Point>(h, 'treatment_plans.points.update', { pointId: s1.id, productKind: 'filler', quantity: { value: 0.5, unit: 'ml' } }, { session: pro, tenant: c.tenant });
    expect(changed).toMatchObject({ label: 'F1', productKind: 'filler', quantity: { value: 0.5, unit: 'ml' } });
    const extra = await call<Point>(h, 'treatment_plans.points.create', { sessionId, regionId: 'chin', side: 'midline', productKind: 'filler', quantity: { value: 1, unit: 'ml' }, anchor }, { session: pro, tenant: c.tenant });
    expect(extra.label).toBe('F2');
    await call(h, 'treatment_plans.points.remove', { pointId: extra.id, reason: 'Paciente preferiu adiar' }, { session: pro, tenant: c.tenant });
    expect((await call<Point[]>(h, 'treatment_plans.points.list', { sessionId }, { session: pro, tenant: c.tenant })).map((p) => p.label)).toEqual(['T1', 'T2', 'F1']);
    // A removal is undone with its own audited action; a point that is not removed cannot be restored.
    const back = await call<Point>(h, 'treatment_plans.points.restore', { pointId: extra.id }, { session: pro, tenant: c.tenant });
    expect(back).toMatchObject({ id: extra.id, label: 'F2' });
    expect((await call<Point[]>(h, 'treatment_plans.points.list', { sessionId }, { session: pro, tenant: c.tenant })).map((p) => p.label)).toEqual(['T1', 'T2', 'F1', 'F2']);
    await expectCode(call(h, 'treatment_plans.points.restore', { pointId: extra.id }, { session: pro, tenant: c.tenant }), 'invalid_state');
    await expectCode(call(h, 'treatment_plans.points.restore', { pointId: '00000000-0000-4000-8000-000000000000' }, { session: pro, tenant: c.tenant }), 'not_found');
    await expectCode(call(h, 'treatment_plans.points.remove', { pointId: extra.id }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await call(h, 'treatment_plans.points.remove', { pointId: extra.id, reason: 'Paciente preferiu adiar' }, { session: pro, tenant: c.tenant });
    expect(await auditCount(h, { action: 'treatment_plans.points.restore', outcome: 'success' })).toBe(1);
  });

  it('becomes a record only through the clinical record the professional saves', async () => {
    // The professional picks the lots (records always register them).
    const toxin = await call<{ id: string }>(h, 'stock.products.create', { kind: 'toxin', name: 'Toxina A 100U', stockUnit: 'U', quantityPerPackage: 100 }, { session: c.owner, tenant: c.tenant });
    const expiresOn = new Date(Date.now() + 300 * 86_400_000).toISOString().slice(0, 10);
    const lot = await call<{ id: string }>(h, 'stock.lots.receive', { productId: toxin.id, code: 'TX-88A1', expiresOn, packages: 1 }, { session: c.owner, tenant: c.tenant });
    for (const p of (await call<Point[]>(h, 'treatment_plans.points.list', { sessionId, client: 'web' }, { session: pro, tenant: c.tenant })).filter((x) => x.productKind === 'toxin')) {
      await call(h, 'treatment_plans.points.update', { pointId: p.id, productId: toxin.id, lotId: lot.id }, { session: pro, tenant: c.tenant });
    }
    const draft = await call<{ applications: { id: string; region: { id: string; side: string }; productKind: string }[] }>(h, 'treatment_plans.points.record_draft', { sessionId }, { session: pro, tenant: c.tenant });
    expect(draft.applications.map((a) => a.region.id)).toEqual(['glabella', 'crows_feet', 'upper_lip']);
    const { __effects, ...input } = draft;
    void __effects;
    await call(h, 'records.create', { ...input, applications: draft.applications.slice(0, 2), transcript: 'Aplicado conforme planejado.' }, { session: pro, tenant: c.tenant }).catch((e: { details?: unknown }) => {
      throw new Error(JSON.stringify(e.details));
    });
    const after = await call<Point[]>(h, 'treatment_plans.points.list', { sessionId }, { session: pro, tenant: c.tenant });
    expect(after.map((p) => `${p.label}:${p.status}`)).toEqual(['T1:applied', 'T2:applied', 'F1:planned']);
    await expectCode(call(h, 'treatment_plans.points.update', { pointId: after[0]!.id, depth: 'x' }, { session: pro, tenant: c.tenant }), 'invalid_state');
  });

  it('is hidden from people without the Smart Face Map', async () => {
    const reception = await c.member('reception', 'bia@clinic3d.com', 'Bia');
    await expectCode(call(h, 'treatment_plans.points.list', { sessionId }, { session: reception, tenant: c.tenant }), 'permission_denied');
  });
});

describe('Face AI and Photo AI', () => {
  type FaceAi = { analysis: { state: string } | null; report: Record<string, unknown> | null; tiers: { tier: string }[]; photo: { url: string; landmarks: unknown[] } | null; explanation: string | null };

  it('analyses on the engine, metered, and returns the report, the photo and the nested proposals', async () => {
    const list = await call<{ items: Recon[] }>(h, 'face3d.reconstruction.by_patient', { patientId }, { session: pro, tenant: c.tenant });
    const scan = list.items.find((r) => r.source === 'patient_scan' && r.state === 'succeeded')!;
    // The price is shown before "Analisar"; a run with another price than the one in force is refused.
    expect(await call(h, 'face_ai.analysis.price', {}, { session: pro, tenant: c.tenant })).toMatchObject({ unitPrice: BRL(300) });
    const input = { patientId, reconstructionId: scan.id, photos: { front: photoFront, frown: photoFrown } };
    const stale = await call(h, 'face_ai.analysis.create', { ...input, confirmedPrice: BRL(250) }, { session: pro, tenant: c.tenant }).catch((e: unknown) => e);
    expect(stale).toMatchObject({ code: 'price_changed', details: { confirmed: BRL(250), current: BRL(300) } });
    await expectCode(call(h, 'face_ai.analysis.create', { ...input, confirmedPrice: null }, { session: pro, tenant: c.tenant }), 'price_changed');
    await expectCode(call(h, 'face_ai.analysis.create', { ...input, confirmedPrice: { amountCents: 300, currency: 'USD' } }, { session: pro, tenant: c.tenant }), 'price_changed');
    const a = await call<{ id: string; state: string }>(h, 'face_ai.analysis.create', { ...input, confirmedPrice: BRL(300) }, { session: pro, tenant: c.tenant });
    const [row] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select({ consentId: faceAnalyses.consentId }).from(faceAnalyses).where(eq(faceAnalyses.id, a.id)));
    expect(row!.consentId).toBeTruthy();
    expect(a.state).toBe('queued');
    expect((await call<FaceAi>(h, 'face_ai.analysis.latest', { patientId }, { session: pro, tenant: c.tenant })).report).toBeNull();
    await expect(runAnalysis(h.services, a.id)).resolves.toEqual({ state: 'succeeded' });
    const got = await call<FaceAi & { basisLabel: string }>(h, 'face_ai.analysis.latest', { patientId }, { session: pro, tenant: c.tenant });
    expect(got.basisLabel).toBe('3D · TrueDepth');
    expect(got.report).toMatchObject({ basis: 'scan', wrinkles: { glabella: 2, forehead: 1 } });
    expect(got.photo!.landmarks).toHaveLength(478);
    expect(got.photo!.url).toContain('/v1/files/');
    expect(got.tiers.map((t) => t.tier)).toContain('natural');
    const ledger = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from spend_ledger where source_id = ${a.id} and meter_key = 'face_ai.analysis'`));
    expect(ledger.rows[0]!.n).toBe(1);
  });

  it('explains with the AI only on request, without identifiers, and prepares the plan draft for the professional', async () => {
    const got = await call<FaceAi & { analysis: { id: string } }>(h, 'face_ai.analysis.latest', { patientId }, { session: pro, tenant: c.tenant });
    // Without AI prices the explanation is not charged; once they are set, the most it can cost is shown first.
    expect(await call(h, 'face_ai.analysis.explain_price', { analysisId: got.analysis.id }, { session: pro, tenant: c.tenant })).toMatchObject({ maxCost: null });
    await call(h, 'platform.usage_price.set', { meterKey: 'ai.tokens.input', unitPriceCents: 1500, perQuantity: 1_000_000 }, { session: c.founder });
    await call(h, 'platform.usage_price.set', { meterKey: 'ai.tokens.cache_write', unitPriceCents: 1900, perQuantity: 1_000_000 }, { session: c.founder });
    await call(h, 'platform.usage_price.set', { meterKey: 'ai.tokens.output', unitPriceCents: 7500, perQuantity: 1_000_000 }, { session: c.founder });
    const { maxCost } = await call<{ maxCost: { amountCents: number; currency: string } }>(h, 'face_ai.analysis.explain_price', { analysisId: got.analysis.id }, { session: pro, tenant: c.tenant });
    expect(maxCost.currency).toBe('BRL');
    expect(maxCost.amountCents).toBeGreaterThanOrEqual(8); // 700 output tokens at R$ 75/M ≈ 5,25 cents, plus the input
    await expectCode(call(h, 'face_ai.analysis.explain', { analysisId: got.analysis.id, confirmedMaxCost: null }, { session: pro, tenant: c.tenant }), 'price_changed');
    const asked = h.ai.requests.length;
    h.ai.push(() => ({ content: [{ type: 'text', text: 'O terço inferior está um pouco maior que os outros dois.', citations: null }] }));
    const ex = await call<{ explanation: string; cost: { amountCents: number } }>(h, 'face_ai.analysis.explain', { analysisId: got.analysis.id, confirmedMaxCost: maxCost }, { session: pro, tenant: c.tenant });
    // The refused attempt never reached the model; the charge stays within the confirmed maximum.
    expect(h.ai.requests.length).toBe(asked + 1);
    expect(ex.cost.amountCents).toBeLessThanOrEqual(maxCost.amountCents);
    expect(ex.explanation).toContain('terço inferior');
    const sent = JSON.stringify(h.ai.requests.at(-1)!.messages);
    expect(sent).not.toContain('Helena');
    expect((await call<FaceAi>(h, 'face_ai.analysis.latest', { patientId }, { session: pro, tenant: c.tenant })).explanation).toContain('terço inferior');
    const draft = await call<{ patientId: string; title: string; items: { title: string; productKind: string; regionIds: string[]; priceCents: number }[] }>(h, 'face_ai.proposal.plan_draft', { analysisId: got.analysis.id, tier: 'natural' }, { session: pro, tenant: c.tenant });
    expect(draft.title).toBe('Proposta A · Natural');
    expect(draft.items.find((i) => i.regionIds[0] === 'glabella')).toMatchObject({ productKind: 'toxin', title: 'Toxina · glabela', priceCents: 0 });
    const { __effects, ...plan } = draft;
    void __effects;
    const created = await call<{ status: string }>(h, 'beauty_plans.create', plan, { session: c.owner, tenant: c.tenant });
    expect(created.status).toBe('draft');
  });

  it('checks standardized photos and their alignment (Photo AI)', async () => {
    const left = await storedPhoto('left_45');
    expect(await call(h, 'face_ai.photo.check_price', {}, { session: pro, tenant: c.tenant })).toMatchObject({ unitPrice: BRL(300) });
    await expectCode(call(h, 'face_ai.photo.check', { patientId, photoIds: [photoFront, left], confirmedPrice: BRL(299) }, { session: pro, tenant: c.tenant }), 'price_changed');
    const run = await call<{ id: string }>(h, 'face_ai.photo.check', { patientId, photoIds: [photoFront, left], confirmedPrice: BRL(300) }, { session: pro, tenant: c.tenant });
    await runAnalysis(h.services, run.id);
    const checks = await call<{ checks: { photoId: string; view: string; passed: boolean; alignment: { matrix: number[] } }[] }>(h, 'face_ai.photo.checks', { patientId }, { session: pro, tenant: c.tenant });
    expect(checks.checks.map((x) => x.view)).toEqual(['front', 'left']);
    expect(checks.checks[0]!.alignment.matrix).toHaveLength(6);
  });

  it('refuses Face AI and Photo AI without the patient’s consent for face capture, and after it is revoked', async () => {
    const other = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Carla Souza', responsibleProfessionalId: pro.userId }, { session: pro, tenant: c.tenant })).id;
    const saved = patientId;
    patientId = other;
    try {
      const front = await storedPhoto('front');
      const before = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from face_analyses where patient_id = ${other}`));
      await expectCode(call(h, 'face_ai.analysis.create', { patientId: other, photos: { front }, confirmedPrice: BRL(300) }, { session: pro, tenant: c.tenant }), 'consent_required');
      await expectCode(call(h, 'face_ai.photo.check', { patientId: other, photoIds: [front], confirmedPrice: BRL(300) }, { session: pro, tenant: c.tenant }), 'consent_required');
      // A consent for photos only is not a consent for face analysis.
      await call(h, 'consents.record', { patientId: other, purpose: 'photo_capture', textVersion: '2026-11' }, { session: pro, tenant: c.tenant });
      await expectCode(call(h, 'face_ai.photo.check', { patientId: other, photoIds: [front], confirmedPrice: BRL(300) }, { session: pro, tenant: c.tenant }), 'consent_required');
      const consent = await call<{ id: string }>(h, 'consents.record', { patientId: other, purpose: 'face_capture', textVersion: '2026-11' }, { session: pro, tenant: c.tenant });
      const ok = await call<{ id: string }>(h, 'face_ai.photo.check', { patientId: other, photoIds: [front], confirmedPrice: BRL(300) }, { session: pro, tenant: c.tenant });
      const [row] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select({ consentId: faceAnalyses.consentId }).from(faceAnalyses).where(eq(faceAnalyses.id, ok.id)));
      expect(row!.consentId).toBe(consent.id);
      await call(h, 'consents.revoke', { patientId: other, consentId: consent.id, reason: 'Paciente revogou o consentimento' }, { session: c.owner, tenant: c.tenant });
      await expectCode(call(h, 'face_ai.analysis.create', { patientId: other, photos: { front }, confirmedPrice: BRL(300) }, { session: pro, tenant: c.tenant }), 'consent_required');
      const after = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from face_analyses where patient_id = ${other}`));
      expect(after.rows[0]!.n).toBe(before.rows[0]!.n + 1);
    } finally {
      patientId = saved;
    }
  });
});
