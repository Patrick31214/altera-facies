import { createHash, createVerify, X509Certificate } from 'node:crypto';
import { isValidCpf } from '../../validators/index';
import { bytesOf, children, contentOf, ctx, DerError, int, nul, octets, OID, oid, oidText, readTlv, seq, setOf, tlv, type Tlv } from './der';

/**
 * CMS (RFC 5652) SignedData for PAdES baseline B-B signatures (ETSI EN 319 142-1): detached,
 * SHA-256, with the signed attributes content-type, message-digest and ESS signing-certificate-v2
 * (and no signing-time: PAdES carries the time in the signature dictionary). The signature value
 * over the signed attributes is produced elsewhere — by the platform seal's key or by the
 * professional's ICP-Brasil certificate at the PSC — so building and signing are separate steps.
 */
export interface CertInfo {
  readonly der: Buffer;
  readonly x509: X509Certificate;
  /** The issuer Name exactly as encoded in the certificate. */
  readonly issuerDer: Buffer;
  /** The serial number INTEGER exactly as encoded in the certificate. */
  readonly serialDer: Buffer;
  readonly subject: string;
  readonly issuer: string;
  readonly serialHex: string;
  readonly notBefore: Date;
  readonly notAfter: Date;
  readonly sha256: string;
  readonly keyType: 'rsa' | 'ec';
  readonly isCa: boolean;
  /** keyUsage allows digitalSignature or nonRepudiation (true when the extension is absent). */
  readonly canSign: boolean;
  /** ICP-Brasil person data from the subjectAltName otherName 2.16.76.1.3.1, when present. */
  readonly icpPerson: { readonly cpf: string; readonly birthDate: string | null } | null;
}

export class CertificateError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export function inspectCertificate(input: Buffer): CertInfo {
  let x509: X509Certificate;
  try {
    x509 = new X509Certificate(input);
  } catch {
    throw new CertificateError('certificate_unreadable');
  }
  const der = Buffer.from(x509.raw);
  try {
    const cert = readTlv(der);
    const [tbs] = children(der, cert);
    const parts = children(der, tbs!);
    let i = parts[0]!.tag === 0xa0 ? 1 : 0;
    const serial = parts[i++]!;
    i++; // signature algorithm
    const issuer = parts[i++]!;
    const extensions = parts.find((p) => p.tag === 0xa3);
    const ext = extensions ? extensionMap(der, extensions) : new Map<string, Buffer>();
    const keyType = x509.publicKey.asymmetricKeyType === 'ec' ? 'ec' : x509.publicKey.asymmetricKeyType === 'rsa' ? 'rsa' : null;
    if (!keyType) throw new CertificateError('unsupported_key');
    return {
      der,
      x509,
      issuerDer: bytesOf(der, issuer),
      serialDer: bytesOf(der, serial),
      subject: x509.subject.replace(/\n/g, ', '),
      issuer: x509.issuer.replace(/\n/g, ', '),
      serialHex: x509.serialNumber.toLowerCase(),
      notBefore: new Date(x509.validFrom),
      notAfter: new Date(x509.validTo),
      sha256: createHash('sha256').update(der).digest('hex'),
      keyType,
      isCa: ext.has(OID.basicConstraints) ? basicConstraintsCa(ext.get(OID.basicConstraints)!) : false,
      canSign: ext.has(OID.keyUsage) ? keyUsageSigns(ext.get(OID.keyUsage)!) : true,
      icpPerson: ext.has(OID.subjectAltName) ? icpPersonOf(ext.get(OID.subjectAltName)!) : null,
    };
  } catch (error) {
    if (error instanceof CertificateError) throw error;
    if (error instanceof DerError) throw new CertificateError('certificate_malformed');
    throw error;
  }
}

/** extnID → extnValue (the OCTET STRING's content). */
function extensionMap(der: Buffer, wrapper: Tlv): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const [list] = children(der, wrapper);
  for (const e of children(der, list!)) {
    const fields = children(der, e);
    const value = fields[fields.length - 1]!;
    out.set(oidText(der, fields[0]!), contentOf(der, value));
  }
  return out;
}

function basicConstraintsCa(value: Buffer): boolean {
  const s = readTlv(value);
  const fields = children(value, s);
  return fields[0]?.tag === 0x01 && value[fields[0].contentStart] !== 0;
}

function keyUsageSigns(value: Buffer): boolean {
  const bits = readTlv(value);
  const firstByte = bits.length > 1 ? value[bits.contentStart + 1]! : 0;
  // digitalSignature (bit 0) or nonRepudiation / contentCommitment (bit 1)
  return (firstByte & 0x80) !== 0 || (firstByte & 0x40) !== 0;
}

