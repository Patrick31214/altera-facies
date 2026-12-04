import { createPrivateKey, createSign, type KeyObject } from 'node:crypto';
import http2 from 'node:http2';
import {
  apnsConfigFromEnv,
  configureApns,
  parseApnsEndpoint,
  type ApnsConfig,
  type PushResult,
  type PushSender,
  type PushTarget,
} from '@af/core';

/**
 * Build 5B · Apple Push Notification service for the iPhone/iPad app: HTTP/2 with token-based authentication
 * (an ES256 provider token signed with the team's .p8 key, refreshed every 50 minutes). Off, and reported off, until
 * APNS_KEY_P8 (or APNS_KEY_P8_BASE64), APNS_KEY_ID, APNS_TEAM_ID and APNS_TOPICS are set.
 *
 * The payload is the same JSON the Web Push service worker reads ({id, title, body, link, category, tag, badge,
 * urgent}); here it becomes an `aps` alert with the same fields for the app to open the exact screen.
 */
export const APNS_HOSTS = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
} as const;

export interface ApnsSenderOptions {
  readonly keyP8: string;
  readonly keyId: string;
  readonly teamId: string;
  /** Overrides both hosts (a local APNs double in tests and on the macOS runner). Never set in production. */
  readonly endpoint?: string | undefined;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

interface WebPushPayload {
  id?: string;
  title?: string;
  body?: string;
  link?: string;
  category?: string;
  tag?: string;
  badge?: number;
  urgent?: boolean;
}

/** Status codes and reasons that mean the token is no longer valid for this app (stop sending to it). */
const GONE_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic', 'TopicDisallowed']);

export class ApnsSender implements PushSender {
  private readonly key: KeyObject;
  private token: { value: string; issuedAt: number } | null = null;
  private readonly sessions = new Map<string, http2.ClientHttp2Session>();
  private readonly now: () => Date;

  constructor(private readonly opts: ApnsSenderOptions) {
    this.key = createPrivateKey({ key: opts.keyP8, format: 'pem' });
    if (this.key.asymmetricKeyType !== 'ec')
      throw new Error('APNS_KEY_P8 must be the ES256 (.p8) key from Apple');
    if (!/^[A-Z0-9]{10}$/.test(opts.keyId)) throw new Error('APNS_KEY_ID must be the 10-character key id');
    if (!/^[A-Z0-9]{10}$/.test(opts.teamId)) throw new Error('APNS_TEAM_ID must be the 10-character team id');
    this.now = opts.now ?? (() => new Date());
  }

