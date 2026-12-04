import { createHash, createSign } from 'node:crypto';
import forge from 'node-forge';
import { type PDFArray, PDFDict, PDFDocument, PDFName, type PDFRawStream, PDFRef, type PDFStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildSignedData, CertificateError, inspectCertificate, parseSignedData, signedAttributes, validateIcpChain, verifySignedData } from '../src/domain/documents/cms';
import { certificatesFromText, configureDocuments, documentsConfigFromEnv, sealCredentials, sealUnavailableReason } from '../src/domain/documents/config';
import { DerError, oid, oidText, readTlv } from '../src/domain/documents/der';
import { srgbIccProfile } from '../src/domain/documents/icc';
import { addSignaturePlaceholder, findSignatures, signPdf, verifyPdfSignatures } from '../src/domain/documents/pades';
import { appendEvidencePage, renderDocumentPdf, wrap, xmpPacket, type DocumentModel } from '../src/domain/documents/pdfa';
import { ecdsaToDer } from '../src/domain/documents/psc';
import { loadSealP12, SealConfigError, sealProducer } from '../src/domain/documents/seal';
import { DOCUMENT_TEMPLATES, fill, fillBlocks, renderDocumentTemplate, unknownVariables, variablesIn } from '../src/domain/documents/templates';
import { icpChain, makeCert, sealP12 } from './documents-pki';

const meta = { title: 'Termo de consentimento — Toxina', author: 'Clínica Teste', subject: 'consent', documentId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', createdAt: new Date('2026-12-01T12:00:00Z'), language: 'pt-BR' };
const model = (blocks = 6): DocumentModel => ({
  meta,
  header: { name: 'Clínica Teste — Unidade Centro', lines: ['Rua Augusta, 100 · São Paulo · SP', 'CNPJ 11.222.333/0001-81'] },
  title: 'Termo de consentimento livre e esclarecido — Toxina botulínica',
  facts: [
    { label: 'Paciente', value: 'Helena Duarte Ñoño Đặng Ωμέγα Жанна' },
    { label: 'Documento do paciente', value: 'CPF 123.456.789-09' },
  ],
  blocks: Array.from({ length: blocks }, (_, i) => [
    { kind: 'heading' as const, text: `${i + 1}. Seção` },
    { kind: 'paragraph' as const, text: 'Declaro que fui informada de forma clara sobre o procedimento, seus benefícios, riscos, alternativas e cuidados. '.repeat(4) },
    { kind: 'bullets' as const, items: ['Dor ou ardência no local', 'Hematomas', 'Assimetria temporária'] },
  ]).flat(),
  closing: 'Declaro que li este documento.',
  signersTitle: 'Assinaturas',
  signers: [
    { role: 'Paciente', name: 'Helena Duarte', method: 'assinatura eletrônica avançada' },
    { role: 'Profissional', name: 'Dra. Marina', method: 'assinatura digital ICP-Brasil' },
  ],
  footer: 'Termo · página {page} de {pages}',
});

/** The objects of a PDF (pdf-lib), resolved. */
async function inspect(pdf: Buffer) {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const ctx = doc.context;
  const lookup = <T>(v: unknown): T => (v instanceof PDFRef ? (ctx.lookup(v) as T) : (v as T));
  const fonts: PDFDict[] = [];
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of('Type'))?.toString() === '/Font') fonts.push(obj);
  }
  return { doc, ctx, lookup, fonts };
}

