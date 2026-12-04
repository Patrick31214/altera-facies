import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { LGPD_POLICY, ZipReader, buildExport, escalateDeadlines, executeAction, lgpdMaintenance, openExportDownload, registerMediaPipeline, registry, resolvePortalSession, type MediaPipeline } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { STRONG_PASSWORD, auditCount, call, createHarness, expectCode, signIn, stepUp, type Harness, type Session } from './harness';
import { asPatient, invitedAndSignedIn, lastEmailCode, portalPatient, type PortalClient, type PortalPatient } from './portal-fixture';

/**
 * LGPD self-service: the DPO shown to patients, consents in the portal (revocable or explained),
 * the data export end to end (job, encrypted storage, code, signed download, expiry and purge),
 * corrections applied through the patient actions with before/after, rejections with a legal
 * basis, deletion decisions (archive, consents) without hard deletes, deadlines and escalation,
 * and isolation (own data only, other organizations, permissions).
 */
let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let mgr: Session;
let rec: Session;
let pro: Session;
let helena: PortalPatient;
let helenaClient: PortalClient & { accountId: string };
let bruno: PortalPatient;
let brunoClient: PortalClient & { accountId: string };

const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
const DAY = 86_400_000;

interface Req {
  id: string;
  kind: string;
  status: string;
  deadline: string;
  appliedFields: string[];
  legalBasis: string | null;
  decision: string | null;
  export: { status: string; byteSize: number | null; contents: Record<string, number>; downloads: number } | null;
}

async function notificationsFor(userId: string, category: string) {
  return (await db((tx) => tx.execute<{ link: string; priority: string; source_id: string }>(sql`select link, priority, source_id from notifications where user_id = ${userId} and category = ${category} order by created_at`))).rows;
}
async function portalNotes(patientId: string) {
  return (await db((tx) => tx.execute<{ category: string; source_type: string; link: string }>(sql`select category, source_type, link from portal_notifications where patient_id = ${patientId} order by created_at`))).rows;
}
async function readAll(stream: AsyncIterable<unknown>) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}
const queryOf = (url: string) => Object.fromEntries(new URL(url, 'http://x').searchParams) as { v?: string; exp?: string; sig?: string };
const idOf = (url: string) => /\/lgpd\/exports\/([\w-]+)\/download/.exec(url)![1]!;
/** Signs a member in again after the clock moved past their session's lifetime. */
const again = (s: Session, email: string) => signIn(h, email, STRONG_PASSWORD, { totpSecret: s.totpSecret });
const meta = { ip: '10.9.9.9', userAgent: 'vitest', requestId: crypto.randomUUID() };

beforeAll(async () => {
  h = await createHarness('lgpd');
  c = await clinicFixture(h, { name: 'Clínica Aurora' });
  other = await clinicFixture(h, { name: 'Clínica Outra', founder: c.founder });
  mgr = await c.member('unit_manager', 'mgr@lgpd.test', 'Gerente Carla');
  rec = await c.member('reception', 'rec@lgpd.test', 'Recepção Ana');
  pro = await c.member('professional', 'pro@lgpd.test', 'Dra. Helena');
  helena = await portalPatient(h, c, { name: 'Helena Duarte', email: 'helena@lgpd.test', phone: '+5511987650001', responsibleProfessionalId: pro.userId });
  helenaClient = await invitedAndSignedIn(h, c, helena);
  bruno = await portalPatient(h, c, { name: 'Bruno Lima', email: 'bruno@lgpd.test' });
  brunoClient = await invitedAndSignedIn(h, c, bruno);
  for (const purpose of ['treatment', 'marketing', 'passport_sharing']) await call(h, 'consents.record', { patientId: helena.patientId, purpose, textVersion: '2026-11' }, { session: c.owner, tenant: c.tenant });
  await call(h, 'patients.alerts.create', { patientId: helena.patientId, kind: 'allergy', severity: 'high', description: 'Alergia a dipirona' }, { session: pro, tenant: c.tenant });
  const pipeline: MediaPipeline = {
    scan: async (s) => {
      for await (const _ of s) void _;
      return { clean: true, signature: null, engine: 'test' };
    },
    processImage: (input) => Promise.resolve({ original: input, contentType: 'image/jpeg', width: 10, height: 10, derivatives: [] }),
  };
  registerMediaPipeline(pipeline);
});
afterAll(async () => {
  await h.close();
});

