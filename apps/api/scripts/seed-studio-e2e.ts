/**
 * Build 6A · end-to-end stacks ONLY (CI, a developer's machine): gives one synthetic test patient of
 * Clínica Aurora · Aurora Centro what the REAL 3D Studio (/estudio-3d/<patientId>) needs, so the
 * Studio's end-to-end tests run on the production pages instead of the development previews:
 *
 * - the patient "Paciente Estúdio 3D (teste)" with a recorded face-capture consent;
 * - two finished 3D heads ("scan" reconstructions, 60 days and 2 days ago) built from the face engine's
 *   synthetic test head (apps/web/e2e/fixtures/face3d/synthetic_head.glb) — the second one with a
 *   smooth +0.9 mm gain at the chin and −0.4 mm at the left cheek, so Beauty Evolution measures real
 *   volume changes — stored encrypted exactly as the engine's results are (PlatformObjectStore);
 * - a scheduled session with the planned toxin point T1 at the glabella (the real action).
 *
 * The face engine is never called: this stands in for its output on a synthetic head (no person, no
 * licensed model). Refused on servers (SERVER_ROLE) and in production. Prints the patient's id.
 * Idempotent: a second run finds the patient and prints it again.
 *   pnpm --filter @af/api exec tsx scripts/seed-studio-e2e.ts
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { anchorFromPoint, parseGlb, readHeadGlb, type ModelMesh } from '@af/face3d';
import { and, eq, isNull } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import {
  MemoryChallengeStore,
  MemoryJobEnqueuer,
  MemoryMailer,
  MemoryRealtime,
  NotConfiguredAiClient,
  NotConnectedPaymentProvider,
  PlatformObjectStore,
  SpendGuard,
  defaultCoreConfig,
  executeAction,
  findUserIdByEmail,
  registry,
  type Services,
} from '@af/core';
import { faceReconstructions, faceResultFiles, newId, products, withContext } from '@af/db';
import { S3ObjectStorage } from '@af/platform';
import { cliRuntime, required } from './runtime-lite';
import { seedActor } from './seed-build2/index';

const PATIENT_NAME = 'Paciente Estúdio 3D (teste)';

if (process.env.SERVER_ROLE || process.env.NODE_ENV === 'production') {
  console.error(
    'Refused: the Studio fixture exists only in end-to-end stacks (never on a server or in production).',
  );
  process.exit(1);
}

const rt = await cliRuntime();
const services: Services = {
  db: rt.db,
  crypto: rt.crypto,
  permissions: rt.permissions,
  mailer: new MemoryMailer(),
  config: defaultCoreConfig({
    environment: 'development',
    appUrl: process.env.PUBLIC_APP_URL ?? 'http://localhost:3000',
    secretKey: Buffer.from(required('SECRET_KEY'), 'base64'),
  }),
  spend: new SpendGuard(rt.db),
  challenges: new MemoryChallengeStore(),
  payments: new NotConnectedPaymentProvider(),
  now: () => new Date(),
  // The same bucket the API reads (the heads are fetched through its signed file URLs).
  storage: new S3ObjectStorage({
    endpoint: required('S3_ENDPOINT'),
    region: process.env.S3_REGION ?? 'us-east-1',
    bucket: required('S3_BUCKET'),
    accessKeyId: required('S3_ACCESS_KEY'),
    secretAccessKey: required('S3_SECRET_KEY'),
    sse: (process.env.S3_SSE ?? 'none') as 'none',
  }),
  jobs: new MemoryJobEnqueuer(),
  realtime: new MemoryRealtime(),
  ai: new NotConfiguredAiClient(),
};

const tenant = await withContext(rt.db, { scope: 'system' }, (tx) =>
  tx.execute<{ org_id: string; clinic_id: string }>(
    sql`select o.id as org_id, c.id as clinic_id from organizations o join clinics c on c.organization_id = o.id where o.slug = 'clinica-aurora' and c.name = 'Aurora Centro' and o.deleted_at is null and c.deleted_at is null`,
  ),
);
const orgId = tenant.rows[0]?.org_id;
const clinicId = tenant.rows[0]?.clinic_id;
const ownerId = await withContext(rt.db, { scope: 'system' }, (tx) =>
  findUserIdByEmail(tx, rt.crypto, 'marina@aurora.local'),
);
if (!orgId || !clinicId || !ownerId) {
  console.error('Clínica Aurora is not there: run the development seed first (pnpm db:seed).');
  process.exit(1);
}
const owner = seedActor(ownerId);

async function run<T>(id: string, input: unknown): Promise<T> {
  const r = await executeAction(registry.get(id)!, input, {
    services,
    actor: owner,
    tenant: { orgId: orgId!, clinicId: clinicId! },
    request: { requestId: newId(), ip: '127.0.0.1', userAgent: 'e2e-studio-fixture', deviceUuid: null },
    locale: 'pt-BR',
  });
  return r.output as T;
}

const found = await run<{ items: { id: string; displayName: string }[] }>('patients.list', {
  q: 'Paciente Estúdio',
});
const existing = found.items.find((p) => p.displayName === PATIENT_NAME);
if (existing) {
  console.log(`AF_STUDIO_PATIENT ${existing.id}`);
  await rt.database.close();
  process.exit(0);
}

// ── The two heads: the engine's synthetic test head, and the same head after a treatment ──
const original = new Uint8Array(
  await readFile(fileURLToPath(new URL('../../web/e2e/fixtures/face3d/synthetic_head.glb', import.meta.url))),
);
const head = await readHeadGlb(original);
const { mesh } = head;
let minY = Infinity;
let maxY = -Infinity;
for (let v = 0; v < mesh.vertexCount; v++) {
  minY = Math.min(minY, mesh.positions[v * 3 + 1]!);
  maxY = Math.max(maxY, mesh.positions[v * 3 + 1]!);
}
const h = maxY - minY;
const at = (fx: number, fy: number): [number, number] => [fx * h, minY + fy * h];

/** Front-most surface point near (x, y) on the head (metres). */
function frontPoint(m: ModelMesh, x: number, y: number): [number, number, number] {
  let bestZ = -Infinity;
  for (let v = 0; v < m.vertexCount; v++) {
    const dx = m.positions[v * 3]! - x;
    const dy = m.positions[v * 3 + 1]! - y;
    const z = m.positions[v * 3 + 2]!;
    if (dx * dx + dy * dy < 0.006 ** 2 && z > bestZ) bestZ = z;
  }
  return [x, y, Number.isFinite(bestZ) ? bestZ : 0.1];
}