/** CMS SignedData verified independently with node-forge (not the module's own DER code). */
function forgeVerify(cms: Buffer, content: Buffer): { subject: string; ok: boolean } {
  const asn1 = forge.asn1;
  const ci = asn1.fromDer(forge.util.createBuffer(cms.toString('binary')));
  const signedData = ((ci.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!;
  const parts = signedData.value as forge.asn1.Asn1[];
  const certsNode = parts.find((p) => p.tagClass === asn1.Class.CONTEXT_SPECIFIC && (p.type as number) === 0)!;
  const certs = (certsNode.value as forge.asn1.Asn1[]).map((c) => forge.pki.certificateFromAsn1(c));
  const signerInfo = ((parts[parts.length - 1]!.value as forge.asn1.Asn1[])[0]!.value as forge.asn1.Asn1[]);
  const attrsNode = signerInfo.find((p) => p.tagClass === asn1.Class.CONTEXT_SPECIFIC && (p.type as number) === 0)!;
  const signature = signerInfo[signerInfo.length - 1]!.value as string;
  // The signature covers the attributes encoded as a SET (tag 0x31), not as [0].
  const set = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SET, true, attrsNode.value);
  const md = forge.md.sha256.create();
  md.update(asn1.toDer(set).getBytes());
  let digestOk = false;
  for (const attr of attrsNode.value as forge.asn1.Asn1[]) {
    const [type, values] = attr.value as forge.asn1.Asn1[];
    if (asn1.derToOid(type!.value as string) === forge.pki.oids.messageDigest!) {
      const v = (values!.value as forge.asn1.Asn1[])[0]!.value as string;
      digestOk = Buffer.from(v, 'binary').equals(createHash('sha256').update(content).digest());
    }
  }
  const leaf = certs.find((c) => {
    try {
      return (c.publicKey as forge.pki.rsa.PublicKey).verify(md.digest().bytes(), signature);
    } catch {
      return false;
    }
  });
  return { subject: leaf?.subject.getField('CN')?.value as string, ok: !!leaf && digestOk };
}

describe('PDF/A-2b rendering', () => {
  it('renders a multi-page PDF/A-2b with embedded fonts, XMP, sRGB output intent and a file identifier', async () => {
    const pdf = await renderDocumentPdf(model(12));
    expect(pdf.subarray(0, 8).toString('latin1')).toMatch(/^%PDF-1\.\d/);
    // A binary comment on the second line (PDF/A: four bytes ≥ 128).
    const second = pdf.subarray(pdf.indexOf(0x0a) + 1, pdf.indexOf(0x0a) + 6);
    expect(second[0]).toBe(0x25);
    expect([...second.subarray(1)].every((b) => b >= 128)).toBe(true);
    const { doc, lookup, fonts } = await inspect(pdf);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(doc.getTitle()).toBe(meta.title);
    expect(doc.getAuthor()).toBe(meta.author);
    // XMP metadata: uncompressed, PDF/A-2b identification, the same title as the Info dictionary.
    const metadata = lookup<PDFRawStream>(doc.catalog.get(PDFName.of('Metadata')));
    expect(metadata.dict.get(PDFName.of('Filter'))).toBeUndefined();
    const xmp = Buffer.from(metadata.getContents()).toString('utf8');
    expect(xmp).toContain('<pdfaid:part>2</pdfaid:part>');
    expect(xmp).toContain('<pdfaid:conformance>B</pdfaid:conformance>');
    expect(xmp).toContain(`<rdf:li xml:lang="x-default">${meta.title}</rdf:li>`);
    // sRGB output intent with an ICC profile of three components.
    const intents = lookup<PDFArray>(doc.catalog.get(PDFName.of('OutputIntents')));
    const intent = lookup<PDFDict>(intents.get(0));
    expect(intent.get(PDFName.of('S'))?.toString()).toBe('/GTS_PDFA1');
    const icc = lookup<PDFStream>(intent.get(PDFName.of('DestOutputProfile')));
    expect(icc.dict.get(PDFName.of('N'))?.toString()).toBe('3');
    expect(doc.catalog.get(PDFName.of('Lang'))).toBeDefined();
    // Every font is embedded (no standard-14 font is referenced).
    expect(fonts.length).toBeGreaterThan(0);
    for (const f of fonts) {
      const descendants = f.get(PDFName.of('DescendantFonts'));
      const target = descendants ? lookup<PDFDict>(lookup<PDFArray>(descendants).get(0)) : f;
      const fd = lookup<PDFDict>(target.get(PDFName.of('FontDescriptor')));
      expect(fd.get(PDFName.of('FontFile2')) ?? fd.get(PDFName.of('FontFile3'))).toBeDefined();
    }
    // A file identifier in the trailer; no encryption, no JavaScript.
    expect(pdf.toString('latin1')).toMatch(/\/ID \[ <[0-9A-F]{32}> <[0-9A-F]{32}> \]/i);
    expect(pdf.toString('latin1')).not.toMatch(/\/Encrypt|\/JavaScript|\/JS /);
  });

  it('appends the evidence page keeping the file identifier and PDF/A metadata', async () => {
    const pdf = await renderDocumentPdf(model(2));
    const before = await PDFDocument.load(pdf, { updateMetadata: false });
    const withEvidence = await appendEvidencePage(pdf, { meta, modifiedAt: new Date('2026-12-02T10:00:00Z'), title: 'Evidências', intro: 'Assinado com código de uso único.', rows: [{ label: 'IP', value: '10.0.0.1' }], note: 'Selado.', footer: 'Evidências · {page}/{pages}' });
    const { doc, lookup } = await inspect(withEvidence);
    expect(doc.getPageCount()).toBe(before.getPageCount() + 1);
    const firstId = (s: Buffer) => /\/ID \[ <([0-9A-F]+)>/i.exec(s.toString('latin1'))![1];
    expect(firstId(withEvidence)).toBe(firstId(pdf));
    const xmp = Buffer.from(lookup<PDFRawStream>(doc.catalog.get(PDFName.of('Metadata'))).getContents()).toString('utf8');
    expect(xmp).toContain('<xmp:ModifyDate>2026-12-02T10:00:00Z</xmp:ModifyDate>');
    expect(lookup<PDFArray>(doc.catalog.get(PDFName.of('OutputIntents'))).size()).toBe(1);
  });

  it('wraps long words and escapes XMP text', () => {
    const fonts = { width: (t: string) => t.length * 5 };
    expect(wrap(fonts, 'a '.repeat(30).trim(), 'regular', 10, 50).length).toBeGreaterThan(1);
    expect(wrap(fonts, 'x'.repeat(40), 'regular', 10, 50).every((l) => l.length <= 10)).toBe(true);
    expect(xmpPacket({ ...meta, title: 'A & <B>' }, new Date())).toContain('A &amp; &lt;B&gt;');
    const icc = srgbIccProfile();
    expect(icc.subarray(36, 40).toString('latin1')).toBe('acsp');
    expect(icc.readUInt32BE(0)).toBe(icc.length);
  });
});

describe('PAdES signatures', () => {
  it('seals with the platform P12 and the signature verifies with node-forge', async () => {
    const { base64 } = sealP12('segredo');
    const creds = loadSealP12(base64, 'segredo');
    expect(creds.cert.subject).toContain('Selo de Documentos');
    expect(creds.chain).toHaveLength(1);
    const pdf = await renderDocumentPdf(model(1));
    const sealed = await signPdf(pdf, { name: 'Selo', reason: 'Assinatura do paciente', location: 'São Paulo', contactInfo: 'Clínica', signingTime: new Date() }, sealProducer(creds));
    expect(sealed.subarray(0, pdf.length).equals(pdf.subarray(0, pdf.length - 1)) || sealed.subarray(0, pdf.length).equals(pdf)).toBe(true);
    const [v] = verifyPdfSignatures(sealed);
    expect(v).toMatchObject({ valid: true, reason: null, coversWholeFile: true });
    const [found] = findSignatures(sealed);
    const [a, b, c, d] = found!.byteRange;
    const content = Buffer.concat([sealed.subarray(a, a + b), sealed.subarray(c, c + d)]);
    const forged = forgeVerify(found!.cms, content);
    expect(forged.ok).toBe(true);
    expect(forged.subject).toContain('Selo de Documentos');
    const parsed = parseSignedData(found!.cms);
    expect(parsed.hasSigningCertificateV2).toBe(true);
    expect(sealed.toString('latin1')).toContain('/SubFilter /ETSI.CAdES.detached');
    // The signed file is still a valid PDF with the same pages and an AcroForm.
    const doc = await PDFDocument.load(sealed, { updateMetadata: false });
    expect(doc.catalog.get(PDFName.of('AcroForm'))).toBeDefined();
  });

  it('detects tampering, and a second signature keeps the first valid for its revision', async () => {
    const creds = loadSealP12(sealP12('x').base64, 'x');
    const sealed = await signPdf(await renderDocumentPdf(model(1)), { name: 'Selo', reason: 'r', location: 'l', contactInfo: 'c', signingTime: new Date() }, sealProducer(creds));
    const tampered = Buffer.from(sealed);
    const at = tampered.indexOf('Helena');
    if (at > 0) tampered[at] = 0x4a;
    else tampered[200] = tampered[200]! ^ 1;
    expect(verifyPdfSignatures(tampered)[0]!.valid).toBe(false);
    const chain = icpChain('12345678909');
    const leaf = inspectCertificate(chain.leaf.der);
    const twice = await signPdf(sealed, { name: 'Dra', reason: 'Profissional', location: 'l', contactInfo: 'c', signingTime: new Date() }, (content) => {
      const attrs = signedAttributes(createHash('sha256').update(content).digest(), leaf);
      return Promise.resolve(buildSignedData({ signedAttrs: attrs, signature: createSign('sha256').update(attrs).sign(chain.leaf.keyPem), signer: leaf, chain: [inspectCertificate(chain.ac.der)] }));
    });
    const checks = verifyPdfSignatures(twice);
    expect(checks.map((c) => [c.valid, c.coversWholeFile])).toEqual([
      [true, false],
      [true, true],
    ]);
    // A CMS over other content does not verify.
    expect(verifySignedData(findSignatures(twice)[1]!.cms, Buffer.from('other'))).toEqual({ ok: false, reason: 'digest_mismatch' });
    expect(verifySignedData(Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01]), Buffer.alloc(0)).ok).toBe(false);
  });

  it('refuses unusable seal files', () => {
    expect(() => loadSealP12('bm90IGEgcDEy', 'x')).toThrow(SealConfigError);
    expect(() => loadSealP12(sealP12('right').base64, 'wrong')).toThrow(SealConfigError);
  });

  it('adds a placeholder in an incremental update without touching the original bytes', async () => {
    const pdf = await renderDocumentPdf(model(1));
    const out = await addSignaturePlaceholder(pdf, { name: 'n', reason: 'r', location: 'l', contactInfo: 'c', signingTime: new Date() });
    const base = pdf[pdf.length - 1] === 0x0a ? pdf : Buffer.concat([pdf, Buffer.from('\n')]);
    expect(out.subarray(0, base.length).equals(base)).toBe(true);
    expect(out.toString('latin1')).toContain('/ByteRange [0 /********** /********** /**********]');
    expect(out.toString('latin1').trimEnd().endsWith('%%EOF')).toBe(true);
  });
});

