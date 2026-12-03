import { createHash, constants, privateEncrypt, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { registerPatientMessenger } from '../src/index';
import { configureDocuments, type PscConfig } from '../src/domain/documents/config';
import { readPdf } from '../src/domain/documents/files';
import { expireIcpSessions } from '../src/domain/documents/icp';
import { verifyPdfSignatures } from '../src/domain/documents/pades';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, stepUp, type Harness, type Session } from './harness';
import { icpChain, makeCert, sealP12, type TestCert } from './documents-pki';

/**
 * Professionals' ICP-Brasil signatures against a fake PSC speaking the ITI cloud-signature API
 * (OAuth 2 authorization code + PKCE, certificate discovery, signature of a hash).
 */
let h: Harness;
let c: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let patientId: string;
let toxin: string;
let server: Server;
let baseUrl: string;
const SEAL = sealP12('selo');
const CPF = '12345678909';
const chain = icpChain(CPF);
const REDIRECT = 'https://app.test/v1/documents/icp/callback';

// ── The fake PSC ─────────────────────────────────────────────────────────────────────
type Mode = 'ok' | 'bad_signature' | 'foreign_certificate' | 'no_certificate' | 'p1363';
let mode: Mode = 'ok';
const codes = new Map<string, { challenge: string; redirectUri: string }>();
const tokens = new Set<string>();
const seen: { path: string; body: string; auth: string | null }[] = [];
const foreignCa = makeCert({ subject: [{ name: 'countryName', value: 'BR' }, { name: 'organizationName', value: 'Outra' }, { name: 'commonName', value: 'Outra AC' }], ca: true, keyIndex: 5 });
const foreignLeaf = makeCert({ subject: [{ name: 'countryName', value: 'BR' }, { name: 'commonName', value: 'FULANO:12345678909' }], issuer: foreignCa, ca: false, keyIndex: 4, cpf: CPF });
const DIGEST_INFO_SHA256 = Buffer.from('3031300d060960864801650304020105000420', 'hex');

const readBody = (req: IncomingMessage) => new Promise<string>((resolve) => {
  let b = '';
  req.on('data', (d: Buffer) => (b += d.toString()));
  req.on('end', () => resolve(b));
});

function psc(): PscConfig {
  return { id: 'fakepsc', name: 'PSC de Teste', baseUrl, clientId: 'client-1', clientSecret: 'secret-1', scope: 'single_signature', paths: { authorize: '/oauth/authorize', token: '/oauth/token', certificate: '/oauth/certificate-discovery', signature: '/oauth/signature' } };
}

/** What the professional's browser does at the PSC: authenticates and comes back with a code. */
function authorize(url: string): { state: string; code: string } {
  const u = new URL(url);
  expect(u.origin + u.pathname).toBe(`${baseUrl}/oauth/authorize`);
  expect(u.searchParams.get('response_type')).toBe('code');
  expect(u.searchParams.get('client_id')).toBe('client-1');
  expect(u.searchParams.get('redirect_uri')).toBe(REDIRECT);
  expect(u.searchParams.get('code_challenge_method')).toBe('S256');
  expect(u.searchParams.get('scope')).toBe('single_signature');
  const code = randomBytes(12).toString('hex');
  codes.set(code, { challenge: u.searchParams.get('code_challenge')!, redirectUri: u.searchParams.get('redirect_uri')! });
  return { state: u.searchParams.get('state')!, code };
}

function leafFor(): TestCert[] {
  if (mode === 'foreign_certificate') return [foreignLeaf, foreignCa];
  return [chain.leaf, chain.ac];
}

