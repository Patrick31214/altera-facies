import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Meta's WhatsApp Business Cloud API (Graph API), called directly with `fetch`. Configuration
 * comes only from the environment (`.env.example`): the app (id, secret, Embedded Signup
 * configuration), the webhook verify token and the platform's shared number. Tests point
 * `WHATSAPP_GRAPH_BASE_URL` at a fake Graph server; nothing here is ever faked.
 */
export interface WhatsAppPlatformNumber {
  readonly phoneNumberId: string;
  readonly wabaId: string | null;
  readonly accessToken: string;
  readonly displayPhoneNumber: string | null;
}

export interface WhatsAppConfig {
  readonly graphBaseUrl: string;
  readonly apiVersion: string;
  readonly appId: string | null;
  readonly appSecret: string | null;
  /** Embedded Signup configuration id (Meta App Dashboard → WhatsApp → Embedded Signup). */
  readonly configId: string | null;
  readonly verifyToken: string | null;
  readonly platform: WhatsAppPlatformNumber | null;
  readonly timeoutMs: number;
  readonly fetch?: typeof fetch;
}

const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

export function whatsAppConfigFromEnv(env: NodeJS.ProcessEnv): WhatsAppConfig {
  const phoneNumberId = clean(env.WHATSAPP_PHONE_NUMBER_ID);
  const accessToken = clean(env.WHATSAPP_ACCESS_TOKEN);
  return {
    graphBaseUrl: (clean(env.WHATSAPP_GRAPH_BASE_URL) ?? 'https://graph.facebook.com').replace(/\/+$/, ''),
    apiVersion: clean(env.WHATSAPP_GRAPH_API_VERSION) ?? 'v23.0',
    appId: clean(env.WHATSAPP_APP_ID),
    appSecret: clean(env.WHATSAPP_APP_SECRET),
    configId: clean(env.WHATSAPP_CONFIG_ID),
    verifyToken: clean(env.WHATSAPP_VERIFY_TOKEN),
    platform:
      phoneNumberId && accessToken
        ? {
            phoneNumberId,
            accessToken,
            wabaId: clean(env.WHATSAPP_WABA_ID),
            displayPhoneNumber: clean(env.WHATSAPP_DISPLAY_PHONE_NUMBER),
          }
        : null,
    timeoutMs: Number(env.WHATSAPP_TIMEOUT_MS ?? 20_000) || 20_000,
  };
}

let configured: WhatsAppConfig | null = null;

/** Sets the provider configuration (the API and the worker read it from their environment). */
export function configureWhatsApp(config: WhatsAppConfig): void {
  configured = config;
}

export function whatsAppConfig(): WhatsAppConfig {
  configured ??= whatsAppConfigFromEnv(process.env);
  return configured;
}

// ── Webhook signatures ─────────────────────────────────────────────────────────────
/** `X-Hub-Signature-256: sha256=<hex HMAC-SHA256(app secret, raw body)>`, compared in constant time. */
export function verifyWebhookSignature(
  appSecret: string,
  rawBody: Buffer,
  header: string | null | undefined,
): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function signWebhookBody(appSecret: string, rawBody: Buffer | string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

// ── Errors ─────────────────────────────────────────────────────────────────────────
/** Meta error codes that are worth retrying later (rate limits, temporary outages). */
const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 613, 80007, 130429, 131000, 131016, 131056, 133004]);

export class GraphApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | null,
    readonly subcode: number | null,
    readonly detail: string,
    readonly transient: boolean,
  ) {
    super(`graph ${status}${code !== null ? ` #${code}` : ''}: ${detail}`);
    this.name = 'GraphApiError';
  }

  /** Our stable reason for a message that failed (stored on the message, shown in the inbox). */
  get reason(): string {
    switch (this.code) {
      case 131047:
        return 'window_closed';
      case 131026:
        return 'undeliverable';
      case 131050:
        return 'recipient_opted_out';
      case 131051:
        return 'unsupported_type';
      case 131052:
      case 131053:
        return 'media_error';
      case 190:
        return 'token_invalid';
      case 132000:
      case 132001:
      case 132005:
      case 132007:
      case 132012:
      case 132015:
      case 132016:
        return 'template_error';
      case 131030:
        return 'recipient_not_allowed';
      default:
        return this.transient ? 'temporarily_unavailable' : 'provider_rejected';
    }
  }
}

// ── Payload shapes we use ─────────────────────────────────────────────────────────
export type OutboundPayload =
  | { readonly type: 'text'; readonly text: string; readonly replyTo?: string | null }
  | {
      readonly type: 'template';
      readonly name: string;
      readonly language: string;
      readonly params: readonly string[];
    }
  | {
      readonly type: 'image' | 'video' | 'audio' | 'document';
      readonly mediaId: string;
      readonly caption?: string | null;
      readonly filename?: string | null;
    };

