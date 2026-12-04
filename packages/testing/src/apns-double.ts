import { createPublicKey, createVerify, type KeyObject } from 'node:crypto';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';

/**
 * Build 5B · a local stand-in for Apple's push service (HTTP/2 cleartext), for tests and CI: it verifies the
 * provider token (ES256 with the team's public key, `kid` and `iss`), answers like APNs (200, 400 with a reason,
 * 403, 410) and records every delivery. `GET /deliveries` lists them as JSON; `DELETE /deliveries` clears them.
 * Tokens listed in `unregistered` answer 410 Unregistered (an uninstalled app).
 */
export interface ApnsDelivery {
  readonly token: string;
  readonly topic: string;
  readonly pushType: string;
  readonly priority: string;
  readonly collapseId: string | null;
  readonly expiration: string | null;
  readonly payload: Record<string, unknown>;
  readonly receivedAt: string;
}

export interface ApnsDoubleOptions {
  /** The PEM public key matching the provider's .p8 key. */
  readonly publicKeyPem: string;
  readonly keyId: string;
  readonly teamId: string;
  readonly topics: readonly string[];
  readonly port?: number;
  readonly unregistered?: readonly string[];
}

export interface ApnsDouble {
  readonly url: string;
  readonly deliveries: ApnsDelivery[];
  stop(): Promise<void>;
}

function verifyJwt(token: string, key: KeyObject, keyId: string, teamId: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return 'MissingProviderToken';
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as { alg?: string; kid?: string };
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as { iss?: string; iat?: number };
    if (header.alg !== 'ES256' || header.kid !== keyId) return 'InvalidProviderToken';
    if (claims.iss !== teamId || typeof claims.iat !== 'number') return 'InvalidProviderToken';
    if (Date.now() / 1000 - claims.iat > 3600) return 'ExpiredProviderToken';
    const ok = createVerify('SHA256')
      .update(`${h}.${p}`)
      .verify({ key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
    return ok ? null : 'InvalidProviderToken';
  } catch {
    return 'InvalidProviderToken';
  }
}

export async function startApnsDouble(opts: ApnsDoubleOptions): Promise<ApnsDouble> {
  const key = createPublicKey(opts.publicKeyPem);
  const deliveries: ApnsDelivery[] = [];
  const gone = new Set(opts.unregistered ?? []);
  const server = http2.createServer();
  const sessions = new Set<http2.ServerHttp2Session>();
  server.on('session', (s) => {
    sessions.add(s);
    s.on('close', () => sessions.delete(s));
  });
  server.on('stream', (stream, headers) => {
    const path = String(headers[':path'] ?? '');
    const method = String(headers[':method'] ?? '');
    const reply = (status: number, body?: unknown) => {
      stream.respond({
        ':status': status,
        'content-type': 'application/json',
        'apns-id': crypto.randomUUID(),
      });
      stream.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (path === '/deliveries' && method === 'GET') return reply(200, deliveries);
    if (path === '/deliveries' && method === 'DELETE') {
      deliveries.length = 0;
      return reply(200, { cleared: true });
    }
    const m = /^\/3\/device\/([0-9a-f]{64,200})$/.exec(path);
    if (!m || method !== 'POST') return reply(404, { reason: 'BadPath' });
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      const auth = String(headers.authorization ?? '');
      if (!auth.startsWith('bearer ')) return reply(403, { reason: 'MissingProviderToken' });
      const jwtProblem = verifyJwt(auth.slice(7), key, opts.keyId, opts.teamId);
      if (jwtProblem) return reply(403, { reason: jwtProblem });
      const topic = String(headers['apns-topic'] ?? '');
      if (!opts.topics.includes(topic)) return reply(400, { reason: 'TopicDisallowed' });
      if (headers['apns-push-type'] !== 'alert' && headers['apns-push-type'] !== 'background')
        return reply(400, { reason: 'InvalidPushType' });
      const token = m[1]!;
      if (gone.has(token)) return reply(410, { reason: 'Unregistered', timestamp: Date.now() });
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      } catch {
        return reply(400, { reason: 'PayloadEmpty' });
      }
      if (!payload.aps || Buffer.concat(chunks).length > 4096)
        return reply(400, { reason: 'PayloadTooLarge' });
      deliveries.push({
        token,
        topic,
        pushType: String(headers['apns-push-type']),
        priority: String(headers['apns-priority'] ?? '10'),
        collapseId: headers['apns-collapse-id'] ? String(headers['apns-collapse-id']) : null,
        expiration: headers['apns-expiration'] ? String(headers['apns-expiration']) : null,
        payload,
        receivedAt: new Date().toISOString(),
      });
      return reply(200);
    });
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    deliveries,
    stop: () =>
      new Promise((resolve) => {
        for (const s of sessions) s.destroy();
        server.close(() => resolve());
      }),
  };
}
