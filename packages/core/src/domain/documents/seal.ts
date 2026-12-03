import { createHash, createPrivateKey, createSign, type KeyObject } from 'node:crypto';
import forge from 'node-forge';
import { buildSignedData, inspectCertificate, signedAttributes, verifyRaw, type CertInfo } from './cms';
import type { CmsProducer } from './pades';

/**
 * The platform's document seal: a certificate and key in a PKCS#12 file (DOCUMENT_SEAL_P12_BASE64
 * and DOCUMENT_SEAL_P12_PASSWORD). It seals the patient's advanced electronic signature (the
 * document with its evidence page). Without it, sealing is refused — never a fake signature.
 */
export interface SealCredentials {
  readonly key: KeyObject;
  readonly cert: CertInfo;
  readonly chain: CertInfo[];
}

export class SealConfigError extends Error {
  constructor(readonly reason: 'p12_unreadable' | 'p12_no_key' | 'p12_no_certificate' | 'p12_key_mismatch') {
    super(reason);
  }
}

const OIDS = { shroudedKey: forge.pki.oids.pkcs8ShroudedKeyBag ?? '1.2.840.113549.1.12.10.1.2', key: forge.pki.oids.keyBag ?? '1.2.840.113549.1.12.10.1.1', cert: forge.pki.oids.certBag ?? '1.2.840.113549.1.12.10.1.3' };

export function loadSealP12(base64: string, password: string): SealCredentials {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const der = forge.util.decode64(base64.replace(/\s+/g, ''));
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), password);
  } catch {
    throw new SealConfigError('p12_unreadable');
  }
  const bags = (type: string): forge.pkcs12.Bag[] => p12.getBags({ bagType: type })[type] ?? [];
  const keyBag = [...bags(OIDS.shroudedKey), ...bags(OIDS.key)].find((b) => b.key);
  if (!keyBag?.key) throw new SealConfigError('p12_no_key');
  const certs = bags(OIDS.cert)
    .filter((b) => b.cert)
    .map((b: forge.pkcs12.Bag) => inspectCertificate(Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(b.cert!)).getBytes(), 'binary')));
  if (certs.length === 0) throw new SealConfigError('p12_no_certificate');
  const key = createPrivateKey(forge.pki.privateKeyToPem(keyBag.key));
  // The signing certificate is the one whose public key matches the private key.
  const probe = Buffer.from('af-seal-probe');
  const signature = createSign('sha256').update(probe).sign(key);
  const cert = certs.find((c) => verifyRaw(c, probe, signature));
  if (!cert) throw new SealConfigError('p12_key_mismatch');
  return { key, cert, chain: orderChain(cert, certs.filter((c) => c.sha256 !== cert.sha256)) };
}

/** Orders the extra certificates from the signer up to the root (unrelated ones dropped). */
function orderChain(leaf: CertInfo, pool: CertInfo[]): CertInfo[] {
  const out: CertInfo[] = [];
  let current = leaf;
  for (;;) {
    const parent = pool.find((c) => !out.includes(c) && c.sha256 !== current.sha256 && current.x509.checkIssued(c.x509));
    if (!parent) return out;
    out.push(parent);
    current = parent;
  }
}

/** A CMS producer that signs with a local key (the platform seal). */
export function sealProducer(creds: SealCredentials): CmsProducer {
  return (content: Buffer) => {
    const digest = createHash('sha256').update(content).digest();
    const attrs = signedAttributes(digest, creds.cert);
    const signature = createSign('sha256').update(attrs).sign(creds.key);
    return Promise.resolve(buildSignedData({ signedAttrs: attrs, signature, signer: creds.cert, chain: creds.chain }));
  };
}