function icpPersonOf(value: Buffer): CertInfo['icpPerson'] {
  const names = readTlv(value);
  for (const gn of children(value, names)) {
    if (gn.tag !== 0xa0) continue; // otherName
    const [typeId, explicit] = children(value, gn);
    if (!typeId || !explicit || oidText(value, typeId) !== OID.icpBrasilPessoaFisica) continue;
    const [inner] = children(value, explicit);
    const text = contentOf(value, inner!).toString('latin1');
    const cpf = text.slice(8, 19);
    const birth = text.slice(0, 8);
    if (!/^\d{11}$/.test(cpf)) return null;
    return { cpf, birthDate: /^\d{8}$/.test(birth) && birth !== '00000000' ? `${birth.slice(4, 8)}-${birth.slice(2, 4)}-${birth.slice(0, 2)}` : null };
  }
  return null;
}

const algorithm = (o: string, withNull: boolean) => (withNull ? seq(oid(o), nul()) : seq(oid(o)));

/** The DER SET of signed attributes (the bytes the signature value covers). */
export function signedAttributes(contentDigest: Buffer, signer: CertInfo): Buffer {
  const essCertIdV2 = seq(octets(createHash('sha256').update(signer.der).digest()), seq(seq(ctx(4, signer.issuerDer)), signer.serialDer));
  return setOf(
    seq(oid(OID.contentType), setOf(oid(OID.data))),
    seq(oid(OID.messageDigest), setOf(octets(contentDigest))),
    seq(oid(OID.signingCertificateV2), setOf(seq(seq(essCertIdV2)))),
  );
}

export function signatureAlgorithmOid(signer: CertInfo): string {
  return signer.keyType === 'rsa' ? OID.sha256WithRsa : OID.ecdsaWithSha256;
}

/** ContentInfo(SignedData), detached, with the signer's certificate and its chain. */
export function buildSignedData(opts: { readonly signedAttrs: Buffer; readonly signature: Buffer; readonly signer: CertInfo; readonly chain: readonly CertInfo[] }): Buffer {
  const { signedAttrs, signature, signer } = opts;
  if (signedAttrs[0] !== 0x31) throw new DerError('signed attributes must be a SET');
  // In SignerInfo the SET is carried as [0] IMPLICIT.
  const implicitAttrs = Buffer.concat([Buffer.from([0xa0]), signedAttrs.subarray(1)]);
  const seen = new Set<string>();
  const certs = [signer, ...opts.chain].filter((c) => !seen.has(c.sha256) && !!seen.add(c.sha256));
  const signerInfo = seq(
    int(1),
    seq(signer.issuerDer, signer.serialDer),
    algorithm(OID.sha256, true),
    implicitAttrs,
    algorithm(signatureAlgorithmOid(signer), signer.keyType === 'rsa'),
    octets(signature),
  );
  const sd = seq(int(1), setOf(algorithm(OID.sha256, true)), seq(oid(OID.data)), tlv(0xa0, ...certs.map((c) => c.der)), setOf(signerInfo));
  return seq(oid(OID.signedData), ctx(0, sd));
}

export interface ParsedCms {
  readonly signedAttrs: Buffer;
  readonly messageDigest: Buffer;
  readonly signature: Buffer;
  readonly signatureAlgorithm: string;
  readonly certificates: Buffer[];
  readonly signer: CertInfo;
  readonly hasSigningCertificateV2: boolean;
}

export function parseSignedData(cms: Buffer): ParsedCms {
  const ci = readTlv(cms);
  const [type, wrapper] = children(cms, ci);
  if (!type || oidText(cms, type) !== OID.signedData || !wrapper) throw new DerError('not a SignedData');
  const [sd] = children(cms, wrapper);
  const fields = children(cms, sd!);
  const certsField = fields.find((f) => f.tag === 0xa0);
  const certificates = certsField ? children(cms, certsField).map((c) => bytesOf(cms, c)) : [];
  const signerInfos = fields[fields.length - 1]!;
  const [si] = children(cms, signerInfos);
  const sf = children(cms, si!);
  const sid = sf[1]!;
  const attrs = sf.find((f) => f.tag === 0xa0);
  if (!attrs) throw new DerError('no signed attributes');
  const signedAttrs = Buffer.concat([Buffer.from([0x31]), Buffer.from(cms.subarray(attrs.start + 1, attrs.end))]);
  let messageDigest: Buffer | null = null;
  let hasSigningCertificateV2 = false;
  for (const a of children(cms, attrs)) {
    const [t, values] = children(cms, a);
    const id = oidText(cms, t!);
    if (id === OID.messageDigest) messageDigest = contentOf(cms, children(cms, values!)[0]!);
    if (id === OID.signingCertificateV2) hasSigningCertificateV2 = true;
  }
  if (!messageDigest) throw new DerError('no message digest');
  const sigAlg = sf[sf.indexOf(attrs) + 1]!;
  const signature = contentOf(cms, sf[sf.indexOf(attrs) + 2]!);
  const [issuerSerialIssuer, issuerSerialNumber] = children(cms, sid);
  const issuerDer = bytesOf(cms, issuerSerialIssuer!);
  const serialDer = bytesOf(cms, issuerSerialNumber!);
  const signerDer = certificates.find((c) => {
    const info = inspectCertificate(c);
    return info.issuerDer.equals(issuerDer) && info.serialDer.equals(serialDer);
  });
  if (!signerDer) throw new DerError('signer certificate missing');
  return {
    signedAttrs,
    messageDigest,
    signature,
    signatureAlgorithm: oidText(cms, children(cms, sigAlg)[0]!),
    certificates,
    signer: inspectCertificate(signerDer),
    hasSigningCertificateV2,
  };
}

