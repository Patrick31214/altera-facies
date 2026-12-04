import { AppError } from '../errors';
import { CURRENCY_DATA } from '../countries/currencies.generated';

/** The fetch the adapters use (injected: tests replay recorded provider responses, never live calls). */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface HttpRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  readonly url: string;
  readonly headers?: Record<string, string>;
  /** JSON body, or a form body (Stripe) when `form` is set. */
  readonly json?: unknown;
  readonly form?: Record<string, string | number | boolean | null | undefined>;
  readonly timeoutMs?: number;
}

/** A provider answered with an error: kept for the caller (decline codes, validation). */
export class ProviderHttpError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`${provider} HTTP ${status}`);
    this.name = 'ProviderHttpError';
  }
}

/** Stripe-style nested form encoding: { a: { b: 1 } } → a[b]=1, arrays a[0]=x. */
export function formEncode(value: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item !== null && typeof item === 'object') out.push(...formEncode(item as Record<string, unknown>, `${key}[${i}]`));
        else out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`);
      });
    } else if (typeof v === 'object') {
      out.push(...formEncode(v as Record<string, unknown>, key));
    } else {
      const scalar = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
      out.push(`${encodeURIComponent(key)}=${encodeURIComponent(scalar)}`);
    }
  }
  return out;
}

/**
 * One JSON request to a provider. Network failures and 5xx become `payment_provider_error`
 * (retryable); 4xx raise ProviderHttpError with the parsed body for the adapter to interpret.
 */
export async function providerRequest<T>(fetchFn: FetchLike, provider: string, req: HttpRequest): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...(req.headers ?? {}) };
  let body: string | undefined;
  if (req.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = formEncode(req.form).join('&');
  } else if (req.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(req.json);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 20_000);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(req.url, { method: req.method, headers, body, signal: controller.signal });
  } catch (error) {
    throw new AppError('payment_provider_error', { details: { provider, reason: 'network' }, cause: error });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 500) };
    }
  }
  if (res.status >= 500 || res.status === 429) {
    throw new AppError('payment_provider_error', { details: { provider, status: res.status } });
  }
  if (res.status >= 400) throw new ProviderHttpError(provider, res.status, parsed);
  return parsed as T;
}

function exponent(currency: string): number {
  const c = (CURRENCY_DATA as Record<string, { minorUnits: number } | undefined>)[currency];
  if (!c) throw new RangeError(`unknown currency ${currency}`);
  return c.minorUnits;
}

/** Minor units → the decimal string some providers take ("1234.56" for 123456 BRL). Exact, no floats. */
export function toDecimal(amountCents: number, currency: string): string {
  if (!Number.isSafeInteger(amountCents)) throw new RangeError('amount must be an integer');
  const d = exponent(currency);
  const negative = amountCents < 0;
  const abs = String(Math.abs(amountCents)).padStart(d + 1, '0');
  const out = d === 0 ? abs : `${abs.slice(0, abs.length - d)}.${abs.slice(abs.length - d)}`;
  return negative ? `-${out}` : out;
}

/** Same as toDecimal but as a JSON number (Asaas and Mercado Pago take numbers); exact for 2-decimal amounts. */
export function toDecimalNumber(amountCents: number, currency: string): number {
  return Number(toDecimal(amountCents, currency));
}

/** A provider's decimal amount (number or string) → minor units, rounding half away from zero at the exponent. */
export function fromDecimal(value: number | string | null | undefined, currency: string): number {
  if (value === null || value === undefined || value === '') return 0;
  const d = exponent(currency);
  const s = typeof value === 'number' ? value.toFixed(Math.min(d + 2, 8)) : value.trim();
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m) throw new RangeError(`not a decimal amount: ${String(value)}`);
  const sign = m[1] === '-' ? -1 : 1;
  const intPart = m[2] || '0';
  const frac = (m[3] ?? '').padEnd(d + 1, '0');
  let minor = Number(intPart) * 10 ** d + Number(frac.slice(0, d) || '0');
  // `frac` is padded to d + 1 digits, so the rounding digit always exists.
  if (Number(frac[d]) >= 5) minor += 1;
  return sign * minor;
}

/** A provider JSON field as text: strings and numbers only (never "[object Object]"). */
export function text(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback;
}

/** Constant-time string comparison for shared webhook secrets. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= (ab[i] as number) ^ (bb[i] as number);
  return diff === 0;
}

export function webhookInvalid(provider: string, reason: string): AppError {
  return new AppError('webhook_invalid', { details: { provider, reason } });
}

/** Lower-cased header lookup. */
export function header(headers: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const n = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === n) return v;
  return undefined;
}

/** A provider rejected the request: decline (402 payment_failed) or our request is wrong (502). */
export function providerFailure(error: unknown, provider: string): never {
  if (error instanceof ProviderHttpError) {
    const declined = error.status === 402;
    throw new AppError(declined ? 'payment_failed' : 'payment_provider_error', { details: { provider, status: error.status }, cause: error });
  }
  throw error;
}
