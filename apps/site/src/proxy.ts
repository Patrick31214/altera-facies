import { NextResponse, type NextRequest } from 'next/server';
import { negotiateSiteLocale } from './lib/locale';

/**
 * Every page gets a strict Content-Security-Policy with a per-request nonce (Next applies it to its
 * own scripts): no third-party scripts, no inline scripts without the nonce, no framing. "/" goes
 * to the visitor's language.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === '/') {
    const url = request.nextUrl.clone();
    url.pathname = `/${negotiateSiteLocale(request.headers.get('accept-language'))}`;
    return NextResponse.redirect(url, 307);
  }
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === 'development';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'self' https:",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    ...(dev ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  return response;
}

export const config = {
  matcher: ['/((?!v1/|_next/static|_next/image|favicon|icon|apple-icon|logo|robots.txt|sitemap.xml|manifest.webmanifest).*)'],
};
