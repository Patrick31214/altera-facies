import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import type { PscConfig } from './config';

/**
 * Client of the ITI cloud-signature standard ("API de Assinatura Digital em Nuvem", used by the
 * ICP-Brasil PSCs): OAuth 2 authorization code with PKCE (S256), certificate discovery and the
 * signature of a hash with the holder's key kept at the PSC. Only the hash leaves the platform.
 */
export class PscError extends Error {
  constructor(
    readonly reason: string,
    readonly detail: string | null = null,
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
  }
}

const b64url = (b: Buffer) => b.toString('base64url');

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export function authorizeUrl(psc: PscConfig, p: { redirectUri: string; state: string; challenge: string; lifetimeSeconds: number }): string {
  const url = new URL(psc.paths.authorize, `${psc.baseUrl}/`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: psc.clientId,
    redirect_uri: p.redirectUri,
    scope: psc.scope,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    state: p.state,
    lifetime: String(p.lifetimeSeconds),
  }).toString();
  return url.toString();
}

async function call(psc: PscConfig, path: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const url = new URL(path, `${psc.baseUrl}/`);
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new PscError('psc_unreachable', error instanceof Error ? error.name : null);
  }
  const text = await res.text();
  if (!res.ok) throw new PscError(res.status === 401 || res.status === 403 ? 'psc_unauthorized' : 'psc_error', `${res.status} ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PscError('psc_bad_response', 'not_json');
  }
}

export async function exchangeCode(psc: PscConfig, p: { code: string; redirectUri: string; verifier: string; timeoutMs: number }): Promise<string> {
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: psc.clientId, client_secret: psc.clientSecret, code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier });
  const r = (await call(psc, psc.paths.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: body.toString() }, p.timeoutMs)) as { access_token?: unknown };
  if (typeof r.access_token !== 'string' || !r.access_token) throw new PscError('psc_bad_response', 'access_token');
  return r.access_token;
}

/** PEM or base64 DER → DER. */
function der(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return Buffer.from(new X509Certificate(value.includes('BEGIN') ? value : Buffer.from(value.replace(/\s+/g, ''), 'base64')).raw);
  } catch {
    return null;
  }
}

export interface DiscoveredCertificate {
  readonly alias: string;
  readonly certificate: Buffer;
  readonly chain: Buffer[];
}

export async function discoverCertificate(psc: PscConfig, p: { token: string; timeoutMs: number }): Promise<DiscoveredCertificate> {
  const r = (await call(psc, psc.paths.certificate, { method: 'GET', headers: { authorization: `Bearer ${p.token}`, accept: 'application/json' } }, p.timeoutMs)) as { certificates?: unknown };
  const list = Array.isArray(r.certificates) ? (r.certificates as Record<string, unknown>[]) : [];
  for (const c of list) {
    const cert = der(c.certificate);
    if (typeof c.alias !== 'string' || !cert) continue;
    const rawChain = (Array.isArray(c.chain) ? c.chain : Array.isArray(c.certificate_chain) ? c.certificate_chain : []) as unknown[];
    return { alias: c.alias, certificate: cert, chain: rawChain.map(der).filter((x): x is Buffer => !!x) };
  }
  throw new PscError('psc_no_certificate');
}

export const SHA256_OID = '2.16.840.1.101.3.4.2.1';

export async function signHash(psc: PscConfig, p: { token: string; alias: string; hash: Buffer; id: string; timeoutMs: number }): Promise<Buffer> {
  const body = { certificate_alias: p.alias, hashes: [{ id: p.id, alias: p.id, hash: p.hash.toString('base64'), hash_algorithm: SHA256_OID, signature_format: 'RAW' }] };
  const r = (await call(psc, psc.paths.signature, { method: 'POST', headers: { authorization: `Bearer ${p.token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }, p.timeoutMs)) as { signatures?: unknown };
  const list = Array.isArray(r.signatures) ? (r.signatures as Record<string, unknown>[]) : [];
  const s = list.find((x) => x.id === p.id) ?? (list.length === 1 ? list[0] : undefined);
  const raw = s?.raw_signature ?? s?.signature;
  if (typeof raw !== 'string' || !raw) throw new PscError('psc_bad_response', 'raw_signature');
  return Buffer.from(raw, 'base64');
}

/** ECDSA signatures may come as r‖s (IEEE P1363): CMS wants the DER SEQUENCE. */
export function ecdsaToDer(sig: Buffer): Buffer {
  if (sig[0] === 0x30 || sig.length % 2 !== 0) return sig;
  const half = sig.length / 2;
  const int = (b: Buffer) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.subarray(i);
    if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
    return Buffer.concat([Buffer.from([0x02, v.length]), v]);
  };
  const body = Buffer.concat([int(sig.subarray(0, half)), int(sig.subarray(half))]);
  return Buffer.concat([Buffer.from(body.length < 128 ? [0x30, body.length] : [0x30, 0x81, body.length]), body]);
}