export interface GraphTemplate {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly status: string;
  readonly category: string;
  readonly components?: {
    type: string;
    text?: string;
    format?: string;
    buttons?: { type: string; text: string; url?: string }[];
  }[];
  readonly rejected_reason?: string;
  readonly quality_score?: { score?: string };
}

export interface GraphPhoneNumber {
  readonly id: string;
  readonly display_phone_number: string;
  readonly verified_name?: string;
  readonly quality_rating?: string;
  readonly messaging_limit_tier?: string;
}

/** One Graph API client bound to an access token (the platform's or a clinic's own). */
export class GraphClient {
  constructor(
    private readonly config: WhatsAppConfig,
    private readonly token: string | null,
  ) {}

  private url(path: string, query?: Record<string, string>): string {
    const u = new URL(`${this.config.graphBaseUrl}/${this.config.apiVersion}/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, v);
    return u.toString();
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    opts: { query?: Record<string, string>; json?: unknown; form?: FormData; auth?: boolean } = {},
  ): Promise<T> {
    const doFetch = this.config.fetch ?? fetch;
    const headers: Record<string, string> = {};
    if (opts.auth !== false && this.token) headers.authorization = `Bearer ${this.token}`;
    let body: string | FormData | undefined;
    if (opts.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) body = opts.form;
    let res: Response;
    try {
      res = await doFetch(this.url(path, opts.query), {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw new GraphApiError(0, null, null, `network: ${(error as Error).message}`, true);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: number; error_subcode?: number; message?: string } } | null)
        ?.error;
      const code = typeof err?.code === 'number' ? err.code : null;
      const transient =
        res.status === 429 || res.status >= 500 || (code !== null && TRANSIENT_CODES.has(code));
      throw new GraphApiError(
        res.status,
        code,
        err?.error_subcode ?? null,
        (err?.message ?? text).slice(0, 500),
        transient,
      );
    }
    return json as T;
  }

  /** Sends one message; returns the WhatsApp message id (wamid). */
  async sendMessage(phoneNumberId: string, to: string, payload: OutboundPayload): Promise<string> {
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
    let body: Record<string, unknown>;
    switch (payload.type) {
      case 'text':
        body = {
          ...base,
          type: 'text',
          text: { body: payload.text, preview_url: false },
          ...(payload.replyTo ? { context: { message_id: payload.replyTo } } : {}),
        };
        break;
      case 'template':
        body = {
          ...base,
          type: 'template',
          template: {
            name: payload.name,
            language: { code: payload.language },
            ...(payload.params.length
              ? {
                  components: [
                    { type: 'body', parameters: payload.params.map((text) => ({ type: 'text', text })) },
                  ],
                }
              : {}),
          },
        };
        break;
      default:
        body = {
          ...base,
          type: payload.type,
          [payload.type]: {
            id: payload.mediaId,
            ...(payload.caption && payload.type !== 'audio' ? { caption: payload.caption } : {}),
            ...(payload.filename && payload.type === 'document' ? { filename: payload.filename } : {}),
          },
        };
    }
    const r = await this.request<{ messages?: { id: string }[] }>('POST', `${phoneNumberId}/messages`, {
      json: body,
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new GraphApiError(200, null, null, 'no message id in the response', false);
    return id;
  }

  /**
   * Build 2 · patient portal: sends a one-time code with an approved AUTHENTICATION template
   * (the body carries the code and the copy-code button repeats it, as Meta requires).
   */
  async sendAuthenticationCode(
    phoneNumberId: string,
    to: string,
    t: { readonly name: string; readonly language: string; readonly code: string },
  ): Promise<string> {
    const r = await this.request<{ messages?: { id: string }[] }>('POST', `${phoneNumberId}/messages`, {
      json: {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'template',
        template: {
          name: t.name,
          language: { code: t.language },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: t.code }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: t.code }] },
          ],
        },
      },
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new GraphApiError(200, null, null, 'no message id in the response', false);
    return id;
  }

  async markRead(phoneNumberId: string, providerMessageId: string): Promise<void> {
    await this.request('POST', `${phoneNumberId}/messages`, {
      json: { messaging_product: 'whatsapp', status: 'read', message_id: providerMessageId },
    });
  }

  async uploadMedia(
    phoneNumberId: string,
    bytes: Buffer,
    contentType: string,
    filename: string,
  ): Promise<string> {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', contentType);
    form.set('file', new Blob([new Uint8Array(bytes)], { type: contentType }), filename);
    const r = await this.request<{ id?: string }>('POST', `${phoneNumberId}/media`, { form });
    if (!r.id) throw new GraphApiError(200, null, null, 'no media id in the response', false);
    return r.id;
  }

  async mediaInfo(
    mediaId: string,
  ): Promise<{ url: string; mime_type: string; sha256?: string; file_size?: number }> {
    return this.request('GET', mediaId);
  }

  /** Downloads a media URL returned by `mediaInfo` (it needs the same bearer token). */
  async download(url: string, maxBytes: number): Promise<Buffer> {
    const doFetch = this.config.fetch ?? fetch;
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
        signal: AbortSignal.timeout(this.config.timeoutMs * 3),
      });
    } catch (error) {
      throw new GraphApiError(0, null, null, `network: ${(error as Error).message}`, true);
    }
    if (!res.ok)
      throw new GraphApiError(
        res.status,
        null,
        null,
        `media download failed`,
        res.status === 429 || res.status >= 500,
      );
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) throw new GraphApiError(413, null, null, 'media too large', false);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new GraphApiError(413, null, null, 'media too large', false);
    return buf;
  }

  async listTemplates(wabaId: string): Promise<GraphTemplate[]> {
    const out: GraphTemplate[] = [];
    let after: string | null = null;
    for (let page = 0; page < 50; page++) {
      const query: Record<string, string> = {
        fields: 'id,name,language,status,category,components,rejected_reason,quality_score',
        limit: '100',
      };
      if (after) query.after = after;
      const r: { data?: GraphTemplate[]; paging?: { cursors?: { after?: string }; next?: string } } =
        await this.request('GET', `${wabaId}/message_templates`, { query });
      out.push(...(r.data ?? []));
      after = r.paging?.next ? (r.paging.cursors?.after ?? null) : null;
      if (!after) break;
    }
    return out;
  }

  async createTemplate(
    wabaId: string,
    t: { name: string; language: string; category: string; components: unknown[] },
  ): Promise<{ id: string; status: string; category: string }> {
    return this.request('POST', `${wabaId}/message_templates`, {
      json: {
        name: t.name,
        language: t.language,
        category: t.category.toUpperCase(),
        components: t.components,
      },
    });
  }

  // ── Embedded Signup (the clinic's own number) ──────────────────────────────────
  /** Exchanges the OAuth code from Embedded Signup for a business integration token. */
  async exchangeCode(
    code: string,
    redirectUri: string | null,
  ): Promise<{ access_token: string; expires_in?: number }> {
    if (!this.config.appId || !this.config.appSecret)
      throw new GraphApiError(0, null, null, 'app not configured', false);
    const query: Record<string, string> = {
      client_id: this.config.appId,
      client_secret: this.config.appSecret,
      code,
    };
    if (redirectUri) query.redirect_uri = redirectUri;
    return this.request('GET', 'oauth/access_token', { query, auth: false });
  }

  /** The WhatsApp Business Accounts the token was granted (from the token's granular scopes). */
  async grantedWabaIds(userToken: string): Promise<string[]> {
    if (!this.config.appId || !this.config.appSecret)
      throw new GraphApiError(0, null, null, 'app not configured', false);
    const r = await this.request<{ data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] } }>(
      'GET',
      'debug_token',
      {
        query: { input_token: userToken, access_token: `${this.config.appId}|${this.config.appSecret}` },
        auth: false,
      },
    );
    const scopes = r.data?.granular_scopes ?? [];
    return [
      ...new Set(
        scopes
          .filter(
            (s) => s.scope === 'whatsapp_business_management' || s.scope === 'whatsapp_business_messaging',
          )
          .flatMap((s) => s.target_ids ?? []),
      ),
    ];
  }

  async phoneNumbers(wabaId: string): Promise<GraphPhoneNumber[]> {
    const r = await this.request<{ data?: GraphPhoneNumber[] }>('GET', `${wabaId}/phone_numbers`, {
      query: { fields: 'id,display_phone_number,verified_name,quality_rating,messaging_limit_tier' },
    });
    return r.data ?? [];
  }

  async registerNumber(phoneNumberId: string, pin: string): Promise<void> {
    await this.request('POST', `${phoneNumberId}/register`, { json: { messaging_product: 'whatsapp', pin } });
  }

  async subscribeApp(wabaId: string): Promise<void> {
    await this.request('POST', `${wabaId}/subscribed_apps`);
  }

  async unsubscribeApp(wabaId: string): Promise<void> {
    await this.request('DELETE', `${wabaId}/subscribed_apps`);
  }
}