describe('ICP-Brasil chains', () => {
  const at = new Date();
  it('accepts a well-formed chain and reads the holder’s CPF', () => {
    const c = icpChain('12345678909');
    const r = validateIcpChain(c.leaf.der, [c.ac.der, c.root.der], at, []);
    expect(r.trust).toBe('shape');
    expect(r.signer.icpPerson?.cpf).toBe('12345678909');
    expect(validateIcpChain(c.leaf.der, [c.ac.der, c.root.der], at, [c.root.der]).trust).toBe('anchor');
    expect(validateIcpChain(c.leaf.der, [c.ac.der], at, [c.root.der]).trust).toBe('anchor');
  });

  const reason = (fn: () => unknown) => {
    try {
      fn();
      return null;
    } catch (error) {
      return error instanceof CertificateError ? error.reason : String(error);
    }
  };

  it('refuses certificates and chains that are not ICP-Brasil signing certificates', () => {
    const c = icpChain('12345678909');
    // A CA certificate cannot sign documents (keyUsage keyCertSign only).
    expect(reason(() => validateIcpChain(c.ac.der, [c.root.der], at, []))).toBe('certificate_cannot_sign');
    const enc = icpChain('12345678909', { keyUsage: 'encipher' });
    expect(reason(() => validateIcpChain(enc.leaf.der, [enc.ac.der], at, []))).toBe('certificate_cannot_sign');
    const old = icpChain('12345678909', { notAfter: new Date(Date.now() - 3_600_000) });
    expect(reason(() => validateIcpChain(old.leaf.der, [old.ac.der], at, []))).toBe('certificate_expired');
    const badCpf = icpChain('12345678900');
    expect(reason(() => validateIcpChain(badCpf.leaf.der, [badCpf.ac.der], at, []))).toBe('certificate_not_icp_person');
    // Not issued by ICP-Brasil.
    const foreignCa = makeCert({ subject: [{ name: 'countryName', value: 'BR' }, { name: 'organizationName', value: 'Outra' }, { name: 'commonName', value: 'Outra AC' }], ca: true, keyIndex: 5 });
    const foreignLeaf = makeCert({ subject: [{ name: 'countryName', value: 'BR' }, { name: 'commonName', value: 'FULANO:12345678909' }], issuer: foreignCa, ca: false, keyIndex: 4, cpf: '12345678909' });
    expect(reason(() => validateIcpChain(foreignLeaf.der, [foreignCa.der], at, []))).toBe('certificate_not_icp_brasil');
    // Broken chain: the root does not issue the leaf directly.
    expect(reason(() => validateIcpChain(c.leaf.der, [c.root.der], at, []))).toBe('chain_broken');
    // Anchors configured, but the chain ends elsewhere.
    expect(reason(() => validateIcpChain(c.leaf.der, [c.ac.der, c.root.der], at, [foreignCa.der]))).toBe('chain_untrusted');
  });
});

