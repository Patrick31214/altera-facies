import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema';

/** The error body of every failed request (contracts.md §3). */
export interface ApiErrorBody {
  error: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown>;
  readonly requestId: string;

  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.error.message ?? `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.error.code ?? (status >= 500 ? 'internal_error' : 'bad_request');
    this.details = body?.error.details ?? {};
    this.requestId = body?.error.requestId ?? '';
  }

  /** Field-level validation messages, keyed by dotted path. */
  get fields(): Record<string, string> {
    return (this.details.fields as Record<string, string> | undefined) ?? {};
  }
}

export interface ClientOptions {
  /** e.g. "https://app.example.com/v1" or "/v1" in the browser. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** Web: returns the CSRF token (cookie value) for mutations. */
  readonly csrfToken?: () => string | null | undefined;
  /** Mobile: bearer access token and the installation's device id. */
  readonly accessToken?: () => string | null | undefined;
  readonly deviceId?: () => string | null | undefined;
  /** Tenant context (validated server-side against memberships). */
  readonly orgId?: () => string | null | undefined;
  readonly clinicId?: () => string | null | undefined;
  readonly locale?: () => string | null | undefined;
  /** Extra headers (e.g. forwarded cookies on the server). */
  readonly headers?: () => Record<string, string>;
}

const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Creates a typed client. Every path, input and output type comes from the OpenAPI document. */
export function createApiClient(options: ClientOptions) {
  const client = createClient<paths>({ baseUrl: options.baseUrl, fetch: options.fetch, credentials: 'include' });
  const headers: Middleware = {
    onRequest({ request }) {
      const set = (k: string, v: string | null | undefined) => {
        if (v) request.headers.set(k, v);
      };
      if (MUTATIONS.has(request.method)) set('x-csrf-token', options.csrfToken?.());
      const token = options.accessToken?.();
      if (token) set('authorization', `Bearer ${token}`);
      set('x-device-id', options.deviceId?.());
      set('x-org-id', options.orgId?.());
      set('x-clinic-id', options.clinicId?.());
      set('accept-language', options.locale?.());
      for (const [k, v] of Object.entries(options.headers?.() ?? {})) set(k, v);
      return request;
    },
  };
  client.use(headers);
  return client;
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** Unwraps an openapi-fetch result: returns the data or throws ApiError. */
export async function unwrap<T>(promise: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await promise;
  if (error !== undefined || !response.ok) {
    throw new ApiError(response.status, (error as ApiErrorBody | undefined) ?? null);
  }
  return data as T;
}

/** A new idempotency key for one logical mutation (retry the same request with the same key). */
export function idempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}
