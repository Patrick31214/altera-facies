import { sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { registerPatientMessenger, type PatientMessage } from '../src/index';
import { configureDocuments } from '../src/domain/documents/config';
import { readPdf } from '../src/domain/documents/files';
import { verifyPdfSignatures } from '../src/domain/documents/pades';
import { expireSigningRequests, LIMITS } from '../src/domain/documents/signing';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, type Harness, type Session } from './harness';
import { sealP12 } from './documents-pki';

let h: Harness;
let c: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let fin: Session;
const sent: PatientMessage[] = [];
let toxin: string;
let filler: string;
let patientId: string;
let otherPatientId: string;
let sessionId: string;
const SEAL = sealP12('selo-teste');

type Doc = {
  id: string;
  status: string;
  title: string;
  kind: string;
  sha256: string;
  originalSha256: string;
  pageCount: number;
  patientSignedAt: string | null;
  template: { id: string; version: number | null } | null;
  content: { facts: { label: string; value: string }[]; blocks: { kind: string; text?: string; items?: string[] }[]; signers: { name: string }[] };
  pendingRequest: { id: string } | null;
  requests: { id: string; status: string; failedAttempts: number; codesSent: number }[];
  signatures: { kind: string; chainTrust: string; signerName: string }[];
  capabilities: { seal: { available: boolean; reason: string | null }; canRequestPatientSignature: boolean; patientBlock: string | null; professionalBlock: string | null };
};
type Tpl = { id: string; name: string; templateKey: string | null; publishedVersionId: string | null; publishedNumber: number | null; hasDraft: boolean; procedureIds: string[]; draft: { contentHash: string; number: number } | null; published: { number: number } | null };
type View = { status: string; patientFirstName: string; channels: { channel: string; hint: string }[]; code: { attemptsLeft: number; codesLeft: number } | null; sealAvailable: boolean };
type Reading = { accessKey: string; content: { facts: { value: string }[] }; pdfUrl: string; sha256: string };

const T = () => c.tenant;
const as = <R>(s: Session, id: string, input: unknown) => call<R>(h, id, input, { session: s, tenant: T() });
const anon = <R>(id: string, input: unknown) => call<R>(h, id, input);
const lastMail = (re: RegExp) => {
  for (let i = h.mailer.sent.length - 1; i >= 0; i--) {
    const m = re.exec(h.mailer.sent[i]!.text);
    if (m) return m[1]!;
  }
  throw new Error(`no mail matching ${re}`);
};
const linkToken = () => lastMail(/assinar\/([\w-]{43})/);
const mailedCode = () => lastMail(/ (\d{6})\. /);
const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);

