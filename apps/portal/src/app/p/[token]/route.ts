import { randomBytes } from 'node:crypto';
import { ApiError, createApiClient, unwrap } from '@af/sdk';
import type { NextRequest } from 'next/server';
import { isLocale, translator, type Locale } from '@/i18n';
import { negotiateLocale } from '@/lib/negotiate';
import { publicPageHeaders, publicPageStatus, renderPublicPassport, type LinkPreview, type PublicPageState } from '@/lib/passport-page';

export const dynamic = 'force-dynamic';

const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';
/** Link tokens are 43 base64url characters; anything else never reaches the API. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

type Params = { params: Promise<{ token: string }> };

/**
 * The public page of a shared Passport link. GET shows only the preview (clinic, expiry, status):
 * chat apps that fetch links for previews never count as a view and never see health data. The
 * visitor opens the Passport with a POST (with the access code when there is one); the API
 * records that opening and the patient sees it. No sign-in, no JavaScript, never cached or
 * indexed; the API limits attempts per network and locks the code after repeated failures.
 */
function apiFor(request: NextRequest, locale: Locale) {
  return createApiClient({
    baseUrl: `${API}/v1`,
    locale: () => locale,
    headers: () => ({
      'x-forwarded-for': request.headers.get('x-forwarded-for') ?? '',
      'user-agent': request.headers.get('user-agent') ?? '',
    }),
  });
}

function respond(state: PublicPageState, locale: Locale, path: string): Response {
  const nonce = randomBytes(16).toString('base64');
  const html = renderPublicPassport({ state, t: translator(locale), locale, nonce, action: path, now: new Date() });
  return new Response(html, { status: publicPageStatus(state), headers: publicPageHeaders(nonce) });
}

/** Maps an API failure to the page to show (the preview again, with the reason, when it can be retried). */
function failure(error: unknown, locale: Locale, preview: LinkPreview | null): PublicPageState {
  const t = translator(locale);
  if (error instanceof ApiError) {
    if (error.code === 'not_found') return { kind: 'gone', reason: 'not_found' };
    if (error.code === 'link_expired') return { kind: 'gone', reason: 'expired', preview: preview ?? undefined };
    if (error.code === 'link_revoked') return { kind: 'gone', reason: 'revoked', preview: preview ?? undefined };
    if (preview) {
      if (error.code === 'otp_invalid')
        return { kind: 'preview', preview, error: error.details.reason === 'code_wrong' ? t('passport.public.codeWrong', { n: Number(error.details.attemptsLeft ?? 0) }) : t('passport.public.codeRequired') };
      if (error.code === 'rate_limited')
        return {
          kind: 'preview',
          preview,
          error: error.details.reason === 'code_locked' ? t('passport.public.codeLocked', { minutes: Math.max(1, Math.ceil(Number(error.details.retryAfterSeconds ?? 60) / 60)) }) : t('passport.public.rateLimited'),
        };
    }
    if (error.code === 'rate_limited') return { kind: 'error', message: t('passport.public.rateLimited') };
  }
  return { kind: 'error', message: t('passport.public.error') };
}

function previewState(preview: LinkPreview): PublicPageState {
  if (preview.status === 'expired') return { kind: 'gone', reason: 'expired', preview };
  if (preview.status === 'revoked') return { kind: 'gone', reason: 'revoked', preview };
  return { kind: 'preview', preview };
}

export async function GET(request: NextRequest, { params }: Params): Promise<Response> {
  const { token } = await params;
  const locale = negotiateLocale(request.headers.get('accept-language'));
  const path = `/p/${token}`;
  if (!TOKEN.test(token)) return respond({ kind: 'gone', reason: 'not_found' }, locale, path);
  try {
    const preview = await unwrap(apiFor(request, locale).GET('/public/passport/{token}', { params: { path: { token } } }));
    return respond(previewState(preview), locale, path);
  } catch (error) {
    return respond(failure(error, locale, null), locale, path);
  }
}

export async function POST(request: NextRequest, { params }: Params): Promise<Response> {
  const { token } = await params;
  let locale = negotiateLocale(request.headers.get('accept-language'));
  const path = `/p/${token}`;
  if (!TOKEN.test(token)) return respond({ kind: 'gone', reason: 'not_found' }, locale, path);
  let code: string | null = null;
  try {
    const form = await request.formData();
    const chosen = form.get('locale');
    if (typeof chosen === 'string' && isLocale(chosen)) locale = chosen;
    const typed = form.get('code');
    code = typeof typed === 'string' && typed.trim() ? typed.trim().slice(0, 40) : null;
  } catch {
    // Not a form post: open without a code (a protected link asks for it).
  }
  const api = apiFor(request, locale);
  try {
    const out = await unwrap(api.POST('/public/passport/{token}/open', { params: { path: { token } }, body: { code, locale } }));
    return respond({ kind: 'passport', preview: out.preview, passport: out.passport }, locale, path);
  } catch (error) {
    // The preview carries no health data; it lets the visitor try again with the right code.
    let preview: LinkPreview | null = null;
    if (error instanceof ApiError && (error.code === 'otp_invalid' || error.code === 'rate_limited' || error.code === 'link_expired' || error.code === 'link_revoked')) {
      preview = await unwrap(api.GET('/public/passport/{token}', { params: { path: { token } } })).catch(() => null);
    }
    return respond(failure(error, locale, preview), locale, path);
  }
}
