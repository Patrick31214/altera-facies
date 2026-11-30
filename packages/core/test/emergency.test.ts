import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, withContext } from '@af/db';
import { escalateIncident, responderPlan } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, makeFounder, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let manager: Session;
let pro: Session;
let pro2: Session;
let rec: Session;
let patientId: string;
let hyalLotId: string;

type Version = { id: string; number: number; status: string; contentHash: string; steps: { id: string; kind: string; title: string; records: unknown }[]; approvedByName: string | null };
type Detail = { id: string; title: string; needsApproval: boolean; approved: { id: string; number: number } | null; latest: { id: string; number: number; status: string }; archived: boolean; versions: Version[] };
type AppProtocol = { id: string; title: string; version: string; approvedBy: string | null; updatedAt: string; steps: { id: string; kind: string; title: string; detail: string | null; instructions: string[] }[] };
type Incident = {
  id: string;
  status: string;
  acknowledgedByName: string | null;
  escalationLevel: number;
  outcome: string | null;
  context: string | null;
  patientName: string | null;
  events: { id: string; kind: string; stepId: string | null; note: string | null; dose: { stock: string; reason: string | null; lotCode: string | null; quantity: number } | null; photo: { objectId: string } | null; contact: { name: string } | null; source: string }[];
};

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const nowIso = (offsetMs = 0) => new Date(h.services.now().getTime() + offsetMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** Database errors arrive wrapped by the query builder: the trigger's message is the cause. */
const rejectsWith = async (p: Promise<unknown>, re: RegExp) => {
  try {
    await p;
  } catch (error) {
    const e = error as Error & { cause?: Error };
    expect(`${e.message} ${e.cause?.message ?? ''}`).toMatch(re);
    return;
  }
  throw new Error('expected a database error');
};
const notified = async (category: string, sourceLike: string) =>
  (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ user_id: string }>(sql`select user_id from notifications where category = ${category} and source_id like ${sourceLike} order by user_id`))).rows.map((r) => r.user_id);

beforeAll(async () => {
  h = await createHarness('emergency');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder });
  other = await clinicFixture(h, { founder });
  manager = await c.member('unit_manager', 'manager@em.test', 'Carla Gerente');
  pro = await c.member('professional', 'pro@em.test', 'Dra. Paula');
  pro2 = await c.member('professional', 'pro2@em.test', 'Dr. Rui');
  rec = await c.member('reception', 'rec@em.test', 'Rita');
  patientId = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Helena Duarte' }, { session: c.owner, tenant: c.tenant })).id;
  const hyal = await call<{ id: string }>(h, 'stock.products.create', { kind: 'hyaluronidase', name: 'Hialuronidase 1500 U', stockUnit: 'U', quantityPerPackage: 1500 }, { session: c.owner, tenant: c.tenant });
  hyalLotId = (await call<{ id: string }>(h, 'stock.lots.receive', { productId: hyal.id, code: 'HY-2027', expiresOn: day(400), packages: 2 }, { session: c.owner, tenant: c.tenant })).id;
});
afterAll(() => h.close());