beforeAll(async () => {
  server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      const path = new URL(req.url!, 'http://x').pathname;
      const auth = req.headers.authorization ?? null;
      seen.push({ path, body, auth });
      const json = (status: number, v: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(v));
      };
      if (path === '/oauth/token' && req.method === 'POST') {
        const f = new URLSearchParams(body);
        const entry = codes.get(f.get('code') ?? '');
        const verifierOk = entry && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === entry.challenge;
        if (!entry || !verifierOk || f.get('client_secret') !== 'secret-1' || f.get('grant_type') !== 'authorization_code' || f.get('redirect_uri') !== entry.redirectUri) return json(400, { error: 'invalid_grant' });
        codes.delete(f.get('code')!);
        const token = randomBytes(16).toString('hex');
        tokens.add(token);
        return json(200, { access_token: token, token_type: 'Bearer', expires_in: 600 });
      }
      const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!tokens.has(bearer)) return json(401, { error: 'invalid_token' });
      if (path === '/oauth/certificate-discovery' && req.method === 'GET') {
        if (mode === 'no_certificate') return json(200, { certificates: [] });
        const [leaf, ac] = leafFor();
        return json(200, { certificates: [{ alias: 'cert-1', certificate: leaf!.pem, chain: [ac!.der.toString('base64')] }] });
      }
      if (path === '/oauth/signature' && req.method === 'POST') {
        const r = JSON.parse(body) as { certificate_alias: string; hashes: { id: string; hash: string; hash_algorithm: string; signature_format: string }[] };
        const item = r.hashes[0]!;
        expect(r.certificate_alias).toBe('cert-1');
        expect(item.hash_algorithm).toBe('2.16.840.1.101.3.4.2.1');
        expect(item.signature_format).toBe('RAW');
        const key = (mode === 'foreign_certificate' ? foreignLeaf : chain.leaf).keyPem;
        const hash = mode === 'bad_signature' ? createHash('sha256').update('outra coisa').digest() : Buffer.from(item.hash, 'base64');
        const raw = privateEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.concat([DIGEST_INFO_SHA256, hash]));
        return json(200, { signatures: [{ id: item.id, raw_signature: raw.toString('base64') }] });
      }
      return json(404, { error: 'not_found' });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  h = await createHarness('documents_icp');
  c = await clinicFixture(h);
  pro = await c.member('professional', 'pro@icp.test', 'Dra. Marina Teste');
  pro2 = await c.member('professional', 'pro2@icp.test', 'Dr. Outro');
  rec = await c.member('reception', 'rec@icp.test', 'Rita');
  registerPatientMessenger({ send: () => Promise.resolve({ channel: 'whatsapp', messageId: 'w', status: 'queued' }) });
  await call(h, 'org.clinic.update', { clinicId: c.clinicId, address: { line1: 'Rua Augusta, 100', city: 'São Paulo', region: 'SP', postalCode: '01305-000' }, taxId: { type: 'br.cnpj', value: '11.222.333/0001-81' } }, { session: c.owner, tenant: { orgId: c.orgId } });
  toxin = (await call<{ id: string }>(h, 'procedures.create', { name: 'Toxina', category: 'toxin' }, { session: c.owner, tenant: c.tenant })).id;
  patientId = (
    await call<{ id: string }>(
      h,
      'patients.create',
      { fullName: 'Helena Duarte', birthDate: '1985-03-15', responsibleProfessionalId: pro.userId, contacts: [{ kind: 'email', value: 'helena@example.com', isPrimary: true }], documents: [{ country: 'BR', type: 'br.cpf', value: '123.456.789-09' }] },
      { session: c.owner, tenant: c.tenant },
    )
  ).id;
  await call(h, 'documents.templates.install', { templateKey: 'consent_toxin' }, { session: c.owner, tenant: c.tenant });
  configureDocuments({ seal: { p12Base64: SEAL.base64, password: 'selo' }, pscs: [], icpRedirectUri: null, icpCertificates: [], httpTimeoutMs: 5000 });
}, 240_000);

afterAll(async () => {
  configureDocuments({ seal: null, pscs: [], icpRedirectUri: null, icpCertificates: [] });
  await new Promise((r) => server?.close(r));
  await h?.close();
});

const as = <R>(s: Session, id: string, input: unknown) => call<R>(h, id, input, { session: s, tenant: c.tenant });
const complete = (input: { state: string; code?: string; error?: string }) => call<{ status: string; reason: string | null; documentId: string; patientId: string; recordId: string | null }>(h, 'documents.icp.complete', input);
const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
type Doc = { id: string; status: string; signatures: { id: string; kind: string; chainTrust: string; signerName: string; signerCpfHint: string | null; pscId: string | null }[]; capabilities: { professionalBlock: string | null; pscs: { id: string }[]; icpReady: boolean } };

