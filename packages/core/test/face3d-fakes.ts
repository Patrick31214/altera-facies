import { createHash } from 'node:crypto';
import { newId, patientConsents, patients, withContext, type Db } from '@af/db';
import {
  FaceEngineClient,
  signRequest,
  type Face3dEvents,
  type Face3dObjectStore,
  type Face3dServices,
} from '../src/index';

/**
 * Test doubles for the 3D modules: an in-memory face engine reached through the real client (every request's
 * contract §4 signature is verified) and in-memory encrypted-storage stand-in. Development/test only.
 */
export const ENGINE_KEY = 'face-engine-test-key-0123456789abcdef';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const enc = (v: unknown) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));

interface FakeJob {
  jobId: string;
  orgId: string;
  source: string;
  polls: number;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  idempotencyKey: string;
  fields: Record<string, string>;
  fileNames: string[];
}

export class FakeEngine {
  readonly jobs = new Map<string, FakeJob>();
  readonly requests: { method: string; path: string }[] = [];
  intakePaused = false;
  anatomyLayers: string[] = [];
  anatomySha: string | null = null;
  builtin = new Set<string>();
  /** Next submitted job fails with this error (quality_rejected, …). */
  failNext: { code: string; details: Record<string, unknown> } | null = null;
  verifyResult: Record<string, unknown> | null = null;
  pollsUntilDone = 2;
  down = false;
  /** Next submit answers this error (status, code). */
  submitError: { status: number; code: string } | null = null;
  builtinSha = new Map<string, string>();
  /** Replaces or removes (null) result files: e.g. a real head.glb for Beauty Evolution and the ARKit sites. */
  fileOverrides: Record<string, Uint8Array | null> = {};
  photoRequests: { view: string }[] = [];
  private seq = 0;

  files(job: FakeJob): Record<string, Uint8Array> {
    const out: Record<string, Uint8Array> = {
      'head.glb': enc(`glb:${job.jobId}`),
      'landmarks.json': enc({ named: {} }),
      'measurements.json': enc({ thirds: [33, 33, 34] }),
      'regions.json': enc({ version: 1, regions: [] }),
      'regions.u8': new Uint8Array([0, 1, 2]),
      'quality.json': enc({ ok: true }),
    };
    for (const l of this.anatomyLayers) out[`anatomy/${l}.glb`] = enc(`layer:${l}`);
    if (this.anatomyLayers.length) out['anatomy/anchors.json'] = enc({ anchors: [] });
    for (const [name, bytes] of Object.entries(this.fileOverrides)) {
      if (bytes === null) delete out[name];
      else out[name] = bytes;
    }
    return out;
  }

  readonly fetch = ((url: string, init: RequestInit) => Promise.resolve(this.handle(url, init))) as unknown as typeof fetch;