describe('protocols: default pack, versions, approval by the medical lead', () => {
  let occlusion: Detail;

  it('installs the default pack as drafts (manager), asks the approvers, and nothing is usable yet', async () => {
    const templates = await call<{ items: { key: string; installedProtocolId: string | null; stepCount: number }[] }>(h, 'emergency.templates.list', {}, { session: manager, tenant: c.tenant });
    expect(templates.items.map((t) => t.key)).toEqual(['vascular_occlusion', 'anaphylaxis', 'vasovagal_syncope', 'local_anaesthetic_toxicity', 'cardiac_arrest', 'hypoglycaemia']);
    await expectCode(call(h, 'emergency.templates.install', { templateKeys: ['anaphylaxis'] }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'emergency.templates.install', { templateKeys: ['nope'] }, { session: manager, tenant: c.tenant }), 'validation_failed');
    const out = await call<{ installed: Detail[]; alreadyInstalled: string[] }>(h, 'emergency.templates.install', { templateKeys: templates.items.map((t) => t.key) }, { session: manager, tenant: c.tenant });
    expect(out.installed).toHaveLength(6);
    expect(out.installed.every((p) => p.needsApproval && p.approved === null)).toBe(true);
    const again = await call<{ installed: Detail[]; alreadyInstalled: string[] }>(h, 'emergency.templates.install', { templateKeys: ['anaphylaxis'] }, { session: manager, tenant: c.tenant });
    expect(again).toMatchObject({ installed: [], alreadyInstalled: ['anaphylaxis'] });
    // The owner (who may approve) is told; the installer is not.
    const approverNotes = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ user_id: string; link: string }>(sql`select user_id, link from notifications where category = 'emergency.protocol_review'`));
    expect(new Set(approverNotes.rows.map((r) => r.user_id))).toEqual(new Set([c.owner.userId]));
    expect(approverNotes.rows[0]!.link).toMatch(/^\/emergencia\/protocolos\/[0-9a-f-]{36}\?versao=/);
    expect(await call<unknown[]>(h, 'emergency.protocols.list', { clinicId: c.clinicId }, { session: pro, tenant: c.tenant })).toHaveLength(0);
    occlusion = await call<Detail>(h, 'emergency.protocols.get', { protocolId: out.installed[0]!.id }, { session: pro, tenant: c.tenant });
    const v1 = occlusion.versions[0]!;
    expect(v1.steps.map((s) => s.id)).toEqual(['stop', 'signs', 'protocol', 'hyaluronidase', 'referral', 'reassess', 'follow_up']);
    expect(v1.steps.map((s) => s.kind).slice(0, 5)).toEqual(['action', 'assessment', 'protocol_review', 'stock_check', 'referral_call']);
    expect(v1.steps[3]!.records).toEqual({ kind: 'dose', productKind: 'hyaluronidase' });
  });

  it('an incident cannot start on an unapproved protocol', async () => {
    const id = newId();
    await expectCode(
      call(h, 'emergency.incidents.open', { incidentId: id, id, protocolId: occlusion.id, protocolVersion: '1', startedAt: nowIso(), sessionId: null, patientId: null, context: null }, { session: pro, tenant: c.tenant }),
      'protocol_not_approved',
    );
  });

  it('only the medical lead approves, with step-up, exactly the content they read', async () => {
    const v1 = occlusion.versions[0]!;
    await expectCode(call(h, 'emergency.protocols.versions.approve', { protocolId: occlusion.id, versionId: v1.id, contentHash: v1.contentHash }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'emergency.protocols.versions.approve', { protocolId: occlusion.id, versionId: v1.id, contentHash: v1.contentHash }, { session: manager, tenant: c.tenant }), 'permission_denied');
    h.advance(20 * 60_000);
    await expectCode(call(h, 'emergency.protocols.versions.approve', { protocolId: occlusion.id, versionId: v1.id, contentHash: v1.contentHash }, { session: c.owner, tenant: c.tenant }), 'step_up_required');
    await stepUp(h, c.owner);
    await expectCode(call(h, 'emergency.protocols.versions.approve', { protocolId: occlusion.id, versionId: v1.id, contentHash: 'f'.repeat(64) }, { session: c.owner, tenant: c.tenant }), 'conflict');
    const approved = await call<Detail>(h, 'emergency.protocols.versions.approve', { protocolId: occlusion.id, versionId: v1.id, contentHash: v1.contentHash, note: 'Revisado com a equipe' }, { session: c.owner, tenant: c.tenant });
    expect(approved).toMatchObject({ needsApproval: false, approved: { number: 1 } });
    const list = await call<AppProtocol[]>(h, 'emergency.protocols.list', { clinicId: c.clinicId }, { session: rec, tenant: c.tenant });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: occlusion.id, version: '1', approvedBy: 'Dra. Marina' });
    expect(list[0]!.steps[0]).toEqual(expect.objectContaining({ id: 'stop', kind: 'action', title: 'Interromper a aplicação' }));
    // Another organization sees nothing of this unit.
    await expectCode(call(h, 'emergency.protocols.list', { clinicId: c.clinicId }, { session: other.owner, tenant: other.tenant }), 'not_found');
  });

  it('an approved version never changes: edits make a new version; approving it supersedes the old one', async () => {
    await rejectsWith(
      withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update emergency_protocol_versions set title = 'x' where id = ${occlusion.versions[0]!.id}`)),
      /cannot be changed/,
    );
    const v1 = occlusion.versions[0]!;
    const steps = v1.steps.map((s) => ({ ...s, title: s.id === 'stop' ? 'Interromper a aplicação imediatamente' : s.title }));
    const edited = await call<Detail>(h, 'emergency.protocols.versions.create', { protocolId: occlusion.id, title: 'Oclusão vascular (AH)', summary: null, steps, references: null }, { session: manager, tenant: c.tenant });
    expect(edited).toMatchObject({ needsApproval: true, approved: { number: 1 }, latest: { number: 2, status: 'draft' } });
    // Still the approved v1 in Emergency Assist.
    expect((await call<AppProtocol[]>(h, 'emergency.protocols.list', { clinicId: c.clinicId }, { session: pro, tenant: c.tenant }))[0]!.version).toBe('1');
    const v2 = edited.versions.find((v) => v.number === 2)!;
    await stepUp(h, c.owner);
    const done = await call<Detail>(h, 'emergency.protocols.versions.approve', { protocolId: occlusion.id, versionId: v2.id, contentHash: v2.contentHash }, { session: c.owner, tenant: c.tenant });
    expect(done.versions.map((v) => [v.number, v.status])).toEqual([
      [2, 'approved'],
      [1, 'superseded'],
    ]);
    const list = await call<AppProtocol[]>(h, 'emergency.protocols.list', { clinicId: c.clinicId }, { session: pro, tenant: c.tenant });
    expect(list[0]).toMatchObject({ version: '2', title: 'Oclusão vascular (AH)' });
    expect(list[0]!.steps[0]!.title).toBe('Interromper a aplicação imediatamente');
    occlusion = done;
  });

  it('archives and restores (soft delete)', async () => {
    const all = await call<{ items: Detail[] }>(h, 'emergency.protocols.manage_list', {}, { session: manager, tenant: c.tenant });
    const hypo = all.items.find((p) => p.title === 'Hipoglicemia')!;
    const archived = await call<Detail>(h, 'emergency.protocols.archive', { protocolId: hypo.id, reason: 'não usamos aqui' }, { session: manager, tenant: c.tenant });
    expect(archived.archived).toBe(true);
    expect((await call<{ items: Detail[] }>(h, 'emergency.protocols.manage_list', {}, { session: manager, tenant: c.tenant })).items.map((p) => p.id)).not.toContain(hypo.id);
    expect((await call<{ items: Detail[] }>(h, 'emergency.protocols.manage_list', { archived: 'true' }, { session: manager, tenant: c.tenant })).items.map((p) => p.id)).toEqual([hypo.id]);
    expect((await call<Detail>(h, 'emergency.protocols.restore', { protocolId: hypo.id }, { session: manager, tenant: c.tenant })).archived).toBe(false);
  });
});

describe('referral contacts and the escalation rota', () => {
  it('manages contacts (E.164, short public numbers, one primary) and serves the iPhone list', async () => {
    const suggestions = await call<{ suggestions: { phone: string }[] }>(h, 'emergency.contacts.manage_list', {}, { session: manager, tenant: c.tenant });
    expect(suggestions.suggestions.map((s) => s.phone)).toEqual(['192', '193']);
    const samu = await call<{ id: string; phone: string }>(h, 'emergency.contacts.create', { kind: 'emergency_service', name: 'SAMU', role: 'Urgência', phone: '192' }, { session: manager, tenant: c.tenant });
    expect(samu.phone).toBe('192');
    const surgeon = await call<{ id: string; phone: string; isPrimary: boolean }>(h, 'emergency.contacts.create', { kind: 'specialist', name: 'Dr. Paulo Reis', role: 'cirurgião', phone: '(11) 98765-4321', isPrimary: true }, { session: manager, tenant: c.tenant });
    expect(surgeon.phone).toBe('+5511987654321');
    await expectCode(call(h, 'emergency.contacts.create', { kind: 'hospital', name: 'Hospital', role: 'PS', phone: '123' }, { session: manager, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'emergency.contacts.create', { kind: 'hospital', name: 'Hospital', role: 'PS', phone: '(11) 3333-4444' }, { session: pro, tenant: c.tenant }), 'permission_denied');
    const hospital = await call<{ id: string; isPrimary: boolean }>(h, 'emergency.contacts.create', { kind: 'hospital', name: 'Hospital Central', role: 'Pronto-socorro', phone: '(11) 3333-4444', isPrimary: true }, { session: manager, tenant: c.tenant });
    expect(hospital.isPrimary).toBe(true);
    const app = await call<{ id: string; name: string; role: string; phone: string; isPrimary: boolean }[]>(h, 'emergency.contacts.list', { clinicId: c.clinicId }, { session: rec, tenant: c.tenant });
    expect(app[0]).toMatchObject({ name: 'Hospital Central', isPrimary: true });
    expect(app.filter((x) => x.isPrimary)).toHaveLength(1);
    expect(app.map((x) => x.phone)).toContain('192');
    await call(h, 'emergency.contacts.archive', { contactId: hospital.id, reason: 'mudou de endereço' }, { session: manager, tenant: c.tenant });
    expect((await call<{ id: string }[]>(h, 'emergency.contacts.list', { clinicId: c.clinicId }, { session: rec, tenant: c.tenant })).map((x) => x.id)).not.toContain(hospital.id);
    await call(h, 'emergency.contacts.restore', { contactId: hospital.id }, { session: manager, tenant: c.tenant });
    const updated = await call<{ name: string }>(h, 'emergency.contacts.update', { contactId: surgeon.id, isPrimary: true }, { session: manager, tenant: c.tenant });
    expect(updated.name).toBe('Dr. Paulo Reis');
  });

  it('only people who may respond can be on the rota', async () => {
    await expectCode(call(h, 'emergency.settings.update', { responderUserIds: [rec.userId], escalationMinutes: 2 }, { session: manager, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'emergency.settings.update', { responderUserIds: [pro2.userId], escalationMinutes: 2 }, { session: pro, tenant: c.tenant }), 'permission_denied');
    const s = await call<{ responders: { userId: string; canRespond: boolean }[]; candidates: { userId: string }[]; escalationMinutes: number }>(h, 'emergency.settings.update', { responderUserIds: [pro2.userId, manager.userId], escalationMinutes: 2 }, { session: manager, tenant: c.tenant });
    expect(s.responders.map((r) => r.userId)).toEqual([pro2.userId, manager.userId]);
    expect(s.candidates.map((x) => x.userId).sort()).toEqual([c.owner.userId, manager.userId, pro.userId, pro2.userId].sort());
  });
});

describe('incidents: offline-first, idempotent, timeline, escalation', () => {
  let protocolId: string;
  const incidentId = newId();
  const header = () => ({ id: incidentId, sessionId: null, patientId, protocolId, protocolVersion: '2', startedAt: nowIso(-60_000), context: 'lábio superior · AH 0,4 ml' });

  it('opens with a client id (idempotent PUT) and calls the first named responder at once', async () => {
    protocolId = (await call<AppProtocol[]>(h, 'emergency.protocols.list', { clinicId: c.clinicId }, { session: pro, tenant: c.tenant }))[0]!.id;
    h.jobs.take('emergency.escalate');
    const hd = header();
    const first = await call<{ id: string; context: string }>(h, 'emergency.incidents.open', { incidentId, ...hd }, { session: pro, tenant: c.tenant });
    const { __effects: _e, ...shape } = first as typeof first & { __effects: unknown };
    expect(shape).toEqual({ ...hd, startedAt: new Date(hd.startedAt).toISOString() });
    // A replay of the queued request is the same incident.
    expect(await call(h, 'emergency.incidents.open', { incidentId, ...hd }, { session: pro, tenant: c.tenant })).toMatchObject({ id: incidentId });
    await expectCode(call(h, 'emergency.incidents.open', { incidentId, ...hd, context: 'outro' }, { session: pro, tenant: c.tenant }), 'conflict');
    await expectCode(call(h, 'emergency.incidents.open', { incidentId: newId(), ...hd }, { session: pro, tenant: c.tenant }), 'validation_failed');
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ c: string }>(sql`select context_ciphertext c from emergency_incidents where id = ${incidentId}`));
    expect(raw.rows[0]!.c).not.toContain('lábio');
    expect(await notified('emergency.incident', `${incidentId}:%`)).toEqual([pro2.userId]);
    const jobs = h.jobs.take('emergency.escalate');
    expect(jobs).toEqual([{ name: 'emergency.escalate', data: { incidentId, level: 1, organizationId: c.orgId }, delayMs: 120_000 }]);
  });

  it('escalates while nobody takes over: the next named responder, then everyone who may respond', async () => {
    const i = (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select * from emergency_incidents where id = ${incidentId}`))).rows[0];
    expect(i).toBeTruthy();
    const l1 = await escalateIncident(h.services, incidentId, 1);
    expect(l1).toEqual({ status: 'called', userIds: [manager.userId] });
    expect(await escalateIncident(h.services, incidentId, 1)).toEqual({ status: 'stopped', userIds: [] });
    expect(h.jobs.take('emergency.escalate').map((j) => (j.data as { level: number }).level)).toEqual([2]);
    const l2 = await escalateIncident(h.services, incidentId, 2);
    expect(l2.userIds.sort()).toEqual([c.owner.userId].sort());
    expect(h.jobs.take('emergency.escalate')).toEqual([]);
    // Taking over stops the calls.
    const taken = await call<Incident>(h, 'emergency.incidents.acknowledge', { incidentId }, { session: pro2, tenant: c.tenant });
    expect(taken.acknowledgedByName).toBe('Dr. Rui');
    expect(await escalateIncident(h.services, incidentId, 3)).toEqual({ status: 'stopped', userIds: [] });
    await expectCode(call(h, 'emergency.incidents.acknowledge', { incidentId }, { session: rec, tenant: c.tenant }), 'permission_denied');
  });

  it('appends events exactly once (replays accepted again), records doses with lot and stock', async () => {
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
    const up = await call<{ uploadId: string }>(h, 'uploads.create', { kind: 'incident_photo', patientId, contentType: 'image/jpeg', byteSize: photo.length, sha256: sha(photo) }, { session: pro, tenant: c.tenant });
    const part = await call<{ partNumber: number; etag: string; sha256: string }>(h, 'uploads.parts.put', { uploadId: up.uploadId, partNumber: 1, sha256: sha(photo) }, { session: pro, tenant: c.tenant, rawBody: photo });
    const { objectId } = await call<{ objectId: string }>(h, 'uploads.complete', { uploadId: up.uploadId, parts: [part] }, { session: pro, tenant: c.tenant });
    const contacts = await call<{ id: string; name: string }[]>(h, 'emergency.contacts.list', { clinicId: c.clinicId }, { session: pro, tenant: c.tenant });
    const ev = (kind: string, extra: Record<string, unknown> = {}, elapsed = 10) => ({ id: newId(), incidentId, kind, stepId: null, occurredAt: nowIso(elapsed * 1000 - 60_000), elapsedSeconds: elapsed, note: null, recordedBy: pro.userId, ...extra });
    const batch = [
      ev('started', {}, 0),
      ev('step_completed', { stepId: 'stop' }, 5),
      ev('step_completed', { stepId: 'signs', note: 'palidez e livedo no lábio superior' }, 40),
      ev('photo_attached', { stepId: 'signs', objectId }, 45),
      ev('dose_given', { stepId: 'hyaluronidase', dose: { lotCode: 'hy 2027', quantity: 500, unit: 'U' } }, 90),
      ev('dose_given', { stepId: 'hyaluronidase', dose: { productName: 'Adrenalina 1 mg/ml', quantity: 0.5, unit: 'ml' } }, 95),
      ev('call_started', { stepId: 'referral', contactId: contacts.find((x) => x.name === 'Dr. Paulo Reis')!.id }, 120),
      ev('step_completed', { stepId: 'nope' }, 130),
    ];
    const out = await call<{ accepted: string[]; rejected: { id: string; code: string }[] }>(h, 'emergency.incidents.events.append', { incidentId, events: batch }, { session: pro, tenant: c.tenant });
    expect(out.accepted).toEqual(batch.slice(0, 7).map((e) => e.id));
    expect(out.rejected).toEqual([{ id: batch[7]!.id, code: 'unknown_step' }]);
    const lot = async () => (await call<{ remaining: { value: number } }>(h, 'stock.lots.get', { lotId: hyalLotId }, { session: c.owner, tenant: c.tenant })).remaining.value;
    expect(await lot()).toBe(2500);
    // The offline outbox replays the same batch: accepted again, nothing duplicated, stock unchanged.
    const replay = await call<{ accepted: string[] }>(h, 'emergency.incidents.events.append', { incidentId, events: batch.slice(0, 7) }, { session: pro, tenant: c.tenant });
    expect(replay.accepted).toEqual(batch.slice(0, 7).map((e) => e.id));
    expect(await lot()).toBe(2500);

    const view = await call<Incident>(h, 'emergency.incidents.get', { incidentId }, { session: pro, tenant: c.tenant });
    const kinds = view.events.map((e) => e.kind);
    expect(kinds.filter((k) => k !== 'escalated' && k !== 'acknowledged')).toEqual(['started', 'step_completed', 'step_completed', 'photo_attached', 'dose_given', 'dose_given', 'call_started']);
    expect(kinds.filter((k) => k === 'escalated')).toHaveLength(3);
    const doses = view.events.filter((e) => e.kind === 'dose_given').map((e) => e.dose);
    expect(doses[0]).toMatchObject({ stock: 'deducted', lotCode: 'HY-2027', quantity: 500 });
    expect(doses[1]).toMatchObject({ stock: 'not_deducted', reason: 'no_lot' });
    expect(view.events.find((e) => e.kind === 'step_completed' && e.note)!.note).toBe('palidez e livedo no lábio superior');
    expect(view.events.find((e) => e.kind === 'photo_attached')!.photo).toMatchObject({ objectId });
    expect(view.events.find((e) => e.kind === 'call_started')!.contact).toMatchObject({ name: 'Dr. Paulo Reis' });
    expect(view.patientName).toBe('Helena Duarte');
    expect(view.context).toBe('lábio superior · AH 0,4 ml');
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: string }>(sql`select note_ciphertext n from emergency_incident_events where note_ciphertext is not null and kind = 'step_completed'`));
    expect(raw.rows[0]!.n).not.toContain('palidez');
    // The timeline cannot be rewritten.
    await rejectsWith(withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update emergency_incident_events set kind = 'note' where id = ${batch[0]!.id}`)), /cannot be changed/);
  });

  it('who may see an incident; an event id cannot move to another incident', async () => {
    await expectCode(call(h, 'emergency.incidents.get', { incidentId }, { session: rec, tenant: c.tenant }), 'permission_denied');
    expect((await call<{ items: unknown[] }>(h, 'emergency.incidents.list', {}, { session: rec, tenant: c.tenant })).items).toEqual([]);
    expect((await call<{ items: { id: string }[] }>(h, 'emergency.incidents.list', { status: 'open' }, { session: manager, tenant: c.tenant })).items.map((i) => i.id)).toContain(incidentId);
    await expectCode(call(h, 'emergency.incidents.get', { incidentId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    const otherId = newId();
    await call(h, 'emergency.incidents.open', { incidentId: otherId, id: otherId, sessionId: null, patientId: null, protocolId, protocolVersion: '2', startedAt: nowIso(), context: null }, { session: rec, tenant: c.tenant });
    const known = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ id: string }>(sql`select id from emergency_incident_events where incident_id = ${incidentId} and kind = 'started'`));
    const out = await call<{ accepted: string[]; rejected: { code: string }[] }>(
      h,
      'emergency.incidents.events.append',
      { incidentId: otherId, events: [{ id: known.rows[0]!.id, incidentId: otherId, kind: 'started', occurredAt: nowIso(), elapsedSeconds: 0 }] },
      { session: rec, tenant: c.tenant },
    );
    expect({ accepted: out.accepted, rejected: out.rejected }).toEqual({ accepted: [], rejected: [{ id: known.rows[0]!.id, code: 'conflict' }] });
    // Reception sees the incident it started.
    expect((await call<Incident>(h, 'emergency.incidents.get', { incidentId: otherId }, { session: rec, tenant: c.tenant })).status).toBe('open');
  });

  it('an "ended" event from the device closes it; the outcome is recorded by the person', async () => {
    const end = { id: newId(), incidentId, kind: 'ended', occurredAt: nowIso(), elapsedSeconds: 600 };
    await call(h, 'emergency.incidents.events.append', { incidentId, events: [end] }, { session: pro, tenant: c.tenant });
    expect((await call<Incident>(h, 'emergency.incidents.get', { incidentId }, { session: pro, tenant: c.tenant })).status).toBe('closed');
    const closed = await call<Incident>(h, 'emergency.incidents.close', { incidentId, outcome: 'resolved', note: 'perfusão normal após 2 pulsos' }, { session: pro, tenant: c.tenant });
    expect(closed).toMatchObject({ status: 'closed', outcome: 'resolved' });
  });

  it('with no named rota, everyone who may respond is called at once', async () => {
    await call(h, 'emergency.settings.update', { responderUserIds: [], escalationMinutes: 3 }, { session: manager, tenant: c.tenant });
    const i = (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select * from emergency_incidents where id = ${incidentId}`))).rows[0] as Record<string, unknown>;
    const plan = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      responderPlan(tx, { organizationId: c.orgId, clinicId: c.clinicId, startedBy: pro.userId, id: incidentId } as never, 0),
    );
    expect(i).toBeTruthy();
    expect(plan.userIds.sort()).toEqual([c.owner.userId, manager.userId, pro2.userId].sort());
    expect(plan.hasNext).toBe(false);
  });
});
