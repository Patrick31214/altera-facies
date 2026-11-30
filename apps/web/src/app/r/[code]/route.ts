import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';

const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';
const VISITOR = 'af_vid';
const REF = 'af_ref';

/**
 * Build 4 — a partner's referral link (/r/{code}). Records the click through the API (keyed hashes
 * only, no third-party trackers), keeps the code in a first-party cookie for the checkout, and
 * sends the visitor to the link's landing page on the public site with the code and UTM tags.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const site = (process.env.PUBLIC_SITE_URL ?? request.nextUrl.origin).replace(/\/+$/, '');
  const visitor = request.cookies.get(VISITOR)?.value ?? randomUUID();
  let target = `${site}/`;
  let resolved: string | null = null;
  if (/^[A-Za-z0-9_-]{3,80}$/.test(code)) {
    try {
      const res = await fetch(`${API}/v1/public/r/${encodeURIComponent(code)}/click`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': request.headers.get('user-agent') ?? '',
          'x-forwarded-for': request.headers.get('x-forwarded-for') ?? '',
          'accept-language': request.headers.get('accept-language') ?? 'pt-BR',
        },
        body: JSON.stringify({ visitorId: /^[0-9a-f-]{36}$/i.test(visitor) ? visitor : undefined, referrer: request.headers.get('referer') ?? undefined }),
        cache: 'no-store',
      });
      if (res.ok) {
        const link = (await res.json()) as { code: string; landingPath: string; utm: { source: string | null; medium: string | null; campaign: string | null } };
        const url = new URL(`${site}${link.landingPath}`);
        url.searchParams.set('ref', link.code);
        if (link.utm.source) url.searchParams.set('utm_source', link.utm.source);
        if (link.utm.medium) url.searchParams.set('utm_medium', link.utm.medium);
        if (link.utm.campaign) url.searchParams.set('utm_campaign', link.utm.campaign);
        target = url.toString();
        resolved = link.code;
      }
    } catch {
      // The API is unreachable: the visitor still reaches the site.
    }
  }
  const response = NextResponse.redirect(target, 302);
  const secure = request.nextUrl.protocol === 'https:';
  response.cookies.set(VISITOR, visitor, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 400 * 86_400 });
  if (resolved) response.cookies.set(REF, resolved, { httpOnly: false, sameSite: 'lax', secure, path: '/', maxAge: 90 * 86_400 });
  response.headers.set('cache-control', 'no-store');
  return response;
}