  private handle(url: string, init: RequestInit): Response {
    if (this.down) throw new TypeError('fetch failed: ECONNREFUSED');
    const path = new URL(url).pathname;
    const method = init.method ?? 'GET';
    const headers = init.headers as Record<string, string>;
    const body = init.body ? new Uint8Array(init.body as Buffer) : new Uint8Array(0);
    if (headers['x-af-signature'] !== signRequest(ENGINE_KEY, headers['x-af-timestamp'] ?? '', method, path, body)) {
      return json({ error: { code: 'invalid_signature', message: 'x' } }, 401);
    }
    this.requests.push({ method, path });
    const org = headers['x-org-id'];
    let m: RegExpMatchArray | null;
    if (method === 'GET' && path === '/v1/engine') {
      return json({
        version: '1.0.0',
        intakePaused: this.intakePaused,
        queue: { queued: 0, running: 0 },
        model: { name: 'synthetic' },
        limits: { maxUploadMb: 150 },
        anatomy: { sha256: this.anatomySha },
        builtinModels: ['model_female', 'model_male'].map((id) => ({ id, status: this.builtin.has(id) ? 'installed' : 'not_installed', sha256: this.builtinSha.get(id) ?? null })),
      });
    }
    if (method === 'POST' && path === '/v1/admin/intake') {
      this.intakePaused = (JSON.parse(new TextDecoder().decode(body)) as { paused: boolean }).paused;
      return json({ paused: this.intakePaused });
    }
    if (method === 'POST' && path === '/v1/admin/cancel-all') {
      let n = 0;
      for (const j of this.jobs.values()) {
        if (j.status === 'queued' || j.status === 'running') {
          j.status = 'cancelled';
          n++;
        }
      }
      return json({ cancelled: n });
    }
    if (method === 'POST' && path === '/v1/admin/packs/verify') {
      return json(this.verifyResult ?? { kind: headers['x-pack-kind'], ok: true, packId: 'vendor-anatomy', packVersion: '1.0.0', vendor: 'Vendor', licence: { id: 'vendor-commercial', commercialUse: true, attribution: 'Vendor 2026' }, commercialUse: true, template: { matches: true }, layers: ['muscles', 'arteries'], problems: [] });
    }
    if (method === 'PUT' && path === '/v1/admin/anatomy-pack') {
      this.anatomyLayers = ['muscles', 'arteries'];
      this.anatomySha = sha(body);
      return json({ kind: 'anatomy', ok: true, installed: true, sha256: this.anatomySha, layers: this.anatomyLayers, licence: { commercialUse: true }, commercialUse: true });
    }
    if (method === 'PUT' && (m = /^\/v1\/admin\/builtin-heads\/(model_female|model_male)$/.exec(path))) {
      this.builtin.add(m[1]!);
      this.builtinSha.set(m[1]!, sha(body));
      return json({ kind: 'builtin_head', ok: true, installed: true, headId: m[1], sha256: sha(body), commercialUse: true });
    }
    if (method === 'POST' && path === '/v1/admin/anatomy-pack/retire') {
      this.anatomyLayers = [];
      return json({ retired: true });
    }
    if (method === 'GET' && (m = /^\/v1\/anatomy\/ar-packs\/mediapipe_face_v1\/(\w+)$/.exec(path))) {
      return new Response(Buffer.from(`zip:${m[1]}`), { headers: { 'content-type': 'application/zip' } });
    }
    if (method === 'POST' && path === '/v1/photo-analysis') {
      const text = Buffer.from(body).toString('latin1');
      const view = /name="view"\r\n\r\n([^\r]*)\r\n/.exec(text)?.[1] ?? 'front';
      this.photoRequests.push({ view });
      const landmarks = Array.from({ length: 478 }, (_, i) => [200 + (i % 20) * 5, 200 + Math.floor(i / 20) * 5]);
      return json({
        view,
        passed: true,
        checks: [{ id: 'light', ok: true, value: 120, target: '60–215', message: 'Luz adequada' }],
        pose: { yawDeg: view === 'left' ? -44 : view === 'right' ? 44 : 1, pitchDeg: 2, rollDeg: 0 },
        imageSize: [1200, 1600],
        landmarks,
        alignment: { matrix: [1, 0, 0, 0, 1, 0], canonicalSize: [1024, 1280] },
        proportions: view === 'front' ? { facialThirds: { upperPercent: 32, middlePercent: 29, lowerPercent: 39 }, browHeight: { differenceMm: 1.8, higherSide: 'left' }, lipRatio: { lowerPerUpper: 1.5 }, symmetry: { index2d: 94 } } : null,
        scaleMmPerPx: 0.1,
      });
    }
    if (method === 'POST' && path === '/v1/wrinkle-analysis') {
      return json({
        regions: [
          { id: 'glabella', grade: 2, score: 3, neutralScore: 1, expressionScore: 4, view: 'frown', confidence: 'ok', reasons: [] },
          { id: 'forehead', grade: 1, score: 1.5, neutralScore: 1, expressionScore: 2.5, view: 'raise_brows', confidence: 'ok', reasons: [] },
        ],
        skipped: [{ id: 'periorbital_left', reason: 'expression_photo_missing', message: 'x' }],
        method: 'ridge-energy-v1',
      });
    }
    if (method === 'POST' && path === '/v1/reconstructions') {
      if (this.intakePaused) return json({ error: { code: 'engine_paused', message: 'pausado' } }, 503);
      if (this.submitError) {
        const e = this.submitError;
        this.submitError = null;
        return json({ error: { code: e.code, message: 'x', details: {} } }, e.status);
      }
      const key = headers['idempotency-key'] ?? '';
      const existing = [...this.jobs.values()].find((j) => j.idempotencyKey === key);
      if (existing) return json(this.view(existing), 200);
      const text = Buffer.from(body).toString('latin1');
      const fields = Object.fromEntries([...text.matchAll(/name="(\w+)"\r\n\r\n([^\r]*)\r\n/g)].map((x) => [x[1]!, x[2]!]));
      const fileNames = [...text.matchAll(/name="(\w+)"; filename=/g)].map((x) => x[1]!);
      const job: FakeJob = { jobId: `job-${++this.seq}`, orgId: fields.orgId ?? '', source: fields.source ?? '', polls: 0, status: 'queued', idempotencyKey: key, fields, fileNames };
      this.jobs.set(job.jobId, job);
      return json(this.view(job), 202);
    }
    if ((m = /^\/v1\/reconstructions\/([\w-]+)(\/result|\/cancel|\/files\/(.+))?$/.exec(path))) {
      const job = this.jobs.get(m[1]!);
      if (!job || job.orgId !== org) return json({ error: { code: 'job_not_found', message: 'x' } }, 404);
      if (m[2] === '/cancel') {
        if (job.status === 'queued' || job.status === 'running') job.status = 'cancelled';
        return json(this.view(job));
      }
      if (m[2] === '/result') {
        const files = this.files(job);
        return json({ jobId: job.jobId, files: Object.entries(files).map(([name, b]) => ({ name, size: b.byteLength, sha256: sha(b), contentType: 'application/octet-stream', url: '' })), result: { fidelity: job.source === 'patient_scan' ? 'precise' : job.source.startsWith('model_') ? 'reference' : 'estimated', accuracyMm: job.source === 'patient_scan' ? 0.4 : null, anatomy: { layers: this.anatomyLayers.map((id) => ({ id, status: 'installed' })), pack: this.anatomySha ? { sha256: this.anatomySha } : null }, measurements: { bizygomaticMm: 131.2 } } });
      }
      if (m[3]) {
        const b = this.files(job)[decodeURIComponent(m[3])];
        if (!b) return json({ error: { code: 'file_not_found', message: 'x' } }, 404);
        return new Response(Buffer.from(b), { headers: { etag: `"${sha(b)}"` } });
      }
      if (job.status === 'queued' || job.status === 'running') {
        job.polls++;
        if (job.polls >= this.pollsUntilDone) {
          if (this.failNext) {
            job.status = 'failed';
            return json({ ...this.view(job), error: { ...this.failNext, message: 'falhou' } });
          }
          job.status = 'succeeded';
        } else job.status = 'running';
      }
      return json(this.view(job));
    }
    return json({ error: { code: 'not_found', message: path } }, 404);
  }