describe('data protection officer', () => {
  it('is set by holders and shown to the patient', async () => {
    const dpo = { dpoName: 'Marina Prado', dpoEmail: 'dpo@aurora.test', dpoPhone: '+55 11 4000-0000', dpoNotes: null, privacyPolicyUrl: 'https://aurora.test/privacidade', responseDays: 10, exportTtlDays: 7 };
    await expectCode(call(h, 'lgpd.settings.update', dpo, { session: mgr, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'lgpd.settings.update', { ...dpo, responseDays: 16 }, { session: c.owner, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'lgpd.settings.update', { ...dpo, privacyPolicyUrl: 'http://aurora.test' }, { session: c.owner, tenant: c.tenant }), 'validation_failed');
    await call(h, 'lgpd.settings.update', dpo, { session: c.owner, tenant: c.tenant });
    expect(await call(h, 'lgpd.settings.get', {}, { session: rec, tenant: c.tenant })).toMatchObject({ dpoName: 'Marina Prado', responseDays: 10 });
    const view = await asPatient<{ dpo: { name: string; email: string }; privacyPolicyUrl: string; responseDays: number; controller: string }>(h, helenaClient, 'lgpd.portal.get', { patientId: helena.patientId });
    expect(view).toMatchObject({ dpo: { name: 'Marina Prado', email: 'dpo@aurora.test' }, privacyPolicyUrl: 'https://aurora.test/privacidade', responseDays: 10, controller: 'Clínica Aurora' });
  });
});

describe('consents in the portal', () => {
  it('lists every consent with purpose, version, date and method; clinical care is explained, not revocable', async () => {
    const view = await asPatient<{ consents: { id: string; purpose: string; label: string; textVersion: string; method: string; revocable: boolean }[] }>(h, helenaClient, 'lgpd.portal.get', { patientId: helena.patientId });
    const byPurpose = Object.fromEntries(view.consents.map((x) => [x.purpose, x]));
    expect(byPurpose.treatment).toMatchObject({ revocable: false, textVersion: '2026-11', method: 'attested', label: 'Tratamento e registro em prontuário' });
    expect(byPurpose.marketing!.revocable).toBe(true);
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.consents.revoke', { patientId: helena.patientId, consentId: byPurpose.treatment!.id }), 'invalid_state');
    await expectCode(asPatient(h, brunoClient, 'lgpd.portal.consents.revoke', { patientId: bruno.patientId, consentId: byPurpose.marketing!.id }), 'not_found');
  });

  it('revoking the sharing consent stops every Passport link; the evidence is kept', async () => {
    const link = await asPatient<{ url: string }>(h, helenaClient, 'passport.portal.links.create', { patientId: helena.patientId, sections: ['alerts'], hours: 24 });
    const view = await asPatient<{ consents: { id: string; purpose: string; revokedAt: string | null }[] }>(h, helenaClient, 'lgpd.portal.get', { patientId: helena.patientId });
    const sharing = view.consents.find((x) => x.purpose === 'passport_sharing' && !x.revokedAt)!;
    const out = await asPatient<{ consent: { revokedAt: string; revocable: boolean }; passportLinksRevoked: number }>(h, helenaClient, 'lgpd.portal.consents.revoke', { patientId: helena.patientId, consentId: sharing.id, reason: 'Não quero mais compartilhar' });
    expect(out.passportLinksRevoked).toBe(1);
    expect(out.consent.revocable).toBe(false);
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.consents.revoke', { patientId: helena.patientId, consentId: sharing.id }), 'invalid_state');
    const ev = await db((tx) => tx.execute<{ evidence: { revocation?: { portalAccountId: string; userAgent: string } } }>(sql`select evidence from patient_consents where id = ${sharing.id}`));
    expect(ev.rows[0]!.evidence.revocation).toMatchObject({ portalAccountId: helenaClient.accountId });
    expect(link.url).toContain('/p/');
    const links = await db((tx) => tx.execute<{ revoked_via: string }>(sql`select revoked_via from passport_links where patient_id = ${helena.patientId}`));
    expect(links.rows.map((r) => r.revoked_via)).toEqual(['consent']);
  });
});

let exportRequestId: string;
let downloadUrl: string;

describe('data export', () => {
  let requestId: string;

  it('is built by its job into encrypted storage and the patient is told', async () => {
    h.jobs.take('lgpd.export_build');
    const r = await asPatient<Req>(h, helenaClient, 'lgpd.portal.requests.create', { patientId: helena.patientId, kind: 'export' });
    requestId = r.id;
    exportRequestId = r.id;
    expect(r).toMatchObject({ kind: 'export', status: 'in_review', export: { status: 'queued' } });
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.requests.cancel', { patientId: helena.patientId, requestId }), 'invalid_state');
    const jobs = h.jobs.take('lgpd.export_build');
    expect(jobs).toHaveLength(1);
    const { exportId } = jobs[0]!.data as { exportId: string };
    // Not downloadable before it is ready.
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.exports.request_code', { patientId: helena.patientId, requestId }), 'file_not_ready');
    expect(await buildExport(h.services, exportId)).toEqual({ status: 'ready' });
    expect(await buildExport(h.services, exportId)).toEqual({ status: 'ready' });
    const stored = [...h.storage.objects.entries()].find(([k]) => k.includes(exportId))!;
    expect(stored[0]).toBe(`lgpd-exports/${c.orgId}/${exportId}.zip.enc`);
    expect(stored[1].body.includes(Buffer.from('Helena'))).toBe(false);
    // Not a readable ZIP: no local-file header anywhere. (Two random ciphertext bytes can spell "PK".)
    expect(stored[1].body.includes(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    const view = await asPatient<{ requests: Req[] }>(h, helenaClient, 'lgpd.portal.get', { patientId: helena.patientId });
    const done = view.requests.find((x) => x.id === requestId)!;
    expect(done).toMatchObject({ status: 'completed', export: { status: 'ready', downloads: 0 } });
    expect(done.export!.contents).toMatchObject({ contacts: 2, alerts: 1, consents: 3, passportLinks: 1 });
    expect((await portalNotes(helena.patientId)).filter((n) => n.source_type === 'lgpd_request_export_ready')).toEqual([{ category: 'portal.privacy', source_type: 'lgpd_request_export_ready', link: `/privacidade?pedido=${requestId}` }]);
  });

  it('downloads only with a fresh code; the file is the complete copy', async () => {
    const challenge = await asPatient<{ challengeId: string; channel: string; hint: string }>(h, helenaClient, 'lgpd.portal.exports.request_code', { patientId: helena.patientId, requestId });
    expect(challenge.channel).toBe('email');
    const code = lastEmailCode(h, 'helena@lgpd.test');
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.exports.download', { patientId: helena.patientId, requestId, challengeId: challenge.challengeId, code: code === '000000' ? '111111' : '000000' }), 'otp_invalid');
    // The challenge is spent: even the right code needs a new one.
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.exports.download', { patientId: helena.patientId, requestId, challengeId: challenge.challengeId, code }), 'otp_invalid');
    const again = await asPatient<{ challengeId: string }>(h, helenaClient, 'lgpd.portal.exports.request_code', { patientId: helena.patientId, requestId });
    // Another patient cannot use it.
    await expectCode(asPatient(h, brunoClient, 'lgpd.portal.exports.download', { patientId: bruno.patientId, requestId, challengeId: again.challengeId, code: lastEmailCode(h, 'helena@lgpd.test') }), 'not_found');
    const again2 = await asPatient<{ challengeId: string }>(h, helenaClient, 'lgpd.portal.exports.request_code', { patientId: helena.patientId, requestId });
    const dl = await asPatient<{ url: string; fileName: string; byteSize: number }>(h, helenaClient, 'lgpd.portal.exports.download', { patientId: helena.patientId, requestId, challengeId: again2.challengeId, code: lastEmailCode(h, 'helena@lgpd.test') });
    downloadUrl = dl.url;
    expect(dl.fileName).toMatch(/^dados-AF-\d{4}-\d{4}-\d{2}-\d{2}\.zip$/);
    const file = await openExportDownload(h.services, idOf(dl.url), queryOf(dl.url), meta);
    const zip = await readAll(file.stream);
    expect(zip.length).toBe(dl.byteSize);
    const reader = new ZipReader(new Uint8Array(zip));
    expect(reader.names().sort()).toEqual(['dados.json', 'resumo.html']);
    const json = JSON.parse(Buffer.from(reader.read('dados.json')).toString('utf8')) as { patient: { fullName: string }; contacts: { value: string }[]; alerts: { description: string }[]; consents: unknown[]; privacyRequests: unknown[] };
    expect(json.patient.fullName).toBe('Helena Duarte');
    expect(json.contacts.map((x) => x.value).sort()).toEqual(['+5511987650001', 'helena@lgpd.test']);
    expect(json.alerts[0]!.description).toBe('Alergia a dipirona');
    expect(json.consents).toHaveLength(3);
    expect(Buffer.from(reader.read('resumo.html')).toString('utf8')).toContain('Alergia a dipirona');
    // A tampered signature or another export id never opens.
    await expectCode(openExportDownload(h.services, idOf(dl.url), { ...queryOf(dl.url), sig: '0'.repeat(64) }, meta), 'not_found');
    expect(await auditCount(h, { action: 'lgpd.export.downloaded' })).toBe(1);
  });

  it('staff download needs the permission and a recent second factor', async () => {
    await expectCode(call(h, 'lgpd.exports.download', { requestId }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'lgpd.exports.download', { requestId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    await stepUp(h, mgr);
    const dl = await call<{ url: string }>(h, 'lgpd.exports.download', { requestId }, { session: mgr, tenant: c.tenant });
    expect(dl.url).toMatch(/^\/v1\/lgpd\/exports\/[\w-]+\/download\?v=lgpd-export&exp=\d+&sig=[0-9a-f]{64}$/);
  });
});

describe('corrections', () => {
  let requestId: string;

  it('the patient asks with a section, details and an attachment; decision holders are told', async () => {
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.requests.create', { patientId: helena.patientId, kind: 'correction', details: 'Meu nome está errado' }), 'validation_failed');
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.requests.create', { patientId: helena.patientId, kind: 'export', section: 'identity' }), 'validation_failed');
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    const upload = await executeAction(registry.get('lgpd.portal.attachments.upload')!, { patientId: helena.patientId, contentType: 'application/pdf' }, {
      services: h.services,
      actor: null,
      tenant: { orgId: null, clinicId: null },
      request: { requestId: crypto.randomUUID(), ip: helenaClient.ip, userAgent: helenaClient.userAgent, deviceUuid: helenaClient.deviceUuid },
      locale: 'pt-BR',
      rawBody: pdf,
      patient: await resolvePortalSession(h.services, helenaClient.token),
    });
    const att = upload.output as { attachmentId: string };
    expect(att.attachmentId).toBeDefined();
    const r = await asPatient<Req>(h, helenaClient, 'lgpd.portal.requests.create', { patientId: helena.patientId, kind: 'correction', section: 'identity', details: 'Meu nome correto é Helena Duarte Souza e o e-mail novo é helena.souza@lgpd.test', attachmentId: att.attachmentId });
    requestId = r.id;
    expect(r).toMatchObject({ status: 'open', deadline: 'on_time' });
    const raw = await db((tx) => tx.execute<{ details_ciphertext: string }>(sql`select details_ciphertext from lgpd_requests where id = ${requestId}`));
    expect(raw.rows[0]!.details_ciphertext).not.toContain('Souza');
    const notes = await notificationsFor(mgr.userId, 'lgpd.request');
    expect(notes.map((n) => n.link)).toContain(`/privacidade/pedidos/${requestId}`);
  });

  it('only decision holders apply it, through the patient actions, with before and after', async () => {
    const detail = await call<{ current: { fullName: string; contacts: { id: string; kind: string; value: string }[] }; attachmentUrl: string | null; canDecide: boolean }>(h, 'lgpd.requests.get', { requestId }, { session: mgr, tenant: c.tenant });
    expect(detail.current.fullName).toBe('Helena Duarte');
    expect(detail.canDecide).toBe(true);
    expect(detail.attachmentUrl).toMatch(/^\/v1\/files\//);
    const email = detail.current.contacts.find((x) => x.kind === 'email')!;
    const input = { requestId, response: 'Nome e e-mail corrigidos conforme o documento enviado.', changes: { patient: { fullName: 'Helena Duarte Souza' }, addContacts: [{ kind: 'email', value: 'helena.souza@lgpd.test' }], removeContactIds: [email.id] } };
    await expectCode(call(h, 'lgpd.requests.accept', input, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'lgpd.requests.accept', input, { session: other.owner, tenant: other.tenant }), 'not_found');
    await stepUp(h, mgr);
    const assignees = await call<{ items: { id: string; name: string }[] }>(h, 'lgpd.requests.assignees', { requestId }, { session: mgr, tenant: c.tenant });
    expect(assignees.items.map((u) => u.id)).toContain(mgr.userId);
    expect(assignees.items.map((u) => u.id)).not.toContain(rec.userId);
    await expectCode(call(h, 'lgpd.requests.assignees', { requestId }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'lgpd.requests.assign', { requestId, userId: rec.userId }, { session: mgr, tenant: c.tenant }), 'validation_failed');
    expect(await call(h, 'lgpd.requests.assign', { requestId, userId: mgr.userId }, { session: mgr, tenant: c.tenant })).toMatchObject({ status: 'in_review', assignedTo: { id: mgr.userId } });
    const done = await call<Req>(h, 'lgpd.requests.accept', input, { session: mgr, tenant: c.tenant });
    expect(done).toMatchObject({ status: 'completed', appliedFields: ['fullName', 'contacts.remove', 'contacts.add'] });
    const patient = await call<{ fullName: string; contacts: { value: string }[] }>(h, 'patients.get', { patientId: helena.patientId }, { session: c.owner, tenant: c.tenant });
    expect(patient.fullName).toBe('Helena Duarte Souza');
    expect(patient.contacts.map((x) => x.value).sort()).toEqual(['+5511987650001', 'helena.souza@lgpd.test']);
    const after = await call<{ applied: { before: Record<string, unknown>; after: Record<string, unknown> } }>(h, 'lgpd.requests.get', { requestId }, { session: mgr, tenant: c.tenant });
    expect(after.applied.before.fullName).toBe('Helena Duarte');
    expect(after.applied.after.fullName).toBe('Helena Duarte Souza');
    expect(after.applied.after['contacts.add']).toEqual([{ kind: 'email', value: 'helena.souza@lgpd.test' }]);
    await expectCode(call(h, 'lgpd.requests.accept', input, { session: mgr, tenant: c.tenant }), 'invalid_state');
    expect((await portalNotes(helena.patientId)).some((n) => n.source_type === 'lgpd_request_completed')).toBe(true);
    const view = await asPatient<{ requests: Req[] }>(h, helenaClient, 'lgpd.portal.get', { patientId: helena.patientId });
    expect(view.requests.find((x) => x.id === requestId)!.decision).toBe(input.response);
    expect(await auditCount(h, { action: 'patients.update', outcome: 'success' })).toBeGreaterThan(0);
  });

  it('a rejection needs a reason and a fitting legal basis', async () => {
    const r = await call<Req>(h, 'lgpd.requests.create', { patientId: bruno.patientId, kind: 'correction', section: 'clinical_record', details: 'Quero retirar a anotação da sessão 2', reason: 'Pedido feito na recepção' }, { session: rec, tenant: c.tenant });
    await expectCode(call(h, 'lgpd.requests.create', { patientId: bruno.patientId, kind: 'export' }, { session: rec, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'lgpd.requests.reject', { requestId: r.id, response: 'O registro clínico deve ser mantido.', legalBasis: 'consent_withdrawn' }, { session: mgr, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'lgpd.requests.reject', { requestId: r.id, response: 'curto', legalBasis: 'legal_retention' }, { session: mgr, tenant: c.tenant }), 'validation_failed');
    const out = await call<Req>(h, 'lgpd.requests.reject', { requestId: r.id, response: 'O prontuário é mantido por obrigação legal; a correção foi registrada como adendo.', legalBasis: 'legal_retention' }, { session: mgr, tenant: c.tenant });
    expect(out).toMatchObject({ status: 'rejected', legalBasis: 'legal_retention' });
    // The patient sees the answer; another patient cannot reach the request.
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.requests.cancel', { patientId: helena.patientId, requestId: r.id }), 'not_found');
    const mine = await asPatient<{ requests: Req[] }>(h, brunoClient, 'lgpd.portal.get', { patientId: bruno.patientId });
    expect(mine.requests.map((x) => x.status)).toEqual(['rejected']);
  });
});

describe('deletion', () => {
  it('ends the revocable consents and archives the record (restorable), keeping what the law requires', async () => {
    const r = await asPatient<Req>(h, brunoClient, 'lgpd.portal.requests.create', { patientId: bruno.patientId, kind: 'deletion', details: 'Não quero mais ser paciente' });
    await call(h, 'consents.record', { patientId: bruno.patientId, purpose: 'marketing', textVersion: '2026-11' }, { session: c.owner, tenant: c.tenant });
    await call(h, 'consents.record', { patientId: bruno.patientId, purpose: 'treatment', textVersion: '2026-11' }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'lgpd.requests.accept', { requestId: r.id, response: 'Atendido.' }, { session: mgr, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'lgpd.requests.reject', { requestId: r.id, response: 'Não se aplica a este caso concreto.', legalBasis: 'not_applicable' }, { session: mgr, tenant: c.tenant }), 'validation_failed');
    const out = await call<Req>(h, 'lgpd.requests.accept', { requestId: r.id, response: 'Cadastro arquivado e consentimentos encerrados; o prontuário é mantido por 20 anos (obrigação legal).', legalBasis: 'legal_retention', deletion: { revokeConsents: true, archivePatient: true } }, { session: mgr, tenant: c.tenant });
    expect(out).toMatchObject({ status: 'completed', appliedFields: ['consents', 'archived'], legalBasis: 'legal_retention' });
    const consents = await db((tx) => tx.execute<{ purpose: string; revoked: boolean }>(sql`select purpose, revoked_at is not null as revoked from patient_consents where patient_id = ${bruno.patientId} order by purpose`));
    expect(consents.rows).toEqual([
      { purpose: 'marketing', revoked: true },
      { purpose: 'treatment', revoked: false },
    ]);
    const p = await db((tx) => tx.execute<{ deleted_at: Date | null }>(sql`select deleted_at from patients where id = ${bruno.patientId}`));
    expect(p.rows[0]!.deleted_at).not.toBeNull();
    await call(h, 'patients.restore', { patientId: bruno.patientId }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'lgpd.requests.accept', { requestId: r.id, response: 'De novo.', legalBasis: 'legal_retention', deletion: { revokeConsents: true, archivePatient: true } }, { session: mgr, tenant: c.tenant }), 'invalid_state');
  });
});

describe('export expiry', () => {
  it('the signed address expires in minutes; the file is purged when the export expires', async () => {
    h.advance((LGPD_POLICY.downloadUrlSeconds + 5) * 1000);
    await expectCode(openExportDownload(h.services, idOf(downloadUrl), queryOf(downloadUrl), meta), 'link_expired');
    h.advance(7 * DAY);
    const out = await lgpdMaintenance(h.services);
    expect(out.purged).toBe(1);
    expect([...h.storage.objects.keys()].some((k) => k.includes(idOf(downloadUrl)))).toBe(false);
    const row = await db((tx) => tx.execute<{ status: string; dek_ciphertext: string | null; purged_at: Date | null }>(sql`select status, dek_ciphertext, purged_at from lgpd_exports where request_id = ${exportRequestId}`));
    expect(row.rows[0]).toMatchObject({ status: 'expired', dek_ciphertext: null });
    // The request record stays.
    const view = await asPatient<{ requests: Req[] }>(h, helenaClient, 'lgpd.portal.get', { patientId: helena.patientId });
    expect(view.requests.find((x) => x.id === exportRequestId)!.export!.status).toBe('expired');
    await expectCode(asPatient(h, helenaClient, 'lgpd.portal.exports.request_code', { patientId: helena.patientId, requestId: exportRequestId }), 'link_expired');
  });
});

describe('deadlines and escalation', () => {
  it('reminds before the deadline, escalates when late and repeats until answered', async () => {
    const r = await asPatient<Req>(h, helenaClient, 'lgpd.portal.requests.create', { patientId: helena.patientId, kind: 'correction', section: 'address', details: 'Mudei de endereço: Rua Nova, 100' });
    expect(await escalateDeadlines(h.services)).toBe(0);
    // responseDays is 10: two days before the deadline.
    h.advance(8 * DAY);
    expect(await escalateDeadlines(h.services)).toBe(1);
    expect(await escalateDeadlines(h.services)).toBe(0);
    const soon = (await notificationsFor(mgr.userId, 'lgpd.deadline')).filter((n) => n.link.endsWith(r.id));
    expect(soon.map((n) => n.priority)).toEqual(['normal']);
    h.advance(2 * DAY + 60_000);
    const list = await call<{ items: (Req & { deadline: string })[]; counts: { overdue: number } }>(h, 'lgpd.requests.list', { status: 'open', overdue: true }, { session: await again(mgr, 'mgr@lgpd.test'), tenant: c.tenant });
    expect(list.items.map((x) => x.id)).toEqual([r.id]);
    expect(list.items[0]!.deadline).toBe('overdue');
    expect(list.counts.overdue).toBe(1);
    expect(await escalateDeadlines(h.services)).toBe(1);
    expect(await escalateDeadlines(h.services)).toBe(0);
    h.advance(LGPD_POLICY.reEscalateMs + 60_000);
    expect(await escalateDeadlines(h.services)).toBe(1);
    const all = (await notificationsFor(mgr.userId, 'lgpd.deadline')).filter((n) => n.link.endsWith(r.id));
    expect(all.map((n) => n.priority)).toEqual(['normal', 'high', 'urgent']);
    // The owner (organization holder) hears about late requests too.
    expect((await notificationsFor(c.owner.userId, 'lgpd.deadline')).some((n) => n.link.endsWith(r.id))).toBe(true);
    // Answering stops it.
    const m = await again(mgr, 'mgr@lgpd.test');
    await stepUp(h, m);
    await call(h, 'lgpd.requests.accept', { requestId: r.id, response: 'Endereço atualizado.', changes: { patient: { address: { line1: 'Rua Nova, 100', city: 'São Paulo', country: 'BR' } } } }, { session: m, tenant: c.tenant });
    h.advance(LGPD_POLICY.reEscalateMs + 60_000);
    expect(await escalateDeadlines(h.services)).toBe(0);
  });

  it('lists only what the person may see', async () => {
    await expectCode(call(h, 'lgpd.requests.list', {}, { session: await again(pro, 'pro@lgpd.test'), tenant: c.tenant }), 'permission_denied');
    // Reception of the unit sees the unit's requests, newest first, with the patient named.
    const all = await call<{ items: { patient: { name: string }; kind: string }[] }>(h, 'lgpd.requests.list', { status: 'all' }, { session: await again(rec, 'rec@lgpd.test'), tenant: c.tenant });
    expect(all.items.length).toBeGreaterThanOrEqual(4);
    expect(all.items.every((x) => ['Helena Duarte Souza', 'Bruno Lima'].includes(x.patient.name))).toBe(true);
  });
});