describe('configuration', () => {
  it('reads PSCs, the CA bundle and the seal from the environment', () => {
    const c = icpChain('12345678909');
    const cfg = documentsConfigFromEnv({
      DOCUMENT_ICP_PSCS: 'vidaas, birdid',
      DOCUMENT_ICP_VIDAAS_NAME: 'VIDaaS',
      DOCUMENT_ICP_VIDAAS_BASE_URL: 'https://psc.example/',
      DOCUMENT_ICP_VIDAAS_CLIENT_ID: 'id',
      DOCUMENT_ICP_VIDAAS_CLIENT_SECRET: 'secret',
      DOCUMENT_ICP_BIRDID_BASE_URL: 'https://bird.example',
      DOCUMENT_ICP_BIRDID_CLIENT_ID: 'b',
      DOCUMENT_ICP_BIRDID_CLIENT_SECRET: 's',
      DOCUMENT_ICP_BIRDID_SIGNATURE_PATH: '/v0/oauth/signature',
      DOCUMENT_ICP_CA_BUNDLE_BASE64: Buffer.from(c.root.pem + c.ac.pem).toString('base64'),
      DOCUMENT_SIGNING_LINK_DAYS: '3',
      APP_URL: 'https://app.example',
    });
    expect(cfg.pscs).toHaveLength(2);
    expect(cfg.pscs![0]).toMatchObject({ id: 'vidaas', name: 'VIDaaS', baseUrl: 'https://psc.example', scope: 'single_signature' });
    expect(cfg.pscs![1]!.paths.signature).toBe('/v0/oauth/signature');
    expect(cfg.icpCertificates).toHaveLength(2);
    expect(cfg.icpRedirectUri).toBe('https://app.example/v1/documents/icp/callback');
    expect(cfg.requestTtlDays).toBe(3);
    expect(cfg.seal).toBeNull();
    expect(documentsConfigFromEnv({ DOCUMENT_SIGNING_LINK_DAYS: '90' }).requestTtlDays).toBe(7);
    expect(() => documentsConfigFromEnv({ DOCUMENT_ICP_PSCS: 'x' })).toThrow(/required/);
    expect(() => documentsConfigFromEnv({ DOCUMENT_ICP_PSCS: '9x' })).toThrow(/invalid id/);
    expect(() => documentsConfigFromEnv({ DOCUMENT_ICP_PSCS: 'p', DOCUMENT_ICP_P_BASE_URL: 'http://p', DOCUMENT_ICP_P_CLIENT_ID: 'a', DOCUMENT_ICP_P_CLIENT_SECRET: 'b', NODE_ENV: 'production' })).toThrow(/https/);
    expect(certificatesFromText(c.root.der.toString('base64'))).toHaveLength(1);
  });

  it('refuses to seal without a configured, readable seal', () => {
    configureDocuments({ seal: null });
    expect(sealUnavailableReason()).toBe('seal_not_configured');
    expect(() => sealCredentials()).toThrow(expect.objectContaining({ code: 'signature_not_configured' }));
    configureDocuments({ seal: { p12Base64: 'bm9wZQ==', password: '' } });
    expect(sealUnavailableReason()).toBe('seal_invalid');
    const { base64 } = sealP12('pw');
    configureDocuments({ seal: { p12Base64: base64, password: 'pw' } });
    expect(sealUnavailableReason()).toBeNull();
    expect(sealCredentials()).toBe(sealCredentials());
    configureDocuments({ seal: null });
  });
});