  /** The provider token (JWT, ES256), reused for 50 minutes (Apple refuses tokens older than one hour). */
  providerToken(): string {
    const nowSec = Math.floor(this.now().getTime() / 1000);
    if (this.token && nowSec - this.token.issuedAt < 50 * 60) return this.token.value;
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'ES256', kid: this.opts.keyId })}.${b64({ iss: this.opts.teamId, iat: nowSec })}`;
    const signature = createSign('SHA256')
      .update(unsigned)
      .sign({ key: this.key, dsaEncoding: 'ieee-p1363' })
      .toString('base64url');
    this.token = { value: `${unsigned}.${signature}`, issuedAt: nowSec };
    return this.token.value;
  }

  /** Builds the APNs request body from the platform's push payload. */
  static apsPayload(payload: string): Record<string, unknown> {
    const p = JSON.parse(payload) as WebPushPayload;
    return {
      aps: {
        alert: { title: p.title ?? '', body: p.body ?? '' },
        ...(typeof p.badge === 'number' ? { badge: p.badge } : {}),
        sound: 'default',
        ...(p.tag ? { 'thread-id': p.tag.slice(0, 64) } : {}),
        ...(p.category ? { category: p.category } : {}),
        'interruption-level': p.urgent ? 'time-sensitive' : 'active',
        'mutable-content': 1,
      },
      id: p.id ?? null,
      link: p.link ?? null,
      category: p.category ?? null,
    };
  }

  async send(
    target: PushTarget,
    payload: string,
    opts: { ttlSeconds: number; urgency: 'very-low' | 'low' | 'normal' | 'high'; topic?: string },
  ): Promise<PushResult> {
    const device = parseApnsEndpoint(target.endpoint);
    if (!device) return { ok: false, gone: true, error: 'invalid_apns_endpoint' };
    const origin = this.opts.endpoint ?? APNS_HOSTS[device.environment];
    let body: string;
    try {
      body = JSON.stringify(ApnsSender.apsPayload(payload));
    } catch {
      return { ok: false, gone: false, error: 'invalid_payload' };
    }
    const headers: http2.OutgoingHttpHeaders = {
      ':method': 'POST',
      ':path': `/3/device/${device.token}`,
      authorization: `bearer ${this.providerToken()}`,
      'apns-topic': device.topic,
      'apns-push-type': 'alert',
      'apns-priority': opts.urgency === 'low' || opts.urgency === 'very-low' ? '5' : '10',
      'apns-expiration': String(Math.floor(this.now().getTime() / 1000) + opts.ttlSeconds),
      ...(opts.topic ? { 'apns-collapse-id': opts.topic.slice(0, 64) } : {}),
      'content-type': 'application/json',
    };
    try {
      const { status, reason } = await this.request(origin, headers, body);
      if (status === 200) return { ok: true };
      // 403 with an invalid provider token: drop the cached token so the next send signs a new one.
      if (status === 403) this.token = null;
      const gone = status === 410 || (status === 400 && GONE_REASONS.has(reason));
      return { ok: false, gone, error: `APNs ${String(status)}${reason ? ` ${reason}` : ''}` };
    } catch (error) {
      this.drop(origin);
      return { ok: false, gone: false, error: (error as Error).message };
    }
  }

  private session(origin: string): http2.ClientHttp2Session {
    const existing = this.sessions.get(origin);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const s = http2.connect(origin);
    s.on('error', () => this.drop(origin));
    s.on('goaway', () => this.drop(origin));
    s.unref();
    this.sessions.set(origin, s);
    return s;
  }

  private drop(origin: string): void {
    const s = this.sessions.get(origin);
    this.sessions.delete(origin);
    if (s && !s.destroyed) s.destroy();
  }

  private request(
    origin: string,
    headers: http2.OutgoingHttpHeaders,
    body: string,
  ): Promise<{ status: number; reason: string }> {
    return new Promise((resolve, reject) => {
      const req = this.session(origin).request(headers);
      req.setTimeout(this.opts.timeoutMs ?? 15_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
      let status = 0;
      const chunks: Buffer[] = [];
      req.on('response', (h) => (status = Number(h[':status'] ?? 0)));
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        let reason = '';
        try {
          reason = chunks.length
            ? String((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reason?: string }).reason ?? '')
            : '';
        } catch {
          reason = '';
        }
        resolve({ status, reason });
      });
      req.on('error', reject);
      req.on('close', () => status === 0 && reject(new Error('APNs request closed')));
      req.end(body);
    });
  }

  close(): void {
    for (const origin of [...this.sessions.keys()]) this.drop(origin);
  }
}

/** Sends `apns://` devices through APNs and every other device through Web Push. */
export class RoutingPushSender implements PushSender {
  constructor(
    private readonly webPush: PushSender,
    private readonly apns: PushSender | null,
  ) {}

  send(
    target: PushTarget,
    payload: string,
    opts: { ttlSeconds: number; urgency: 'very-low' | 'low' | 'normal' | 'high'; topic?: string },
  ): Promise<PushResult> {
    if (target.endpoint.startsWith('apns://')) {
      return this.apns
        ? this.apns.send(target, payload, opts)
        : Promise.resolve({ ok: false, gone: false, error: 'apns_not_configured' });
    }
    return this.webPush.send(target, payload, opts);
  }
}

function keyFromEnv(env: Record<string, string | undefined>): string | null {
  if (env.APNS_KEY_P8) return env.APNS_KEY_P8.replace(/\\n/g, '\n');
  if (env.APNS_KEY_P8_BASE64) return Buffer.from(env.APNS_KEY_P8_BASE64, 'base64').toString('utf8');
  return null;
}

/** The APNs sender from the environment, or null while it is not configured (then reported off). */
export function apnsSenderFromEnv(
  env: Record<string, string | undefined>,
  nodeEnv: string,
): { config: ApnsConfig; sender: ApnsSender | null } {
  const config = apnsConfigFromEnv(env);
  if (env.APNS_ENDPOINT && nodeEnv === 'production')
    throw new Error('APNS_ENDPOINT (a local APNs double) cannot be used in production');
  const key = keyFromEnv(env);
  const sender =
    config.enabled && key
      ? new ApnsSender({
          keyP8: key,
          keyId: env.APNS_KEY_ID!,
          teamId: env.APNS_TEAM_ID!,
          endpoint: env.APNS_ENDPOINT,
        })
      : null;
  return { config, sender };
}

/**
 * Wires APNs into a process's platform adapters: devices registered by the app are then delivered through APNs,
 * Web Push devices as before. Returns the configuration, so the process can report APNs on or off.
 */
export function attachApns(
  platform: { push: PushSender },
  env: Record<string, string | undefined>,
  nodeEnv: string,
): ApnsConfig & { sender: ApnsSender | null } {
  const { config, sender } = apnsSenderFromEnv(env, nodeEnv);
  configureApns(config);
  platform.push = new RoutingPushSender(platform.push, sender);
  return { ...config, sender };
}
