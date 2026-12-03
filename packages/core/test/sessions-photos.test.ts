import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, makeFounder, stepUp, type Harness, type Session } from './harness';

/**
 * Sessions and records end to end (the web session screen) and the photo screens: the checklist template,
 * session safety (hyaluronidase on hand), stock deducted by lot exactly once, signed records that never
 * change, archived photos restored, and the unit's recent photo sessions.
 */
let h: Harness;
let c: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let manager: Session;

type Lot = { id: string; code: string; remaining: { value: number; unit: string } };
type Template = { source: string; version: number; items: { key: string; phase: string; label: string | null; required: boolean; builtin: boolean }[] };
type Rec = { id: string; status: string; applications: { lotCode: string | null; quantity: number; productKind: string }[]; amendments: { reason: string; text: string }[] };
type Photo = { id: string; archivedAt: string | null; archiveReason: string | null; url: string };

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const uuid = () => crypto.randomUUID();

beforeAll(async () => {
  h = await createHarness('sessions_photos');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder, clinics: ['Centro', 'Sul'] });
  pro = await c.member('professional', 'pro@sp.test', 'Dra. Paula');
  pro2 = await c.member('professional', 'pro2@sp.test', 'Dr. Rui');
  rec = await c.member('reception', 'rec@sp.test', 'Rita');
  manager = await c.member('unit_manager', 'mgr@sp.test', 'Marcos');
});
afterAll(() => h.close());

async function lotRemaining(code: string): Promise<number> {
  const lots = await call<{ items: Lot[] }>(h, 'stock.lots.search', { limit: 100 }, { session: c.owner, tenant: c.tenant });
  return lots.items.find((l) => l.code === code)!.remaining.value;
}

async function movementCount(lotCode: string, kind: string): Promise<number> {
  const r = await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ n: number }>(sql`select count(*)::int n from stock_movements m join stock_lots l on l.id = m.lot_id where l.code = ${lotCode} and m.kind = ${kind}`),
  );
  return r.rows[0]!.n;
}

describe('Clinical Checklist template', () => {
  it('defaults to the built-in items; a unit overrides the organization; versions guard concurrent edits', async () => {
    const builtin = await call<Template>(h, 'sessions.checklist_template.get', {}, { session: pro, tenant: c.tenant });
    expect(builtin).toMatchObject({ source: 'builtin', version: 0 });
    expect(builtin.items.map((i) => i.phase)).toEqual(expect.arrayContaining(['before', 'during', 'after']));
    expect(builtin.items.every((i) => i.builtin && i.label === null)).toBe(true);

    // Professionals run the checklist but do not edit the clinic's template.
    await expectCode(call(h, 'sessions.checklist_template.update', { level: 'clinic', version: 0, items: [{ key: 'consent_signed', phase: 'before', required: true }] }, { session: pro, tenant: c.tenant }), 'permission_denied');
    // A unit manager edits their unit, not the organization.
    await expectCode(call(h, 'sessions.checklist_template.update', { level: 'organization', version: 0, items: [{ key: 'consent_signed', phase: 'before' }] }, { session: manager, tenant: c.tenant }), 'permission_denied');

    const org = await call<Template>(
      h,
      'sessions.checklist_template.update',
      { level: 'organization', version: 0, items: [{ key: 'consent_signed', phase: 'before', required: true }, { key: 'ice_applied', phase: 'after', label: 'Compressa fria aplicada', required: false }] },
      { session: c.owner, tenant: c.tenant },
    );
    expect(org).toMatchObject({ source: 'organization', version: 1 });
    expect(org.items[1]).toMatchObject({ key: 'ice_applied', label: 'Compressa fria aplicada', builtin: false });
    expect((await call<Template>(h, 'sessions.checklist_template.get', {}, { session: pro, tenant: c.tenant })).source).toBe('organization');

    // Custom items need a text; keys are unique.
    await expectCode(call(h, 'sessions.checklist_template.update', { level: 'clinic', version: 0, items: [{ key: 'my_item', phase: 'during' }] }, { session: manager, tenant: c.tenant }), 'validation_failed');
    await expectCode(
      call(h, 'sessions.checklist_template.update', { level: 'clinic', version: 0, items: [{ key: 'consent_signed', phase: 'before' }, { key: 'consent_signed', phase: 'after' }] }, { session: manager, tenant: c.tenant }),
      'validation_failed',
    );
    const unit = await call<Template>(h, 'sessions.checklist_template.update', { level: 'clinic', version: 0, items: [{ key: 'anamnesis_reviewed', phase: 'before', required: true }, { key: 'lots_recorded', phase: 'during', required: true }] }, { session: manager, tenant: c.tenant });
    expect(unit).toMatchObject({ source: 'clinic', version: 1 });
    expect((await call<Template>(h, 'sessions.checklist_template.get', {}, { session: pro, tenant: c.tenant })).items.map((i) => i.key)).toEqual(['anamnesis_reviewed', 'lots_recorded']);
    // The other unit still follows the organization.
    expect((await call<Template>(h, 'sessions.checklist_template.get', {}, { session: c.owner, tenant: { ...c.tenant, clinicId: c.clinicIds[1]! } })).source).toBe('organization');
    // Saving over a newer version than the one edited is refused.
    await expectCode(call(h, 'sessions.checklist_template.update', { level: 'clinic', version: 0, items: [{ key: 'asepsis_done', phase: 'during' }] }, { session: manager, tenant: c.tenant }), 'conflict');
    expect(await auditCount(h, { action: 'sessions.checklist_template.update' })).toBeGreaterThanOrEqual(2);
  });
});

