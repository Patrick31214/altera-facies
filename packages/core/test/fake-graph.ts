import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { configureWhatsApp, signWebhookBody, type WhatsAppConfig } from '../src/index';

/**
 * A fake Meta Graph API for the messaging and care tests (never the real network). It records
 * every request, answers like the WhatsApp Cloud API, and can be told to fail the next sends.
 */
export interface GraphCall {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
  readonly auth: string | null;
  readonly body: unknown;
  readonly raw: Buffer;
}

export interface FakeGraph {
  readonly base: string;
  readonly calls: GraphCall[];
  readonly config: WhatsAppConfig;
  /** The next message sends answer with this Meta error (status, code), once each. */
  failNext(...errors: { status: number; code: number; message?: string }[]): void;
  media: Map<string, { bytes: Buffer; mime: string }>;
  templates: {
    id: string;
    name: string;
    language: string;
    status: string;
    category: string;
    components: unknown[];
  }[];
  sent(): { to: string; type: string; body: Record<string, unknown> }[];
  close(): Promise<void>;
}

export const APP_SECRET = 'test-app-secret';
export const PLATFORM_NUMBER = '100000000000001';
export const OWN_NUMBER = '200000000000002';

function read(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function startFakeGraph(): Promise<FakeGraph> {
  const calls: GraphCall[] = [];
  const failures: { status: number; code: number; message?: string }[] = [];
  const media = new Map<string, { bytes: Buffer; mime: string }>();
  const templates: FakeGraph['templates'] = [];
  let seq = 0;
  let base = '';
  const server: Server = createServer((req, res) => {
    void (async () => {
      const raw = await read(req);
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname.replace(/^\/v\d+\.\d+/, '');
      let body: unknown = null;
      if ((req.headers['content-type'] ?? '').includes('json')) body = JSON.parse(raw.toString('utf8'));
      calls.push({
        method: req.method ?? 'GET',
        path,
        query: Object.fromEntries(url.searchParams),
        auth: req.headers.authorization ?? null,
        body,
        raw,
      });
      const json = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      let m: RegExpExecArray | null;
      if (req.method === 'POST' && (m = /^\/(\d+)\/messages$/.exec(path))) {
        const b = body as { status?: string };
        if (b.status === 'read') return json(200, { success: true });
        const f = failures.shift();
        if (f)
          return json(f.status, {
            error: { code: f.code, message: f.message ?? 'failure', type: 'OAuthException' },
          });
        return json(200, {
          messaging_product: 'whatsapp',
          contacts: [{ wa_id: (body as { to: string }).to }],
          messages: [{ id: `wamid.TEST${++seq}` }],
        });
      }
      if (req.method === 'POST' && (m = /^\/(\d+)\/media$/.exec(path)))
        return json(200, { id: `media-up-${++seq}` });
      if (req.method === 'GET' && (m = /^\/download\/(.+)$/.exec(path))) {
        const item = media.get(m[1]!);
        if (!item) return json(404, { error: { code: 100, message: 'not found' } });
        res.writeHead(200, { 'content-type': item.mime, 'content-length': String(item.bytes.length) });
        return res.end(item.bytes);
      }
      if (req.method === 'GET' && path === '/oauth/access_token')
        return json(200, { access_token: 'own-business-token', token_type: 'bearer' });
      if (req.method === 'GET' && path === '/debug_token')
        return json(200, {
          data: {
            granular_scopes: [
              { scope: 'whatsapp_business_management', target_ids: ['waba-own'] },
              { scope: 'whatsapp_business_messaging', target_ids: ['waba-own'] },
            ],
          },
        });
      if (req.method === 'GET' && path === '/waba-own/phone_numbers')
        return json(200, {
          data: [
            {
              id: OWN_NUMBER,
              display_phone_number: '+55 11 4000-0000',
              verified_name: 'Clínica Teste',
              quality_rating: 'GREEN',
              messaging_limit_tier: 'TIER_1K',
            },
          ],
        });
      if (req.method === 'POST' && /^\/\d+\/register$/.test(path)) return json(200, { success: true });
      if ((req.method === 'POST' || req.method === 'DELETE') && /^\/[\w-]+\/subscribed_apps$/.test(path))
        return json(200, { success: true });
      if (req.method === 'GET' && /^\/[\w-]+\/message_templates$/.test(path))
        return json(200, { data: templates, paging: {} });
      if (req.method === 'POST' && /^\/[\w-]+\/message_templates$/.test(path)) {
        const b = body as { name: string; language: string; category: string; components: unknown[] };
        const t = {
          id: `tpl-${++seq}`,
          name: b.name,
          language: b.language,
          status: 'PENDING',
          category: b.category,
          components: b.components,
        };
        templates.push(t);
        return json(200, { id: t.id, status: 'PENDING', category: b.category });
      }
      if (req.method === 'GET' && (m = /^\/([\w-]+)$/.exec(path)) && media.has(m[1]!))
        return json(200, {
          url: `${base}/download/${m[1]!}`,
          mime_type: media.get(m[1]!)!.mime,
          file_size: media.get(m[1]!)!.bytes.length,
        });
      json(404, { error: { code: 100, message: `unknown ${req.method} ${path}` } });
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: WhatsAppConfig = {
    graphBaseUrl: base,
    apiVersion: 'v23.0',
    appId: 'test-app',
    appSecret: APP_SECRET,
    configId: 'test-config',
    verifyToken: 'test-verify-token',
    platform: {
      phoneNumberId: PLATFORM_NUMBER,
      wabaId: 'waba-platform',
      accessToken: 'platform-token',
      displayPhoneNumber: '+55 11 3000-0000',
    },
    timeoutMs: 5_000,
  };
  configureWhatsApp(config);
  return {
    base,
    calls,
    config,
    media,
    templates,
    failNext: (...errors) => failures.push(...errors),
    sent: () =>
      calls
        .filter(
          (c) =>
            c.method === 'POST' &&
            /^\/\d+\/messages$/.test(c.path) &&
            (c.body as { status?: string }).status !== 'read',
        )
        .map((c) => ({
          to: (c.body as { to: string }).to,
          type: (c.body as { type: string }).type,
          body: c.body as Record<string, unknown>,
        })),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

let wamid = 0;
/** A webhook body as Meta sends it, with its signature. */
export function inboundWebhook(opts: {
  phoneNumberId?: string;
  from: string;
  name?: string;
  text?: string;
  image?: { id: string; mime: string };
  timestamp?: Date;
  id?: string;
}) {
  const id = opts.id ?? `wamid.IN${Date.now()}${++wamid}`;
  const message: Record<string, unknown> = {
    from: opts.from,
    id,
    timestamp: String(Math.floor((opts.timestamp ?? new Date()).getTime() / 1000)),
  };
  if (opts.image)
    Object.assign(message, { type: 'image', image: { id: opts.image.id, mime_type: opts.image.mime } });
  else Object.assign(message, { type: 'text', text: { body: opts.text ?? '' } });
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '5511300000000',
                phone_number_id: opts.phoneNumberId ?? PLATFORM_NUMBER,
              },
              contacts: [{ wa_id: opts.from, profile: { name: opts.name ?? 'Contato' } }],
              messages: [message],
            },
          },
        ],
      },
    ],
  });
  return { raw: Buffer.from(body), signature: signWebhookBody(APP_SECRET, body), id };
}

export function statusWebhook(
  providerId: string,
  status: 'sent' | 'delivered' | 'read' | 'failed',
  errorCode?: number,
) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: PLATFORM_NUMBER },
              statuses: [
                {
                  id: providerId,
                  status,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  recipient_id: '5511',
                  ...(errorCode ? { errors: [{ code: errorCode, title: 'error' }] } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  });
  return { raw: Buffer.from(body), signature: signWebhookBody(APP_SECRET, body) };
}

export function templateWebhook(metaId: string, event: 'APPROVED' | 'REJECTED', reason?: string) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-own',
        changes: [
          {
            field: 'message_template_status_update',
            value: {
              event,
              message_template_id: metaId,
              message_template_name: 'x',
              message_template_language: 'pt_BR',
              reason: reason ?? null,
            },
          },
        ],
      },
    ],
  });
  return { raw: Buffer.from(body), signature: signWebhookBody(APP_SECRET, body) };
}