/** The treated head: LOD0 positions moved along the normals (+0.9 mm at the chin, −0.4 mm at the left cheek). */
function treatedHead(): Uint8Array {
  const chin = at(0, 0.14);
  const cheek = at(0.2, 0.47);
  const bump = (cx: number, cy: number, sigma: number, peakMm: number, v: number) => {
    const dx = mesh.positions[v * 3]! - cx;
    const dy = mesh.positions[v * 3 + 1]! - cy;
    return (peakMm / 1000) * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
  };
  const moved = new Float32Array(head.gltfToModel.length * 3);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  head.gltfToModel.forEach((v, i) => {
    const front = mesh.normals[v * 3 + 2]! > 0.2 ? 1 : 0;
    const d = front * (bump(chin[0], chin[1], 0.012, 0.9, v) + bump(cheek[0], cheek[1], 0.015, -0.4, v));
    for (let k = 0; k < 3; k++) {
      const p = mesh.positions[v * 3 + k]! + d * mesh.normals[v * 3 + k]!;
      moved[i * 3 + k] = p;
      min[k] = Math.min(min[k]!, p);
      max[k] = Math.max(max[k]!, p);
    }
  });
  // A new GLB: the same document, LOD0's POSITION pointing at an uncompressed view appended to the BIN chunk.
  const doc = parseGlb(original);
  if (!doc.bin) throw new Error('the synthetic head has no BIN chunk');
  const bin = doc.bin;
  const json = structuredClone(doc.json) as typeof doc.json & { buffers: { byteLength: number }[] };
  const lod0 = json.meshes!.find((m) => m.primitives.some((p) => p.attributes._MODEL_VERTEX !== undefined))!;
  const accessor = json.accessors![lod0.primitives[0]!.attributes.POSITION!]!;
  const binLength = bin.byteLength;
  const offset = Math.ceil(binLength / 4) * 4;
  json.bufferViews!.push({ buffer: 0, byteOffset: offset, byteLength: moved.byteLength, byteStride: 12 });
  accessor.bufferView = json.bufferViews!.length - 1;
  accessor.byteOffset = 0;
  (accessor as { min?: number[]; max?: number[] }).min = min;
  (accessor as { min?: number[]; max?: number[] }).max = max;
  const newBin = new Uint8Array(Math.ceil((offset + moved.byteLength) / 4) * 4);
  newBin.set(new Uint8Array(bin.buffer, bin.byteOffset, binLength), 0);
  newBin.set(new Uint8Array(moved.buffer), offset);
  json.buffers[0]!.byteLength = newBin.byteLength;
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4;
  if (pad) jsonBytes = new Uint8Array([...jsonBytes, ...new Array<number>(pad).fill(0x20)]);
  const total = 12 + 8 + jsonBytes.byteLength + 8 + newBin.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonBytes, 20);
  const binHeader = 20 + jsonBytes.byteLength;
  view.setUint32(binHeader, newBin.byteLength, true);
  view.setUint32(binHeader + 4, 0x004e4942, true); // "BIN\0"
  out.set(newBin, binHeader + 8);
  return out;
}
const treated = treatedHead();
// The treated head must read back exactly like an engine head (same topology).
if ((await readHeadGlb(treated)).mesh.vertexCount !== mesh.vertexCount)
  throw new Error('the treated head lost its topology');