describe('a filler session: safety, record by lot, sign and amend', () => {
  let patientId: string;
  let sessionId: string;
  let filler: { id: string };
  let record: Rec;

  beforeAll(async () => {
    filler = await call<{ id: string }>(h, 'stock.products.create', { kind: 'filler', name: 'AH Lábios 1 ml', stockUnit: 'ml', quantityPerPackage: 1 }, { session: c.owner, tenant: c.tenant });
    const hyal = await call<{ id: string }>(h, 'stock.products.create', { kind: 'hyaluronidase', name: 'Hialuronidase 2000 UTR', stockUnit: 'vial', quantityPerPackage: 1 }, { session: c.owner, tenant: c.tenant });
    await call(h, 'stock.lots.receive', { productId: filler.id, code: 'AH-23F9', expiresOn: day(300), packages: 3 }, { session: rec, tenant: c.tenant });
    await call(h, 'stock.lots.receive', { productId: filler.id, code: 'AH-OLD', expiresOn: day(10), packages: 1 }, { session: rec, tenant: c.tenant });
    await call(h, 'stock.lots.receive', { productId: hyal.id, code: 'HY-77', expiresOn: day(200), packages: 2 }, { session: rec, tenant: c.tenant });
    await call(h, 'stock.lots.receive', { productId: hyal.id, code: 'HY-SUL', expiresOn: day(200), packages: 5 }, { session: c.owner, tenant: { ...c.tenant, clinicId: c.clinicIds[1]! } });
    const proc = await call<{ id: string }>(h, 'procedures.create', { name: 'Preenchimento labial', category: 'filler', durationMinutes: 60 }, { session: c.owner, tenant: c.tenant });
    patientId = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Helena Duarte', responsibleProfessionalId: pro.userId }, { session: rec, tenant: c.tenant })).id;
    sessionId = (await call<{ id: string }>(h, 'sessions.create', { patientId, procedureId: proc.id, startsAt: new Date().toISOString() }, { session: pro, tenant: c.tenant })).id;
  });

  it('shows the hyaluronidase on hand at the session’s unit (FEFO, usable lots only)', async () => {
    const safety = await call<{ filler: boolean; hyaluronidase: { available: boolean; lots: { code: string; remaining: { value: number } }[]; totals: { value: number; unit: string }[] } }>(h, 'sessions.safety', { sessionId }, { session: pro, tenant: c.tenant });
    expect(safety.filler).toBe(true);
    expect(safety.hyaluronidase.available).toBe(true);
    expect(safety.hyaluronidase.lots.map((l) => l.code)).toEqual(['HY-77']);
    expect(safety.hyaluronidase.totals).toEqual([{ value: 2, unit: 'vial' }]);
    // Reception reads sessions, so it sees the safety element too; another professional's own-only grant does not.
    await call(h, 'sessions.safety', { sessionId }, { session: rec, tenant: c.tenant });
  });

  it('saves the checklist per phase with who and when; notes are encrypted', async () => {
    const s = await call<{ checklist: Record<string, unknown> }>(h, 'sessions.checklist.update', { sessionId, phase: 'before', items: [{ key: 'anamnesis_reviewed', done: true }, { key: 'lots_recorded', done: false, note: 'Separar AH-23F9' }] }, { session: pro, tenant: c.tenant });
    expect(s.checklist.before).toEqual({ done: 1, total: 2 });
    expect((s.checklist.checklist_before as { items: { key: string; by: string; note?: string }[] }).items[1]).toMatchObject({ key: 'lots_recorded', by: pro.userId, note: 'Separar AH-23F9' });
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ notes: string }>(sql`select notes_ciphertext notes from treatment_sessions where id = ${sessionId}`));
    expect(raw.rows[0]!.notes).not.toContain('Separar');
    await call(h, 'sessions.status', { sessionId, status: 'in_progress' }, { session: pro, tenant: c.tenant });
  });

  it('deducts the applied quantity from the chosen lot exactly once; expired lots are refused', async () => {
    const before = await lotRemaining('AH-23F9');
    const draft = {
      sessionId,
      transcript: '',
      notes: 'Lábio superior, microcânula 25G.',
      applications: [{ id: uuid(), productKind: 'filler', region: { id: 'upper_lip', side: 'midline' }, quantity: { value: 0.4, unit: 'ml' }, lot: { code: 'AH-23F9' }, depth: 'submucosa', technique: 'microcânula 25G' }],
      unparsedFragments: [],
      warnings: [],
    };
    record = await call<Rec>(h, 'records.create', draft, { session: pro, tenant: c.tenant });
    expect(record.status).toBe('draft');
    expect(await lotRemaining('AH-23F9')).toBeCloseTo(before - 0.4, 3);
    expect(await movementCount('AH-23F9', 'application')).toBe(1);

    // The lot expires: a new application with it is refused (lot_expired), nothing is deducted.
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update stock_lots set expires_on = ${day(-2)}::date where code = 'AH-OLD'`));
    const oldBefore = await lotRemaining('AH-OLD');
    await expectCode(call(h, 'records.create', { ...draft, applications: [{ ...draft.applications[0]!, id: uuid(), lot: { code: 'AH-OLD' } }] }, { session: pro, tenant: c.tenant }), 'lot_expired');
    expect(await lotRemaining('AH-OLD')).toBe(oldBefore);
    // A filler without a lot is refused (traceability).
    await expectCode(call(h, 'records.create', { ...draft, applications: [{ ...draft.applications[0]!, id: uuid(), lot: null }] }, { session: pro, tenant: c.tenant }), 'validation_failed');

    // The session screen reads its own records only.
    const bySession = await call<{ items: Rec[] }>(h, 'records.by_patient', { patientId, sessionId }, { session: pro, tenant: c.tenant });
    expect(bySession.items.map((r) => r.id)).toEqual([record.id]);
    const otherSession = await call<{ id: string }>(h, 'sessions.create', { patientId, startsAt: new Date(Date.now() + 86_400_000).toISOString() }, { session: pro, tenant: c.tenant });
    expect((await call<{ items: Rec[] }>(h, 'records.by_patient', { patientId, sessionId: otherSession.id }, { session: pro, tenant: c.tenant })).items).toHaveLength(0);
  });

  it('editing the draft moves the stock (net once); signing, completing and amending never deduct again', async () => {
    const start = await lotRemaining('AH-23F9');
    const edited = await call<Rec>(h, 'records.update', { recordId: record.id, applications: [{ id: uuid(), productKind: 'filler', region: { id: 'upper_lip', side: 'midline' }, quantity: { value: 0.6, unit: 'ml' }, lot: { code: 'AH-23F9' } }] }, { session: pro, tenant: c.tenant });
    expect(edited.applications.map((a) => a.quantity)).toEqual([0.6]);
    expect(await lotRemaining('AH-23F9')).toBeCloseTo(start + 0.4 - 0.6, 3);
    expect(await movementCount('AH-23F9', 'reversal')).toBe(1);
    const afterEdit = await lotRemaining('AH-23F9');

    // Signing is sensitive (recent re-authentication) and only the treating professional signs.
    await stepUp(h, pro2);
    await expectCode(call(h, 'records.sign', { recordId: record.id }, { session: pro2, tenant: c.tenant }), 'permission_denied');
    await stepUp(h, pro);
    const signed = await call<Rec>(h, 'records.sign', { recordId: record.id }, { session: pro, tenant: c.tenant });
    expect(signed.status).toBe('signed');
    await expectCode(call(h, 'records.update', { recordId: record.id, applications: [] }, { session: pro, tenant: c.tenant }), 'record_signed');
    await call(h, 'sessions.status', { sessionId, status: 'completed' }, { session: pro, tenant: c.tenant });
    const amended = await call<Rec>(h, 'records.amend', { recordId: record.id, reason: 'Complemento', text: 'Paciente orientada sobre compressa fria.' }, { session: pro, tenant: c.tenant });
    expect(amended.amendments).toEqual([expect.objectContaining({ reason: 'Complemento', text: 'Paciente orientada sobre compressa fria.' })]);
    expect(amended.applications.map((a) => a.quantity)).toEqual([0.6]);
    expect(await lotRemaining('AH-23F9')).toBeCloseTo(afterEdit, 3);
    expect(await movementCount('AH-23F9', 'application')).toBe(2);
    // An amendment cannot be added to a draft (drafts are edited).
    const draft2 = await call<Rec>(h, 'records.create', { patientId, transcript: '', notes: 'Retorno sem aplicação.', applications: [], unparsedFragments: [], warnings: [] }, { session: pro, tenant: c.tenant });
    await expectCode(call(h, 'records.amend', { recordId: draft2.id, reason: 'Teste', text: 'texto' }, { session: pro, tenant: c.tenant }), 'invalid_state');
  });
});

describe('photos: archive and restore, recent photo sessions of the unit', () => {
  let patientId: string;
  let sessionId: string;
  const photoIds: string[] = [];

  beforeAll(async () => {
    patientId = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Bruna Faria', responsibleProfessionalId: pro.userId }, { session: rec, tenant: c.tenant })).id;
    await call(h, 'consents.record', { patientId, purpose: 'photo_capture', textVersion: '2026-11' }, { session: pro, tenant: c.tenant });
    sessionId = (await call<{ id: string }>(h, 'sessions.create', { patientId, startsAt: new Date().toISOString() }, { session: pro, tenant: c.tenant })).id;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(200)]);
    const sha = createHash('sha256').update(png).digest('hex');
    const start = { kind: 'patient_photo', patientId, contentType: 'image/png', byteSize: png.length, sha256: sha };
    const angles = ['front', 'left_45', 'right_profile'] as const;
    for (const [i, angle] of angles.entries()) {
      const u = await call<{ uploadId: string }>(h, 'uploads.create', start, { session: pro, tenant: c.tenant });
      const part = await call<{ partNumber: number; etag: string; sha256: string }>(h, 'uploads.parts.put', { uploadId: u.uploadId, partNumber: 1, sha256: sha }, { session: pro, tenant: c.tenant, rawBody: png });
      const done = await call<{ objectId: string }>(h, 'uploads.complete', { uploadId: u.uploadId, parts: [part] }, { session: pro, tenant: c.tenant });
      await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update stored_objects set status = 'available', content_type = 'image/png', dek_ciphertext = 'test', iv = decode('00', 'hex'), auth_tag = decode('00', 'hex') where id = ${done.objectId}`));
      // The profile photo has no session (taken on another day).
      const p = await call<Photo>(h, 'patients.photos.create', { patientId, objectId: done.objectId, angle, ...(i < 2 ? { sessionId } : { takenAt: new Date(Date.now() - 3 * 86_400_000).toISOString() }) }, { session: pro, tenant: c.tenant });
      photoIds.push(p.id);
    }
  });

  it('archives with a reason, lists the archived ones and restores them (audited)', async () => {
    await expectCode(call(h, 'patients.photos.archive', { patientId, photoId: photoIds[0], reason: 'x' }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'patients.photos.archive', { patientId, photoId: photoIds[0], reason: 'Foto tremida' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await call(h, 'patients.photos.archive', { patientId, photoId: photoIds[0], reason: 'Foto tremida' }, { session: pro, tenant: c.tenant });
    const active = await call<{ items: Photo[] }>(h, 'patients.photos.list', { patientId }, { session: pro, tenant: c.tenant });
    expect(active.items.map((p) => p.id)).not.toContain(photoIds[0]);
    expect(active.items.every((p) => p.archivedAt === null)).toBe(true);
    const archived = await call<{ items: Photo[] }>(h, 'patients.photos.list', { patientId, archived: 'true' }, { session: pro, tenant: c.tenant });
    expect(archived.items).toEqual([expect.objectContaining({ id: photoIds[0], archiveReason: 'Foto tremida' })]);
    expect(archived.items[0]!.url).toMatch(/\/v1\/files\/[0-9a-f-]+\/content\?v=original&exp=\d+&sig=/);
    // The viewer opened from a link reads one photo, archived or not.
    expect(await call<Photo>(h, 'patients.photos.get', { patientId, photoId: photoIds[0] }, { session: pro, tenant: c.tenant })).toMatchObject({ archiveReason: 'Foto tremida' });
    await expectCode(call(h, 'patients.photos.get', { patientId, photoId: uuid() }, { session: pro, tenant: c.tenant }), 'not_found');
    const restored = await call<Photo>(h, 'patients.photos.restore', { patientId, photoId: photoIds[0] }, { session: pro, tenant: c.tenant });
    expect(restored).toMatchObject({ id: photoIds[0], archivedAt: null, archiveReason: null });
    await expectCode(call(h, 'patients.photos.restore', { patientId, photoId: photoIds[0] }, { session: pro, tenant: c.tenant }), 'invalid_state');
    expect(await auditCount(h, { action: 'patients.photos.restore' })).toBeGreaterThanOrEqual(1);
    expect(await auditCount(h, { action: 'patients.photos.archive' })).toBeGreaterThanOrEqual(1);
  });

  it('groups the unit’s recent photos by session (or by patient and day), newest first, with keyset paging', async () => {
    const all = await call<{ items: { patient: { id: string; displayName: string }; session: { id: string; number: number } | null; count: number; angles: string[]; previews: Photo[] }[]; nextCursor: string | null; from: string; to: string }>(
      h,
      'photos.sessions.list',
      { limit: 1 },
      { session: pro, tenant: c.tenant },
    );
    expect(all.items).toHaveLength(1);
    expect(all.items[0]).toMatchObject({ patient: { id: patientId, displayName: 'Bruna Faria' }, session: { id: sessionId, number: 1 }, count: 2, angles: ['front', 'left_45'] });
    expect(all.items[0]!.previews).toHaveLength(2);
    expect(all.nextCursor).not.toBeNull();
    const next = await call<{ items: { session: unknown; angles: string[] }[]; nextCursor: string | null }>(h, 'photos.sessions.list', { limit: 1, cursor: all.nextCursor }, { session: pro, tenant: c.tenant });
    expect(next.items).toEqual([expect.objectContaining({ session: null, angles: ['right_profile'] })]);
    expect(next.nextCursor).toBeNull();
    // Filters (in the page URL): angle, patient, period.
    expect((await call<{ items: unknown[] }>(h, 'photos.sessions.list', { angle: 'right_profile' }, { session: pro, tenant: c.tenant })).items).toHaveLength(1);
    expect((await call<{ items: unknown[] }>(h, 'photos.sessions.list', { from: day(-1), to: day(1) }, { session: pro, tenant: c.tenant })).items).toHaveLength(1);
    await expectCode(call(h, 'photos.sessions.list', { from: day(1), to: day(-1) }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'photos.sessions.list', { from: day(-400), to: day(0) }, { session: pro, tenant: c.tenant }), 'validation_failed');
    // Another unit sees none of them; people without photo access are refused.
    expect((await call<{ items: unknown[] }>(h, 'photos.sessions.list', {}, { session: c.owner, tenant: { ...c.tenant, clinicId: c.clinicIds[1]! } })).items).toHaveLength(0);
    await expectCode(call(h, 'photos.sessions.list', {}, { session: rec, tenant: c.tenant }), 'permission_denied');
  });
});