  private view(job: FakeJob) {
    const done = job.status === 'succeeded';
    return {
      jobId: job.jobId,
      orgId: job.orgId,
      source: job.source,
      status: job.status,
      createdAt: new Date().toISOString(),
      startedAt: job.status === 'queued' ? null : new Date().toISOString(),
      finishedAt: done ? new Date().toISOString() : null,
      progress: { stage: done ? 'done' : job.status === 'running' ? 'fitting' : 'queued', fraction: done ? 1 : job.status === 'running' ? 0.5 : 0 },
      error: null,
      usage: done ? { cpuSeconds: 7.5, wallSeconds: 8.1 } : null,
      resultExpired: false,
    };
  }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

export class MemoryObjectStore implements Face3dObjectStore {
  readonly objects = new Map<string, { bytes: Uint8Array; organizationId: string | null; contentType: string }>();
  private seq = 0;
  put(input: Parameters<Face3dObjectStore['put']>[0]): Promise<string> {
    if (sha(input.bytes) !== input.sha256) return Promise.reject(new Error('checksum mismatch'));
    const ref = `mem://${++this.seq}/${input.name}`;
    this.objects.set(ref, { bytes: input.bytes, organizationId: input.organizationId, contentType: input.contentType });
    return Promise.resolve(ref);
  }
  read(ref: string): Promise<Uint8Array> {
    const o = this.objects.get(ref);
    return o ? Promise.resolve(o.bytes) : Promise.reject(new Error(`no object ${ref}`));
  }
  signedUrl(ref: string, opts: { ttlSeconds: number }): Promise<{ url: string; expiresAt: Date }> {
    return Promise.resolve({ url: `https://storage.test/${encodeURIComponent(ref)}?sig=test`, expiresAt: new Date(Date.now() + opts.ttlSeconds * 1000) });
  }
}

export interface Face3dFakes {
  readonly engine: FakeEngine;
  readonly storage: MemoryObjectStore;
  readonly enqueued: { kind: 'reconstruction' | 'pack' | 'analysis'; id: string }[];
  readonly events: { kind: string; payload: unknown }[];
  readonly services: Face3dServices;
}

export function face3dFakes(): Face3dFakes {
  const engine = new FakeEngine();
  const storage = new MemoryObjectStore();
  const enqueued: Face3dFakes['enqueued'] = [];
  const events: Face3dFakes['events'] = [];
  const evts: Face3dEvents = {
    reconstructionProgress: (e) => Promise.resolve(void events.push({ kind: 'progress', payload: e })),
    reconstructionFinished: (e) => Promise.resolve(void events.push({ kind: 'finished', payload: e })),
  };
  return {
    engine,
    storage,
    enqueued,
    events,
    services: {
      engine: new FaceEngineClient({ baseUrl: 'http://face-engine.test', hmacKey: ENGINE_KEY, fetch: engine.fetch }),
      storage,
      jobs: {
        reconstructionRun: (i) => Promise.resolve(void enqueued.push({ kind: 'reconstruction', id: i.reconstructionId })),
        packInstall: (i) => Promise.resolve(void enqueued.push({ kind: 'pack', id: i.packId })),
        analysisRun: (i) => Promise.resolve(void enqueued.push({ kind: 'analysis', id: i.analysisId })),
      },
      events: evts,
      urlTtlSeconds: 600,
    },
  };
}

let patientSeq = 0;
/** A minimal patient row (test data; real patients are created through the clinical actions). */
export async function insertPatient(db: Db, organizationId: string): Promise<string> {
  const id = newId();
  await withContext(db, { scope: 'system' }, (tx) =>
    tx.insert(patients).values({ id, organizationId, recordNumber: 900_000 + ++patientSeq, subjectRef: `test${id.replace(/-/g, '')}`, fullNameCiphertext: 'ct' }),
  );
  return id;
}

/** A minimal patient row with the consent for face capture every patient reconstruction records (0310). */
export async function insertPatientWithFaceConsent(db: Db, organizationId: string): Promise<{ patientId: string; consentId: string }> {
  const patientId = await insertPatient(db, organizationId);
  const consentId = newId();
  await withContext(db, { scope: 'system' }, (tx) =>
    tx.insert(patientConsents).values({ id: consentId, patientId, organizationId, purpose: 'face_capture', textVersion: 'test', method: 'attested' }),
  );
  return { patientId, consentId };
}