let professionalTemplate: string;
async function professionalOnlyDocument(): Promise<string> {
  if (!professionalTemplate) {
    const t = await as<{ id: string; draft: { contentHash: string } }>(c.owner, 'documents.templates.create', {
      name: 'Atestado',
      kind: 'other',
      requiresPatientSignature: false,
      requiresProfessionalSignature: true,
      title: 'Atestado — {{patient.name}}',
      blocks: [{ kind: 'paragraph', text: 'Atesto que {{patient.name}} esteve em atendimento com {{professional.name}}.' }],
    });
    await as(c.owner, 'documents.templates.publish', { templateId: t.id, contentHash: t.draft.contentHash });
    professionalTemplate = t.id;
  }
  return (await as<{ id: string }>(pro, 'documents.issue', { patientId, templateId: professionalTemplate, professionalId: pro.userId })).id;
}

async function patientSigns(documentId: string) {
  const r = await as<{ signingUrl: string }>(rec, 'documents.signing.send', { documentId, channel: 'email' });
  const token = /assinar\/([\w-]{43})$/.exec(r.signingUrl)![1]!;
  await call(h, 'documents.signing.send_code', { token, channel: 'email' });
  const code = / (\d{6})\. /.exec(h.mailer.sent[h.mailer.sent.length - 1]!.text)![1]!;
  const reading = await call<{ accessKey: string }>(h, 'documents.signing.verify_code', { token, otp: code });
  await call(h, 'documents.signing.sign', { token, accessKey: reading.accessKey, accepted: true });
}

async function start(input: Record<string, unknown>) {
  return as<{ sessionId: string; authorizeUrl: string; documentId: string }>(pro, 'documents.icp.start', { pscId: 'fakepsc', ...input });
}