// ── Patient, consent, session ──
const patient = await run<{ id: string }>('patients.create', {
  fullName: PATIENT_NAME,
  birthDate: '1988-05-20',
  primaryClinicId: clinicId,
  contacts: [{ kind: 'email', value: 'estudio.3d.teste@example.com', isPrimary: true }],
});
const consent = await run<{ id: string }>('consents.record', {
  patientId: patient.id,
  purpose: 'face_capture',
  textVersion: '2026-11',
});
const day = 86_400_000;
const session = await run<{ id: string }>('sessions.create', {
  patientId: patient.id,
  startsAt: new Date(Date.now() + 2 * day).toISOString(),
  procedureSummary: 'Toxina botulínica — terço superior',
});

const store = new PlatformObjectStore(services);
async function reconstruction(bytes: Uint8Array, daysAgo: number): Promise<string> {
  const id = newId();
  const finishedAt = new Date(Date.now() - daysAgo * day);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await withContext(rt.db, { scope: 'system' }, async (tx) => {
    await tx.insert(faceReconstructions).values({
      id,
      organizationId: orgId!,
      clinicId: clinicId!,
      source: 'patient_scan',
      fidelity: 'precise',
      state: 'succeeded',
      progress: 1,
      requestedBy: ownerId!,
      patientId: patient.id,
      consentId: consent.id,
      submittedAt: finishedAt,
      startedAt: finishedAt,
      finishedAt,
      createdBy: ownerId!,
    });
  });
  const ref = await store.put({
    organizationId: orgId!,
    purpose: 'face3d_result',
    name: `face3d/${id}/head.glb`,
    contentType: 'model/gltf-binary',
    bytes,
    sha256,
  });
  await withContext(rt.db, { scope: 'system' }, (tx) =>
    tx
      .insert(faceResultFiles)
      .values({
        id: newId(),
        organizationId: orgId!,
        reconstructionId: id,
        name: 'head.glb',
        contentType: 'model/gltf-binary',
        byteSize: bytes.byteLength,
        sha256,
        storageRef: ref,
        createdBy: ownerId!,
      }),
  );
  return id;
}
await reconstruction(original, 60);
const latest = await reconstruction(treated, 2);
const check = await withContext(rt.db, { scope: 'system' }, (tx) =>
  tx
    .select({ id: faceReconstructions.id })
    .from(faceReconstructions)
    .where(
      and(
        eq(faceReconstructions.patientId, patient.id),
        eq(faceReconstructions.state, 'succeeded'),
        isNull(faceReconstructions.deletedAt),
      ),
    ),
);
if (check.length !== 2) throw new Error('the two heads were not stored');

// ── The planned point T1 (toxin, glabella) on the latest head ──
// Aurora's toxin in stock: the point form picks the product by kind and catalogue entry.
const [toxin] = await withContext(rt.db, { scope: 'system' }, (tx) =>
  tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.organizationId, orgId), eq(products.kind, 'toxin'), isNull(products.deletedAt)))
    .orderBy(products.name)
    .limit(1),
);
if (!toxin) throw new Error('Aurora has no toxin in its catalogue: run the development seed first');
const glabella = anchorFromPoint(mesh, frontPoint(mesh, ...at(0, 0.66)), 4);
if (!glabella) throw new Error('the synthetic head has no surface at the glabella');
await run('treatment_plans.points.create', {
  sessionId: session.id,
  regionId: 'glabella',
  side: 'midline',
  productKind: 'toxin',
  productId: toxin.id,
  quantity: { value: 4, unit: 'U' },
  depth: 'intramuscular',
  targetMuscleId: 'procerus',
  anchor: glabella.anchor,
  reconstructionId: latest,
});

console.log(`AF_STUDIO_PATIENT ${patient.id}`);
await rt.database.close();
