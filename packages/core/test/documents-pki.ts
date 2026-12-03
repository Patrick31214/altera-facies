import forge from 'node-forge';

/**
 * Test PKI for the documents tests: generates (in the test, never committed) a platform seal
 * PKCS#12 and an ICP-Brasil-shaped chain (root → intermediate → professional's certificate with
 * the CPF in the otherName 2.16.76.1.3.1), signed with node-forge.
 */
const asn1 = forge.asn1;

let serial = 1;
const nextSerial = () => (serial++).toString(16).padStart(2, '0').padStart(4, '1');

export interface TestCert {
  readonly cert: forge.pki.Certificate;
  readonly key: forge.pki.rsa.PrivateKey;
  readonly der: Buffer;
  readonly pem: string;
  readonly keyPem: string;
}

/** Shared key pairs (RSA generation in JS is slow; the tests reuse a few keys). */
const keyCache: forge.pki.rsa.KeyPair[] = [];
function keyPair(i: number): forge.pki.rsa.KeyPair {
  while (keyCache.length <= i) keyCache.push(forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 }));
  return keyCache[i]!;
}

function icpPersonAltName(cpf: string, birth = '15031985'): forge.asn1.Asn1 {
  // otherName { type-id 2.16.76.1.3.1, [0] EXPLICIT OCTET STRING (birth date ddmmaaaa + CPF + NIS + RG + issuer) }
  const value = `${birth}${cpf}${'0'.repeat(11)}${'0'.repeat(15)}SSPSP `;
  const otherName = asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer('2.16.76.1.3.1').getBytes()),
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, value)]),
  ]);
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [otherName]);
}

export function makeCert(opts: {
  readonly subject: forge.pki.CertificateField[];
  readonly issuer?: TestCert;
  readonly ca: boolean;
  readonly keyIndex: number;
  readonly cpf?: string;
  readonly notBefore?: Date;
  readonly notAfter?: Date;
  readonly keyUsage?: 'sign' | 'encipher';
}): TestCert {
  const keys = keyPair(opts.keyIndex);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = nextSerial();
  cert.validity.notBefore = opts.notBefore ?? new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = opts.notAfter ?? new Date(Date.now() + 365 * 86_400_000);
  cert.setSubject(opts.subject);
  cert.setIssuer(opts.issuer ? opts.issuer.cert.subject.attributes : opts.subject);
  const extensions: Record<string, unknown>[] = [{ name: 'basicConstraints', cA: opts.ca, critical: true }];
  if (opts.ca) extensions.push({ name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true });
  else if (opts.keyUsage === 'encipher') extensions.push({ name: 'keyUsage', keyEncipherment: true, critical: true });
  else extensions.push({ name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true });
  if (opts.cpf) extensions.push({ id: '2.5.29.17', value: icpPersonAltName(opts.cpf) });
  cert.setExtensions(extensions);
  cert.sign(opts.issuer ? opts.issuer.key : keys.privateKey, forge.md.sha256.create());
  const der = Buffer.from(asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary');
  return { cert, key: keys.privateKey, der, pem: forge.pki.certificateToPem(cert), keyPem: forge.pki.privateKeyToPem(keys.privateKey) };
}

const dn = (cn: string, extra: forge.pki.CertificateField[] = []): forge.pki.CertificateField[] => [{ name: 'countryName', value: 'BR' }, ...extra, { name: 'commonName', value: cn }];
const icpDn = (cn: string, ou?: string): forge.pki.CertificateField[] => dn(cn, [{ name: 'organizationName', value: 'ICP-Brasil' }, ...(ou ? [{ shortName: 'OU', value: ou }] : [])]);

/** The platform seal: a small CA and the seal certificate, as a base64 PKCS#12. */
export function sealP12(password: string): { base64: string; cert: TestCert } {
  const ca = makeCert({ subject: dn('Test Seal CA'), ca: true, keyIndex: 0 });
  const seal = makeCert({ subject: dn('Plataforma de Teste — Selo de Documentos', [{ name: 'organizationName', value: 'Teste' }]), issuer: ca, ca: false, keyIndex: 1 });
  const p12 = forge.pkcs12.toPkcs12Asn1(seal.key, [seal.cert, ca.cert], password, { algorithm: '3des' });
  return { base64: forge.util.encode64(asn1.toDer(p12).getBytes()), cert: seal };
}

/** An ICP-Brasil-shaped chain for a professional (root → AC → holder with CPF). */
export function icpChain(cpf: string, opts: { notAfter?: Date; keyUsage?: 'sign' | 'encipher'; foreignRoot?: boolean } = {}) {
  const root = makeCert({ subject: icpDn('Autoridade Certificadora Raiz Brasileira de Teste'), ca: true, keyIndex: 2 });
  const ac = makeCert({ subject: icpDn('AC Teste PSC', 'Autoridade Certificadora Raiz Brasileira de Teste'), issuer: root, ca: true, keyIndex: 3 });
  const leaf = makeCert({
    subject: icpDn('DRA MARINA TESTE:12345678909', 'Certificado PF A3'),
    issuer: ac,
    ca: false,
    keyIndex: 4,
    cpf,
    notAfter: opts.notAfter,
    keyUsage: opts.keyUsage,
  });
  return { root, ac, leaf };
}
