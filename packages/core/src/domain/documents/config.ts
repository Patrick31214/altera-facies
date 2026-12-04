import { X509Certificate } from 'node:crypto';
import { AppError } from '../../errors';
import { loadSealP12, SealConfigError, type SealCredentials } from './seal';

/**
 * Documents configuration (apps/api and apps/worker build it from the environment):
 * - the platform seal (PKCS#12) that seals patients' advanced electronic signatures;
 * - the PSCs (Prestadores de Serviço de Confiança) offering the ITI cloud-signature API for
 *   professionals' ICP-Brasil signatures, each with its OAuth client credentials;
 * - the ICP-Brasil certificates (roots and intermediate CAs) used to complete and anchor chains;
 * - how long a patient's signing link stays valid.
 */
export interface PscConfig {
  /** Stable id (e.g. "birdid", "vidaas", "safeid"). */
  readonly id: string;
  /** Name shown to the professional. */
  readonly name: string;
  readonly baseUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Endpoint paths of the ITI standard (overridable for a PSC that publishes them elsewhere). */
  readonly paths: { readonly authorize: string; readonly token: string; readonly certificate: string; readonly signature: string };
  /** OAuth scope requested ("single_signature" by default). */
  readonly scope: string;
}

export interface DocumentsConfig {
  readonly seal: { readonly p12Base64: string; readonly password: string } | null;
  readonly pscs: readonly PscConfig[];
  /** DER certificates: self-signed ones are trust anchors, the others complete chains. */
  readonly icpCertificates: readonly Buffer[];
  /** Where PSCs send the professional back (`<app>/v1/documents/icp/callback`). */
  readonly icpRedirectUri: string | null;
  readonly requestTtlDays: number;
  readonly httpTimeoutMs: number;
}

export const DEFAULT_PATHS = { authorize: '/oauth/authorize', token: '/oauth/token', certificate: '/oauth/certificate-discovery', signature: '/oauth/signature' } as const;

let config: DocumentsConfig = { seal: null, pscs: [], icpCertificates: [], icpRedirectUri: null, requestTtlDays: 7, httpTimeoutMs: 15_000 };
let sealCache: { key: string; creds: SealCredentials } | null = null;

export function configureDocuments(next: Partial<DocumentsConfig>): void {
  config = { ...config, ...next };
  sealCache = null;
}

export function documentsConfig(): DocumentsConfig {
  return config;
}

/** The PEM blocks (or base64 DER) of a bundle, as DER buffers. */
export function certificatesFromText(text: string): Buffer[] {
  const pems = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  const list = pems ?? text.split(/[\s,]+/).filter(Boolean);
  return list.map((p) => Buffer.from(new X509Certificate(p.includes('BEGIN') ? p : Buffer.from(p, 'base64')).raw));
}

/**
 * Reads the configuration from the environment:
 * DOCUMENT_SEAL_P12_BASE64, DOCUMENT_SEAL_P12_PASSWORD, DOCUMENT_SIGNING_LINK_DAYS,
 * DOCUMENT_ICP_PSCS (ids, comma separated) and per PSC DOCUMENT_ICP_<ID>_NAME, _BASE_URL,
 * _CLIENT_ID, _CLIENT_SECRET (optional _SCOPE, _AUTHORIZE_PATH, _TOKEN_PATH,
 * _CERTIFICATE_PATH, _SIGNATURE_PATH), DOCUMENT_ICP_CA_BUNDLE_BASE64 (base64 of a PEM bundle)
 * and DOCUMENT_ICP_REDIRECT_URI (default `<APP_URL>/v1/documents/icp/callback`).
 */
export function documentsConfigFromEnv(env: Record<string, string | undefined>): Partial<DocumentsConfig> {
  const p12 = env.DOCUMENT_SEAL_P12_BASE64?.trim();
  const pscs: PscConfig[] = [];
  for (const raw of (env.DOCUMENT_ICP_PSCS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (!/^[a-z][a-z0-9_]*$/.test(raw)) throw new Error(`DOCUMENT_ICP_PSCS: invalid id "${raw}"`);
    const k = (name: string) => env[`DOCUMENT_ICP_${raw.toUpperCase()}_${name}`]?.trim();
    const baseUrl = k('BASE_URL');
    const clientId = k('CLIENT_ID');
    const clientSecret = k('CLIENT_SECRET');
    if (!baseUrl || !clientId || !clientSecret) throw new Error(`DOCUMENT_ICP_${raw.toUpperCase()}_BASE_URL, _CLIENT_ID and _CLIENT_SECRET are required`);
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && env.NODE_ENV === 'production') throw new Error(`DOCUMENT_ICP_${raw.toUpperCase()}_BASE_URL must use https`);
    pscs.push({
      id: raw,
      name: k('NAME') ?? raw,
      baseUrl: baseUrl.replace(/\/+$/, ''),
      clientId,
      clientSecret,
      scope: k('SCOPE') ?? 'single_signature',
      paths: {
        authorize: k('AUTHORIZE_PATH') ?? DEFAULT_PATHS.authorize,
        token: k('TOKEN_PATH') ?? DEFAULT_PATHS.token,
        certificate: k('CERTIFICATE_PATH') ?? DEFAULT_PATHS.certificate,
        signature: k('SIGNATURE_PATH') ?? DEFAULT_PATHS.signature,
      },
    });
  }
  const bundle = env.DOCUMENT_ICP_CA_BUNDLE_BASE64?.trim();
  const appUrl = env.APP_URL?.trim();
  const days = Number(env.DOCUMENT_SIGNING_LINK_DAYS ?? 7);
  return {
    seal: p12 ? { p12Base64: p12, password: env.DOCUMENT_SEAL_P12_PASSWORD ?? '' } : null,
    pscs,
    icpCertificates: bundle ? certificatesFromText(Buffer.from(bundle, 'base64').toString('utf8')) : [],
    icpRedirectUri: env.DOCUMENT_ICP_REDIRECT_URI?.trim() || (appUrl ? new URL('/v1/documents/icp/callback', appUrl).toString() : null),
    requestTtlDays: Number.isInteger(days) && days >= 1 && days <= 30 ? days : 7,
  };
}

/** Why the patient's signature cannot be sealed right now (null when it can). */
export function sealUnavailableReason(): 'seal_not_configured' | 'seal_invalid' | null {
  if (!config.seal) return 'seal_not_configured';
  try {
    sealCredentials();
    return null;
  } catch {
    return 'seal_invalid';
  }
}

/** The seal credentials, or a clear refusal (never a fake signature). */
export function sealCredentials(): SealCredentials {
  const seal = config.seal;
  if (!seal) throw new AppError('signature_not_configured', { details: { reason: 'seal_not_configured' } });
  const key = `${seal.p12Base64.length}:${seal.p12Base64.slice(-32)}`;
  if (sealCache?.key === key) return sealCache.creds;
  try {
    const creds = loadSealP12(seal.p12Base64, seal.password);
    sealCache = { key, creds };
    return creds;
  } catch (error) {
    if (error instanceof SealConfigError) throw new AppError('signature_not_configured', { details: { reason: 'seal_invalid', detail: error.reason } });
    throw error;
  }
}

export function pscById(id: string): PscConfig {
  const psc = config.pscs.find((p) => p.id === id);
  if (!psc) throw new AppError('not_found', { details: { resource: 'psc' } });
  return psc;
}