describe('ICP-Brasil signature through a PSC', () => {
  it('is refused with a clear reason when no PSC is configured', async () => {
    const documentId = await professionalOnlyDocument();
    await stepUp(h, pro);
    expect((await expectCode(start({ documentId }), 'signature_not_configured')).details).toMatchObject({ reason: 'icp_not_configured' });
    expect((await as<{ ready: boolean }>(pro, 'documents.icp.providers', {})).ready).toBe(false);
    configureDocuments({ pscs: [psc()], icpRedirectUri: REDIRECT });
    expect(await as<{ ready: boolean; providers: { id: string }[] }>(pro, 'documents.icp.providers', {})).toEqual(expect.objectContaining({ ready: true, providers: [{ id: 'fakepsc', name: 'PSC de Teste' }] }));
    await expectCode(start({ documentId, pscId: 'other' }), 'not_found');
    await expectCode(as(rec, 'documents.icp.start', { pscId: 'fakepsc', documentId }), 'permission_denied');
  });

  it('signs after the patient, over the sealed file, with a PAdES signature that verifies', async () => {
    const tpl = (await as<{ items: { id: string; templateKey: string | null }[] }>(c.owner, 'documents.templates.list', {})).items.find((t) => t.templateKey === 'consent_toxin')!;
    const d = await as<Doc>(pro, 'documents.issue', { patientId, templateId: tpl.id, procedureId: toxin, professionalId: pro.userId });
    expect(d.capabilities).toMatchObject({ professionalBlock: 'patient_signature_pending', icpReady: true, pscs: [{ id: 'fakepsc' }] });
    await stepUp(h, pro);
    expect((await expectCode(start({ documentId: d.id }), 'invalid_state')).details).toMatchObject({ reason: 'patient_signature_pending' });
    await patientSigns(d.id);
    // Step-up is required (sensitive permission); another professional is not the expected signer.
    await stepUp(h, pro2);
    await expectCode(call(h, 'documents.icp.start', { pscId: 'fakepsc', documentId: d.id }, { session: pro2, tenant: c.tenant }), 'permission_denied');
    const s = await start({ documentId: d.id });
    const { state, code } = authorize(s.authorizeUrl);
    const done = await complete({ state, code });
    expect(done).toMatchObject({ status: 'signed', reason: null, documentId: d.id, patientId });
    // The PSC got the PKCE verifier, the client secret, and a bearer token for the other calls.
    expect(seen.filter((x) => x.path === '/oauth/signature').every((x) => x.auth?.startsWith('Bearer '))).toBe(true);
    const after = await as<Doc>(pro, 'documents.get', { documentId: d.id });
    expect(after.status).toBe('signed');
    expect(after.signatures.map((x) => x.kind)).toEqual(['patient_seal', 'professional_icp']);
    expect(after.signatures[1]).toMatchObject({ chainTrust: 'shape', signerName: 'DRA MARINA TESTE', signerCpfHint: '•••• 8909', pscId: 'fakepsc' });
    const v = await as<{ signatures: { valid: boolean; coversWholeFile: boolean; signer: string | null }[] }>(pro, 'documents.verify', { documentId: d.id });
    expect(v.signatures.map((x) => [x.valid, x.coversWholeFile])).toEqual([
      [true, false],
      [true, true],
    ]);
    expect(v.signatures[1]!.signer).toContain('DRA MARINA TESTE');
    // The state is single use: coming back again changes nothing.
    expect((await complete({ state, code })).status).toBe('signed');
    expect((await as<Doc>(pro, 'documents.get', { documentId: d.id })).signatures).toHaveLength(2);
    expect((await expectCode(start({ documentId: d.id }), 'invalid_state')).details).toMatchObject({ reason: 'already_signed' });
    const [row] = (await db((tx) => tx.execute<{ code_verifier_ciphertext: string | null; status: string }>(sql`select code_verifier_ciphertext, status from document_icp_sessions where id = ${s.sessionId}`))).rows;
    expect(row).toEqual({ code_verifier_ciphertext: null, status: 'completed' });
    expect(await auditCount(h, { action: 'documents.icp.complete', outcome: 'success' })).toBe(1);
  });

  it('anchors the chain in the configured ICP-Brasil roots and refuses foreign ones', async () => {
    configureDocuments({ icpCertificates: [chain.root.der] });
    const s1 = await start({ documentId: await professionalOnlyDocument() });
    expect((await complete(authorize(s1.authorizeUrl))).status).toBe('signed');
    expect((await as<Doc>(pro, 'documents.get', { documentId: s1.documentId })).signatures[0]!.chainTrust).toBe('anchor');
    configureDocuments({ icpCertificates: [foreignCa.der] });
    const s2 = await start({ documentId: await professionalOnlyDocument() });
    expect(await complete(authorize(s2.authorizeUrl))).toMatchObject({ status: 'failed', reason: 'chain_untrusted' });
    configureDocuments({ icpCertificates: [] });
  });

  it('records failures: refusal at the PSC, expiry, foreign certificates, bad signatures, unreachable PSC', async () => {
    const documentId = await professionalOnlyDocument();
    const s1 = await start({ documentId });
    expect(await complete({ state: authorize(s1.authorizeUrl).state, error: 'access_denied' })).toMatchObject({ status: 'failed', reason: 'psc_denied' });
    const s2 = await start({ documentId });
    await db((tx) => tx.execute(sql`update document_icp_sessions set expires_at = ${new Date(h.services.now().getTime() - 1000).toISOString()}::timestamptz where id = ${s2.sessionId}`));
    expect(await complete(authorize(s2.authorizeUrl))).toMatchObject({ status: 'failed', reason: 'expired' });
    for (const [m, reason] of [
      ['foreign_certificate', 'certificate_not_icp_brasil'],
      ['bad_signature', 'psc_signature_invalid'],
      ['no_certificate', 'psc_no_certificate'],
    ] as const) {
      mode = m;
      const s = await start({ documentId });
      expect(await complete(authorize(s.authorizeUrl))).toMatchObject({ status: 'failed', reason });
    }
    mode = 'ok';
    // An unknown code (the PSC refuses the exchange).
    const s3 = await start({ documentId });
    expect(await complete({ state: authorize(s3.authorizeUrl).state, code: 'nope' })).toMatchObject({ status: 'failed', reason: 'psc_error' });
    // The PSC is down.
    configureDocuments({ pscs: [{ ...psc(), baseUrl: 'http://127.0.0.1:9' }] });
    const s4 = await start({ documentId });
    expect(await complete({ state: new URL(s4.authorizeUrl).searchParams.get('state')!, code: 'x' })).toMatchObject({ status: 'failed', reason: 'psc_unreachable' });
    configureDocuments({ pscs: [psc()] });
    // Every failure is audited and the secret is erased; the document is unchanged.
    expect(await auditCount(h, { action: 'documents.icp.complete', outcome: 'failure' })).toBeGreaterThanOrEqual(7);
    const left = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from document_icp_sessions where document_id = ${documentId} and code_verifier_ciphertext is not null`));
    expect(left.rows[0]!.n).toBe(0);
    expect((await as<Doc>(pro, 'documents.get', { documentId })).status).toBe('issued');
    await expectCode(complete({ state: 'A'.repeat(43), code: 'x' }), 'not_found');
    await expectCode(complete({ state: 'bad', code: 'x' }), 'not_found');
    // Abandoned sessions expire (job).
    const s5 = await start({ documentId });
    await db((tx) => tx.execute(sql`update document_icp_sessions set expires_at = ${new Date(h.services.now().getTime() - 1000).toISOString()}::timestamptz where id = ${s5.sessionId}`));
    expect(await expireIcpSessions(h.services)).toBeGreaterThanOrEqual(1);
  });

  it('signs a clinical record; records.sign accepts only that signature of that content', async () => {
    const sessionId = (await as<{ id: string }>(pro, 'sessions.create', { patientId, procedureId: toxin, startsAt: new Date().toISOString(), professionalId: pro.userId })).id;
    await as(pro, 'sessions.status', { sessionId, status: 'in_progress' });
    const newRecord = async (transcript: string) =>
      (await as<{ id: string }>(pro, 'records.create', { sessionId, transcript, applications: [{ id: crypto.randomUUID(), productKind: 'anesthetic', productName: 'Lidocaína tópica', region: { id: 'glabella', side: 'midline' }, quantity: { value: 1, unit: 'ml' } }], intercurrences: [], returnInDays: 15, unparsedFragments: [], warnings: [] })).id;
    const recordId = await newRecord('Toxina 20 U na glabela.');
    const s = await start({ recordId });
    // Starting again for the same content reuses the rendered record.
    expect((await start({ recordId })).documentId).toBe(s.documentId);
    expect((await complete(authorize(s.authorizeUrl))).status).toBe('signed');
    const doc = await as<Doc & { recordId: string; kind: string }>(pro, 'documents.get', { documentId: s.documentId });
    expect(doc).toMatchObject({ kind: 'clinical_record', recordId, status: 'signed' });
    const signatureId = doc.signatures[0]!.id;
    // Another record cannot use this signature; nor can another person.
    const otherRecord = await newRecord('Outro registro.');
    expect((await expectCode(as(pro, 'records.sign', { recordId: otherRecord, signatureId }), 'validation_failed')).details).toMatchObject({ fields: { signatureId: 'not_this_record' } });
    const signed = await as<{ status: string; signatureId?: string }>(pro, 'records.sign', { recordId, signatureId });
    expect(signed.status).toBe('signed');
    const [r] = (await db((tx) => tx.execute<{ signature_id: string }>(sql`select signature_id from clinical_records where id = ${recordId}`))).rows;
    expect(r!.signature_id).toBe(signatureId);
    // A record changed after the PSC flow started is not signed.
    const s2 = await start({ recordId: otherRecord });
    await as(pro, 'records.update', { recordId: otherRecord, notes: 'Acrescentado depois.' });
    expect(await complete(authorize(s2.authorizeUrl))).toMatchObject({ status: 'failed', reason: 'record_changed' });
    // Only the professional who treated signs the record.
    await stepUp(h, pro2);
    await expectCode(call(h, 'documents.icp.start', { pscId: 'fakepsc', recordId: otherRecord }, { session: pro2, tenant: c.tenant }), 'permission_denied');
    // The stored PDF is the record with a valid signature.
    const [row] = (await db((tx) => tx.execute<{ current_object_id: string; current_sha256: string }>(sql`select current_object_id, current_sha256 from documents where id = ${s.documentId}`))).rows;
    const pdf = await db((tx) => readPdf(tx, h.services, row!.current_object_id, row!.current_sha256));
    expect(verifyPdfSignatures(pdf).every((x) => x.valid)).toBe(true);
  });
});