describe('templates and DER helpers', () => {
  it('fills variables and reports unknown ones', () => {
    const blocks = [{ kind: 'paragraph' as const, text: 'Eu, {{ patient.name }}, autorizo {{clinic.name}}.' }, { kind: 'bullets' as const, items: ['{{procedure.name}}', '{{foo.bar}}'] }];
    expect(variablesIn('{{date}}', blocks).sort()).toEqual(['clinic.name', 'date', 'foo.bar', 'patient.name', 'procedure.name']);
    expect(unknownVariables('t', blocks)).toEqual(['foo.bar']);
    expect(fill('Olá {{patient.name}} {{date}}', { 'patient.name': 'Ana' })).toBe('Olá Ana ');
    expect(fillBlocks(blocks, { 'patient.name': 'Ana', 'clinic.name': 'X', 'procedure.name': 'Toxina' })[1]!.items).toEqual(['Toxina', '']);
    for (const def of DOCUMENT_TEMPLATES) {
      for (const locale of ['pt-BR', 'en', 'es'] as const) {
        const r = renderDocumentTemplate(def, locale);
        expect(unknownVariables(r.title, r.blocks)).toEqual([]);
        expect(r.blocks.length).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('encodes and decodes DER', () => {
    const o = oid('2.16.76.1.3.1');
    expect(oidText(o, readTlv(o))).toBe('2.16.76.1.3.1');
    expect(() => readTlv(Buffer.from([0x30, 0x05, 0x01]))).toThrow(DerError);
    expect(ecdsaToDer(Buffer.concat([Buffer.alloc(32, 0x80), Buffer.alloc(32, 1)]))[0]).toBe(0x30);
    const derSig = Buffer.from([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]);
    expect(ecdsaToDer(derSig)).toBe(derSig);
  });
});