async function dbRefuses(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(
    () => null,
    (error: unknown) => error as Error & { cause?: Error },
  );
  expect(e).not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ''}`).toMatch(re);
}

async function issue(templateKey: string, patient = patientId, extra: Record<string, unknown> = {}) {
  const tpls = await as<{ items: Tpl[] }>(c.owner, 'documents.templates.list', {});
  const t = tpls.items.find((x) => x.templateKey === templateKey)!;
  return as<Doc>(pro, 'documents.issue', { patientId: patient, templateId: t.id, ...extra });
}

async function sendLink(documentId: string, channel: 'email' | 'whatsapp' = 'email', s: Session = rec) {
  const r = await as<{ signingUrl: string; request: { id: string } }>(s, 'documents.signing.send', { documentId, channel });
  return { token: /assinar\/([\w-]{43})$/.exec(r.signingUrl)![1]!, requestId: r.request.id };
}

beforeAll(async () => {
  h = await createHarness('documents');
  c = await clinicFixture(h);
  pro = await c.member('professional', 'pro@documents.test', 'Dra. Paula Prof');
  pro2 = await c.member('professional', 'pro2@documents.test', 'Dr. Rafael Outro');
  rec = await c.member('reception', 'rec@documents.test', 'Rita Recepção');
  fin = await c.member('finance', 'fin@documents.test', 'Fábio Financeiro');
  registerPatientMessenger({
    send: (_ctx, m) => {
      sent.push(m);
      return Promise.resolve({ channel: 'whatsapp', messageId: `wamid.${sent.length}`, status: 'queued' });
    },
  });
  await call(h, 'org.clinic.update', { clinicId: c.clinicId, address: { line1: 'Rua Augusta, 100', district: 'Consolação', city: 'São Paulo', region: 'SP', postalCode: '01305-000' }, taxId: { type: 'br.cnpj', value: '11.222.333/0001-81' } }, { session: c.owner, tenant: { orgId: c.orgId } });
  toxin = (await as<{ id: string }>(c.owner, 'procedures.create', { name: 'Toxina botulínica', category: 'toxin' })).id;
  filler = (await as<{ id: string }>(c.owner, 'procedures.create', { name: 'Preenchimento labial', category: 'filler', consentTemplateKey: 'consent_filler' })).id;
  const p = await as<{ id: string }>(c.owner, 'patients.create', {
    fullName: 'Helena Duarte',
    birthDate: '1985-03-15',
    responsibleProfessionalId: pro.userId,
    contacts: [
      { kind: 'email', value: 'helena@example.com', isPrimary: true },
      { kind: 'phone', value: '+55 11 98888-7777', whatsapp: true },
    ],
    documents: [{ country: 'BR', type: 'br.cpf', value: '123.456.789-09' }],
  });
  patientId = p.id;
  otherPatientId = (await as<{ id: string }>(c.owner, 'patients.create', { fullName: 'Outra Pessoa', birthDate: '1990-01-20', responsibleProfessionalId: pro2.userId, contacts: [{ kind: 'email', value: 'outra@example.com' }], documents: [{ country: 'BR', type: 'br.cpf', value: '529.982.247-25' }] })).id;
  sessionId = (await as<{ id: string }>(pro, 'sessions.create', { patientId, procedureId: toxin, startsAt: new Date(Date.now() + 3_600_000).toISOString(), professionalId: pro.userId })).id;
  for (const key of ['treatment_terms', 'image_use', 'consent_toxin', 'consent_filler', 'consent_biostimulator', 'post_care']) {
    await as(c.owner, 'documents.templates.install', { templateKey: key });
  }
  configureDocuments({ seal: { p12Base64: SEAL.base64, password: 'selo-teste' }, pscs: [], icpRedirectUri: null, icpCertificates: [], requestTtlDays: 7 });
}, 240_000);

afterAll(async () => {
  configureDocuments({ seal: null });
  await h?.close();
});

describe('templates', () => {
  it('installs built-ins once, linked to the procedures of their categories', async () => {
    const list = await as<{ items: Tpl[]; builtins: { key: string; installed: boolean }[]; purposes: { key: string; label: string }[] }>(rec, 'documents.templates.list', {});
    expect(list.builtins.every((b) => b.installed)).toBe(true);
    expect(list.purposes).toContainEqual({ key: 'treatment', label: expect.any(String) as string });
    const tox = list.items.find((t) => t.templateKey === 'consent_toxin')!;
    expect(tox.procedureIds).toEqual([toxin]);
    expect(tox.publishedNumber).toBe(1);
    await expectCode(as(c.owner, 'documents.templates.install', { templateKey: 'consent_toxin' }), 'already_exists');
    await expectCode(as(c.owner, 'documents.templates.install', { templateKey: 'nope' }), 'not_found');
    // Suggestions for the procedure: linked templates and the procedure's own template key.
    const opts = await as<{ templates: { id: string; suggested: boolean }[]; sessions: { id: string }[]; professionals: { id: string }[]; defaultProfessionalId: string }>(pro, 'documents.issue_options', { patientId, procedureId: filler });
    const fil = list.items.find((t) => t.templateKey === 'consent_filler')!;
    expect(opts.templates[0]!.id).toBe(fil.id);
    expect(opts.templates.find((t) => t.id === fil.id)!.suggested).toBe(true);
    expect(opts.sessions.map((s) => s.id)).toContain(sessionId);
    expect(opts.professionals.map((p) => p.id)).toEqual(expect.arrayContaining([pro.userId, pro2.userId]));
    expect(opts.defaultProfessionalId).toBe(pro.userId);
  });

  it('versions templates: drafts change, published versions are frozen, publishing needs the reviewed content', async () => {
    const created = await as<Tpl>(c.owner, 'documents.templates.create', {
      name: 'Contrato de pacote',
      kind: 'contract',
      consentPurposes: ['treatment'],
      title: 'Contrato — {{patient.name}}',
      blocks: [{ kind: 'paragraph', text: 'Eu, {{patient.name}}, contrato {{clinic.name}}.' }],
    });
    expect(created.draft?.number).toBe(1);
    expect(created.publishedVersionId).toBeNull();
    await expectCode(as(c.owner, 'documents.templates.save_draft', { templateId: created.id, title: 'X {{foo}}', blocks: [{ kind: 'paragraph', text: 'a' }] }), 'validation_failed');
    await expectCode(as(c.owner, 'documents.templates.create', { name: 'Ruim', kind: 'consent', consentPurposes: ['nope'], title: 'Título', blocks: [{ kind: 'paragraph', text: 'a' }] }), 'validation_failed');
    await expectCode(as(c.owner, 'documents.templates.create', { name: 'Sem signatário', kind: 'consent', requiresPatientSignature: false, title: 'Título', blocks: [{ kind: 'paragraph', text: 'a' }] }), 'validation_failed');
    await expectCode(as(c.owner, 'documents.templates.publish', { templateId: created.id, contentHash: '0'.repeat(64) }), 'conflict');
    const v1 = await as<Tpl>(c.owner, 'documents.templates.publish', { templateId: created.id, contentHash: created.draft!.contentHash });
    expect(v1.publishedNumber).toBe(1);
    expect(v1.hasDraft).toBe(false);
    // The database refuses to change a published version.
    await dbRefuses(db((tx) => tx.execute(sql`update document_template_versions set title = 'mudado' where id = ${v1.publishedVersionId}`)), /never changes/);
    await expectCode(as(c.owner, 'documents.templates.discard_draft', { templateId: created.id }), 'conflict');
    const d2 = await as<Tpl>(c.owner, 'documents.templates.save_draft', { templateId: created.id, title: 'Contrato v2 — {{patient.name}}', blocks: [{ kind: 'heading', text: 'Objeto' }, { kind: 'bullets', items: ['{{procedure.name}}'] }] });
    expect(d2.draft?.number).toBe(2);
    expect(d2.publishedNumber).toBe(1);
    // Issuing while a draft exists uses the published version.
    const doc1 = await as<Doc>(pro, 'documents.issue', { patientId, templateId: created.id });
    expect(doc1.template?.version).toBe(1);
    expect(doc1.title).toBe('Contrato — Helena Duarte');
    const v2 = await as<Tpl>(c.owner, 'documents.templates.publish', { templateId: created.id, contentHash: d2.draft!.contentHash });
    expect(v2.publishedNumber).toBe(2);
    // v2 uses {{procedure.name}}: without a procedure the data is missing.
    const missing = await expectCode(as(pro, 'documents.issue', { patientId, templateId: created.id }), 'validation_failed');
    expect((missing.details as { missing: string[] }).missing).toEqual(['procedure.name']);
    const doc2 = await as<Doc>(pro, 'documents.issue', { patientId, templateId: created.id, sessionId });
    expect(doc2.template?.version).toBe(2);
    expect(doc2.content.blocks[1]!.items).toEqual(['Toxina botulínica']);
    // Settings, links, archive and restore.
    await as(c.owner, 'documents.templates.update', { templateId: created.id, name: 'Contrato de pacote anual' });
    const linked = await as<Tpl>(c.owner, 'documents.templates.link_procedures', { templateId: created.id, procedureIds: [toxin, filler] });
    expect(linked.procedureIds.sort()).toEqual([toxin, filler].sort());
    expect((await as<Tpl>(c.owner, 'documents.templates.link_procedures', { templateId: created.id, procedureIds: [filler] })).procedureIds).toEqual([filler]);
    await expectCode(as(c.owner, 'documents.templates.link_procedures', { templateId: created.id, procedureIds: [patientId] }), 'not_found');
    await as(c.owner, 'documents.templates.archive', { templateId: created.id, reason: 'Substituído pelo novo contrato' });
    await expectCode(as(pro, 'documents.issue', { patientId, templateId: created.id }), 'not_found');
    const archived = await as<{ items: Tpl[] }>(c.owner, 'documents.templates.list', { archived: 'true' });
    expect(archived.items.map((t) => t.id)).toContain(created.id);
    await as(c.owner, 'documents.templates.restore', { templateId: created.id });
    expect((await as<Tpl>(rec, 'documents.templates.get', { templateId: created.id })).published?.number).toBe(2);
    expect(await auditCount(h, { action: 'documents.templates.publish' })).toBeGreaterThanOrEqual(2);
  });

  it('copies a template into a new draft and discards drafts', async () => {
    const list = await as<{ items: Tpl[] }>(c.owner, 'documents.templates.list', {});
    const src = list.items.find((t) => t.templateKey === 'post_care')!;
    const copy = await as<Tpl>(c.owner, 'documents.templates.create', { name: 'Cuidados (cópia)', kind: 'post_care', copyFromTemplateId: src.id, requiresPatientSignature: true });
    expect(copy.draft).not.toBeNull();
    await as(c.owner, 'documents.templates.save_draft', { templateId: src.id, title: 'Cuidados após o procedimento', blocks: [{ kind: 'paragraph', text: 'Evite sol.' }] });
    const discarded = await as<Tpl>(c.owner, 'documents.templates.discard_draft', { templateId: src.id });
    expect(discarded.hasDraft).toBe(false);
    expect(discarded.publishedNumber).toBe(1);
  });
});

describe('issuing', () => {
  it('freezes the content and stores an encrypted PDF/A with its SHA-256', async () => {
    const d = await issue('consent_toxin', patientId, { sessionId });
    expect(d.status).toBe('issued');
    expect(d.kind).toBe('consent');
    expect(d.content.facts.map((f) => f.value)).toEqual(expect.arrayContaining(['Helena Duarte', 'CPF 123.456.789-09', 'Toxina botulínica', 'Dra. Paula Prof']));
    expect(d.capabilities).toMatchObject({ seal: { available: true, reason: null }, canRequestPatientSignature: true, patientBlock: null, professionalBlock: 'patient_signature_pending' });
    const [row] = (await db((tx) => tx.execute<{ original_object_id: string; content_ciphertext: string }>(sql`select original_object_id, content_ciphertext from documents where id = ${d.id}`))).rows;
    expect(row!.content_ciphertext).not.toContain('Helena');
    const stored = [...h.storage.objects.values()].map((o) => o.body.toString('latin1'));
    expect(stored.some((s) => s.includes('%PDF'))).toBe(false);
    const pdf = await db((tx) => readPdf(tx, h.services, row!.original_object_id, d.sha256));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(d.pageCount);
    expect(pdf.toString('latin1')).toContain('pdfaid:part');
    const link = await as<{ url: string; fileName: string; sha256: string }>(rec, 'documents.download', { documentId: d.id });
    expect(link.url).toMatch(/^\/v1\/files\/[0-9a-f-]+\/content\?v=original&exp=\d+&sig=[0-9a-f]{64}$/);
    expect(link.fileName).toMatch(/\.pdf$/);
    expect(link.sha256).toBe(d.sha256);
    // The issued content never changes (database trigger).
    await dbRefuses(db((tx) => tx.execute(sql`update documents set content_ciphertext = 'x' where id = ${d.id}`)), /never changes/);
    expect(await auditCount(h, { action: 'documents.issue' })).toBeGreaterThanOrEqual(1);
    const verification = await as<{ intact: boolean; signatures: unknown[] }>(rec, 'documents.verify', { documentId: d.id });
    expect(verification).toMatchObject({ intact: true, signatures: [] });
  });

  it('is permission-gated and default deny', async () => {
    const d = await issue('image_use');
    await expectCode(as(fin, 'documents.list', { patientId }), 'permission_denied');
    await expectCode(as(fin, 'documents.get', { documentId: d.id }), 'permission_denied');
    await expectCode(as(fin, 'documents.templates.list', {}), 'permission_denied');
    await expectCode(as(rec, 'documents.templates.create', { name: 'Xyz', kind: 'other', title: 'Título', blocks: [{ kind: 'paragraph', text: 'a' }] }), 'permission_denied');
    await expectCode(as(rec, 'documents.evidence', { documentId: d.id }), 'permission_denied');
    await expectCode(as(rec, 'documents.archive', { documentId: d.id, reason: 'emitido por engano' }), 'permission_denied');
    await expectCode(call(h, 'documents.list', { patientId }, { tenant: T() }), 'unauthenticated');
    // Professionals hold evidence only for their own patients.
    await as(pro, 'documents.evidence', { documentId: d.id });
    await expectCode(as(pro2, 'documents.evidence', { documentId: d.id }), 'permission_denied');
    // Another organization sees nothing.
    const other = await clinicFixture(h, { founder: c.founder, name: 'Outra Clínica' });
    await expectCode(call(h, 'documents.get', { documentId: d.id }, { session: other.owner, tenant: other.tenant }), 'not_found');
    expect(await auditCount(h, { action: 'documents.evidence', outcome: 'denied' })).toBeGreaterThanOrEqual(1);
  });

  it('archives (cancelling the pending request) and restores', async () => {
    const d = await issue('image_use');
    const { token } = await sendLink(d.id);
    await as(c.owner, 'documents.archive', { documentId: d.id, reason: 'Emitido por engano' });
    await expectCode(anon('documents.signing.send_code', { token, channel: 'email' }), 'link_revoked');
    const list = await as<{ items: { id: string }[] }>(rec, 'documents.list', { patientId });
    expect(list.items.map((x) => x.id)).not.toContain(d.id);
    const archived = await as<{ items: { id: string; archived: boolean }[] }>(rec, 'documents.list', { patientId, archived: 'true' });
    expect(archived.items.find((x) => x.id === d.id)?.archived).toBe(true);
    await as(c.owner, 'documents.restore', { documentId: d.id });
    const back = await as<Doc>(rec, 'documents.get', { documentId: d.id });
    expect(back.requests[0]!.status).toBe('cancelled');
    expect(back.capabilities.canRequestPatientSignature).toBe(true);
  });

  it('pages the patient’s documents', async () => {
    const first = await as<{ items: { id: string }[]; nextCursor: string | null }>(rec, 'documents.list', { patientId, limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await as<{ items: { id: string }[] }>(rec, 'documents.list', { patientId, limit: 2, cursor: first.nextCursor });
    expect(second.items.map((x) => x.id)).not.toContain(first.items[0]!.id);
  });
});

describe('patient signature (one-time code)', () => {
  it('refuses to send for signature when the platform seal is not configured', async () => {
    const d = await issue('treatment_terms');
    configureDocuments({ seal: null });
    const e = await expectCode(sendLink(d.id), 'signature_not_configured');
    expect(e.details).toMatchObject({ reason: 'seal_not_configured' });
    const detail = await as<Doc>(rec, 'documents.get', { documentId: d.id });
    expect(detail.capabilities).toMatchObject({ seal: { available: false, reason: 'seal_not_configured' }, canRequestPatientSignature: false });
    configureDocuments({ seal: { p12Base64: SEAL.base64, password: 'selo-teste' } });
  });

  it('signs end to end: link, code, reading, signature, seal, evidence and consents', async () => {
    const d = await issue('treatment_terms', patientId, { sessionId });
    const mailsBefore = h.mailer.sent.length;
    const { token } = await sendLink(d.id, 'email');
    expect(h.mailer.sent.length).toBe(mailsBefore + 1);
    expect(linkToken()).toBe(token);
    await expectCode(sendLink(d.id), 'conflict');
    // The page shows only the first name until the code is confirmed.
    const view = await anon<View>('documents.signing.view', { token });
    expect(view).toMatchObject({ status: 'pending', patientFirstName: 'Helena', code: null, sealAvailable: true });
    expect(view.channels.map((x) => x.channel).sort()).toEqual(['email', 'whatsapp']);
    expect(JSON.stringify(view)).not.toContain('123.456');
    await expectCode(anon('documents.signing.verify_code', { token, otp: '000000' }), 'otp_invalid');
    const afterCode = await anon<View>('documents.signing.send_code', { token, channel: 'email' });
    expect(afterCode.code).toMatchObject({ attemptsLeft: LIMITS.attemptsPerCode, codesLeft: LIMITS.codesPerRequest - 1 });
    const code = mailedCode();
    await expectCode(anon('documents.signing.send_code', { token, channel: 'email' }), 'rate_limited');
    // A wrong code is counted even though the request fails.
    const wrong = code === '123456' ? '654321' : '123456';
    const e = await expectCode(anon('documents.signing.verify_code', { token, otp: wrong }), 'otp_invalid');
    expect(e.details).toMatchObject({ reason: 'wrong_code', attemptsLeft: LIMITS.attemptsPerCode - 1 });
    const reading = await anon<Reading>('documents.signing.verify_code', { token, otp: code });
    expect(reading.content.facts.map((f) => f.value)).toContain('CPF 123.456.789-09');
    expect(reading.pdfUrl).toMatch(/^\/v1\/files\//);
    // The code is single-use; the access key reads again.
    await expectCode(anon('documents.signing.verify_code', { token, otp: code }), 'otp_invalid');
    await anon<Reading>('documents.signing.read', { token, accessKey: reading.accessKey });
    await expectCode(anon('documents.signing.read', { token, accessKey: 'x'.repeat(43) }), 'otp_invalid');
    const signed = await anon<{ status: string; downloadUrl: string; sha256: string }>('documents.signing.sign', { token, accessKey: reading.accessKey, accepted: true });
    expect(signed.status).toBe('signed');
    await expectCode(anon('documents.signing.sign', { token, accessKey: reading.accessKey, accepted: true }), 'invalid_state');
    expect((await anon<View>('documents.signing.view', { token })).status).toBe('signed');

    const after = await as<Doc>(pro, 'documents.get', { documentId: d.id });
    expect(after.status).toBe('signed');
    expect(after.patientSignedAt).not.toBeNull();
    expect(after.pageCount).toBe(d.pageCount + 1);
    expect(after.sha256).toBe(signed.sha256);
    expect(after.originalSha256).toBe(d.sha256);
    expect(after.signatures).toEqual([expect.objectContaining({ kind: 'patient_seal', chainTrust: 'platform', signerName: 'Helena Duarte' })]);
    const verification = await as<{ intact: boolean; signatures: { valid: boolean; coversWholeFile: boolean; signer: string }[] }>(rec, 'documents.verify', { documentId: d.id });
    expect(verification.signatures).toEqual([expect.objectContaining({ valid: true, coversWholeFile: true })]);
    // The sealed file: evidence page appended, signature valid.
    const [row] = (await db((tx) => tx.execute<{ current_object_id: string }>(sql`select current_object_id from documents where id = ${d.id}`))).rows;
    const pdf = await db((tx) => readPdf(tx, h.services, row!.current_object_id, after.sha256));
    expect(verifyPdfSignatures(pdf)[0]!.valid).toBe(true);
    // Evidence: identity shown, contact, times, IP, device, document hash, attempts.
    const ev = await as<{ items: { data: Record<string, unknown> }[] }>(pro, 'documents.evidence', { documentId: d.id });
    expect(ev.items[0]!.data).toMatchObject({
      kind: 'patient_otp',
      documentSha256: d.sha256,
      signer: { name: 'Helena Duarte', document: 'CPF 123.456.789-09' },
      code: { channel: 'email', codesSent: 1, failedAttempts: 1 },
      userAgent: expect.stringContaining('vitest'),
      ip: expect.stringMatching(/^10\.0\./),
      accepted: true,
    });
    // Consents granted by signing point at the document; revoking one keeps the document.
    const consents = await as<{ items: { id: string; purpose: string; method: string; documentId: string | null }[] }>(c.owner, 'consents.list', { patientId });
    const signedConsents = consents.items.filter((x) => x.documentId === d.id);
    expect(signedConsents.map((x) => x.purpose).sort()).toEqual(['data_processing', 'treatment']);
    expect(signedConsents.every((x) => x.method === 'signed')).toBe(true);
    await as(c.owner, 'consents.revoke', { patientId, consentId: signedConsents[0]!.id, reason: 'Paciente pediu a revogação' });
    expect((await as<Doc>(rec, 'documents.get', { documentId: d.id })).status).toBe('signed');
    // The sender is told; everything is audited (as the patient).
    const notes = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications where user_id = ${rec.userId} and category = 'documents.signature'`));
    expect(notes.rows[0]!.n).toBe(1);
    const audit = await db((tx) => tx.execute<{ action: string; actor_type: string }>(sql`select action, actor_type from audit_events where target_id = ${d.id} order by id`));
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['documents.signing.send', 'documents.signing.opened', 'documents.signing.send_code', 'documents.signing.verify_code', 'documents.signing.sign']));
    expect(audit.rows.find((r) => r.action === 'documents.signing.sign')!.actor_type).toBe('patient');
  });

  it('sends links and codes by WhatsApp through the patient messenger', async () => {
    const d = await issue('image_use');
    sent.length = 0;
    const { token } = await sendLink(d.id, 'whatsapp');
    expect(sent[0]).toMatchObject({ purpose: 'document', preferredChannel: 'whatsapp', template: { key: 'document_signature_link' } });
    expect(sent[0]!.text).toContain(`/assinar/${token}`);
    await anon('documents.signing.send_code', { token, channel: 'whatsapp' });
    expect(sent[1]).toMatchObject({ purpose: 'otp', template: { key: 'document_signature_code' }, actorUserId: null });
    const code = /é (\d{6})\./.exec(sent[1]!.text)![1]!;
    await anon<Reading>('documents.signing.verify_code', { token, otp: code });
    // A code that would only reach the portal inbox is refused.
    const d2 = await issue('post_care', patientId, { sessionId });
    const { token: t2 } = await sendLink(d2.id, 'whatsapp');
    registerPatientMessenger({ send: () => Promise.resolve({ channel: 'portal', messageId: 'm', status: 'sent' }) });
    await expectCode(anon('documents.signing.send_code', { token: t2, channel: 'whatsapp' }), 'channel_not_connected');
    registerPatientMessenger({ send: (_ctx, m) => (sent.push(m), Promise.resolve({ channel: 'whatsapp', messageId: 'w', status: 'queued' })) });
    expect((await anon<View>('documents.signing.view', { token: t2 })).code).toBeNull();
  });

  it('expires codes, limits attempts and locks the request', async () => {
    const d = await issue('consent_filler', patientId, { procedureId: filler, professionalId: pro.userId });
    const { token, requestId } = await sendLink(d.id);
    await anon('documents.signing.send_code', { token, channel: 'email' });
    const code = mailedCode();
    await db((tx) => tx.execute(sql`update document_signing_requests set code_expires_at = now() - interval '1 second' where id = ${requestId}`));
    expect((await expectCode(anon('documents.signing.verify_code', { token, otp: code }), 'otp_invalid')).details).toMatchObject({ reason: 'code_expired' });
    let failures = 0;
    for (let round = 0; failures < LIMITS.failedAttemptsToLock; round++) {
      h.advance(LIMITS.resendSeconds * 1000 + 1000);
      await anon('documents.signing.send_code', { token, channel: 'email' });
      const good = mailedCode();
      const bad = good === '111111' ? '222222' : '111111';
      for (let i = 0; i < LIMITS.attemptsPerCode && failures < LIMITS.failedAttemptsToLock; i++) {
        failures++;
        await expectCode(anon('documents.signing.verify_code', { token, otp: bad }), failures === LIMITS.failedAttemptsToLock ? 'link_revoked' : 'otp_invalid');
      }
      // After five wrong attempts the code is gone, even the right one.
      if (failures < LIMITS.failedAttemptsToLock) expect((await expectCode(anon('documents.signing.verify_code', { token, otp: good }), 'otp_invalid')).details).toMatchObject({ reason: 'no_code' });
    }
    expect((await anon<View>('documents.signing.view', { token })).status).toBe('locked');
    const detail = await as<Doc>(rec, 'documents.get', { documentId: d.id });
    expect(detail.requests[0]).toMatchObject({ status: 'locked', failedAttempts: LIMITS.failedAttemptsToLock });
    const notes = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications where source_type = 'document_signing_locked' and source_id = ${requestId}`));
    expect(notes.rows[0]!.n).toBe(1);
    // A new link can be sent after a lock.
    await sendLink(d.id);
  });

  it('limits the number of codes per link', async () => {
    const d = await issue('consent_biostimulator', patientId, { professionalId: pro.userId, procedureId: toxin });
    const { token } = await sendLink(d.id);
    for (let i = 0; i < LIMITS.codesPerRequest; i++) {
      h.advance(LIMITS.resendSeconds * 1000 + 1000);
      await anon('documents.signing.send_code', { token, channel: 'email' });
    }
    h.advance(LIMITS.resendSeconds * 1000 + 1000);
    expect((await expectCode(anon('documents.signing.send_code', { token, channel: 'email' }), 'rate_limited')).details).toMatchObject({ reason: 'too_many_codes' });
  });

  it('expires links, lets the clinic cancel and replace them, and refuses a missing seal at signing', async () => {
    const d = await issue('image_use', otherPatientId);
    await expectCode(sendLink(d.id, 'whatsapp', c.owner), 'validation_failed');
    const first = await sendLink(d.id, 'email', c.owner);
    // Cancel: the link stops working.
    await as(c.owner, 'documents.signing.cancel', { documentId: d.id, requestId: first.requestId, reason: 'Enviado para o paciente errado' });
    await expectCode(anon('documents.signing.send_code', { token: first.token, channel: 'email' }), 'link_revoked');
    await expectCode(as(c.owner, 'documents.signing.cancel', { documentId: d.id, requestId: first.requestId, reason: 'de novo' }), 'invalid_state');
    // Replace a pending link.
    const second = await sendLink(d.id, 'email', c.owner);
    const third = await as<{ request: { id: string } }>(c.owner, 'documents.signing.send', { documentId: d.id, channel: 'email', replacePending: true, expiresInDays: 1 });
    await expectCode(anon('documents.signing.send_code', { token: second.token, channel: 'email' }), 'link_revoked');
    // Expiry (the job also marks it).
    await db((tx) => tx.execute(sql`update document_signing_requests set expires_at = now() - interval '1 second' where id = ${third.request.id}`));
    const t3 = linkToken();
    expect((await anon<View>('documents.signing.view', { token: t3 })).status).toBe('expired');
    await expectCode(anon('documents.signing.send_code', { token: t3, channel: 'email' }), 'link_expired');
    expect(await expireSigningRequests(h.services)).toBeGreaterThanOrEqual(1);
    expect((await as<Doc>(c.owner, 'documents.get', { documentId: d.id })).requests[0]!.status).toBe('expired');
    // The seal disappears between the link and the signature: refused, nothing changes.
    const fourth = await sendLink(d.id, 'email', c.owner);
    await anon('documents.signing.send_code', { token: fourth.token, channel: 'email' });
    const reading = await anon<Reading>('documents.signing.verify_code', { token: fourth.token, otp: mailedCode() });
    configureDocuments({ seal: null });
    await expectCode(anon('documents.signing.sign', { token: fourth.token, accessKey: reading.accessKey, accepted: true }), 'signature_not_configured');
    configureDocuments({ seal: { p12Base64: SEAL.base64, password: 'selo-teste' } });
    expect((await as<Doc>(c.owner, 'documents.get', { documentId: d.id })).status).toBe('issued');
    // Access to the document expires.
    await db((tx) => tx.execute(sql`update document_signing_requests set access_expires_at = now() - interval '1 second' where id = ${fourth.requestId}`));
    expect((await expectCode(anon('documents.signing.sign', { token: fourth.token, accessKey: reading.accessKey, accepted: true }), 'otp_invalid')).details).toMatchObject({ reason: 'access_expired' });
    await expectCode(anon('documents.signing.view', { token: 'short' }), 'not_found');
    await expectCode(anon('documents.signing.view', { token: 'A'.repeat(43) }), 'not_found');
  });
});