/** Verifies a raw signature value over `data` with the certificate's public key (SHA-256). */
export function verifyRaw(signer: CertInfo, data: Buffer, signature: Buffer): boolean {
  try {
    return createVerify('sha256').update(data).verify(signer.x509.publicKey, signature);
  } catch {
    return false;
  }
}

/** Checks a detached CMS over `content`: the digest, the signature value and the signer certificate. */
export function verifySignedData(cms: Buffer, content: Buffer): { ok: true; parsed: ParsedCms } | { ok: false; reason: string } {
  let parsed: ParsedCms;
  try {
    parsed = parseSignedData(cms);
  } catch {
    return { ok: false, reason: 'cms_malformed' };
  }
  if (!parsed.messageDigest.equals(createHash('sha256').update(content).digest())) return { ok: false, reason: 'digest_mismatch' };
  if (!verifyRaw(parsed.signer, parsed.signedAttrs, parsed.signature)) return { ok: false, reason: 'signature_invalid' };
  return { ok: true, parsed };
}

export interface ChainCheck {
  readonly signer: CertInfo;
  readonly chain: CertInfo[];
  /** 'anchor': ends at a configured ICP-Brasil root · 'shape': structure verified, no anchors configured. */
  readonly trust: 'anchor' | 'shape';
}

/**
 * Validates an ICP-Brasil certificate chain as returned by a PSC: the leaf signs (keyUsage), is not
 * a CA, is valid at `at` and carries the holder's CPF (otherName 2.16.76.1.3.1, valid check
 * digits); every certificate is issued and signed by the next, the issuers are CAs and belong to
 * ICP-Brasil (O=ICP-Brasil); with configured anchors the chain must end at one of them.
 */
export function validateIcpChain(leafDer: Buffer, chainDer: readonly Buffer[], at: Date, anchors: readonly Buffer[]): ChainCheck {
  const signer = inspectCertificate(leafDer);
  const chain = chainDer.map(inspectCertificate).filter((c) => c.sha256 !== signer.sha256);
  if (!signer.canSign) throw new CertificateError('certificate_cannot_sign');
  if (signer.isCa) throw new CertificateError('certificate_is_ca');
  if (at < signer.notBefore || at > signer.notAfter) throw new CertificateError('certificate_expired');
  if (!signer.icpPerson || !isValidCpf(signer.icpPerson.cpf)) throw new CertificateError('certificate_not_icp_person');
  const all = [signer, ...chain];
  const icp = (dn: string) => /(^|,\s*|\n)O=ICP-Brasil(,|$)/.test(dn);
  if (!icp(signer.issuer)) throw new CertificateError('certificate_not_icp_brasil');
  for (let i = 0; i < all.length - 1; i++) {
    const child = all[i]!;
    const parent = all[i + 1]!;
    if (!parent.isCa || !child.x509.checkIssued(parent.x509) || !child.x509.verify(parent.x509.publicKey)) throw new CertificateError('chain_broken');
    if (at > parent.notAfter || at < parent.notBefore) throw new CertificateError('chain_expired');
    if (!icp(parent.subject)) throw new CertificateError('certificate_not_icp_brasil');
  }
  const top = all[all.length - 1]!;
  if (anchors.length === 0) return { signer, chain, trust: 'shape' };
  const anchorInfos = anchors.map(inspectCertificate);
  const anchored = anchorInfos.some((a) => a.sha256 === top.sha256 || (top.x509.checkIssued(a.x509) && top.x509.verify(a.x509.publicKey)));
  if (!anchored) throw new CertificateError('chain_untrusted');
  return { signer, chain, trust: 'anchor' };
}
