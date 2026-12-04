import { NextResponse, type NextRequest } from 'next/server';
import { isPublicPath } from './lib/public-paths';

/**
 * Fast gate before rendering: visitors without a portal session go to the sign-in page (and
 * come back to where they were). The API validates every session on every request.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const forward = new Headers(request.headers);
  // Lets server components know the current path (sign-in return address).
  forward.set('x-af-pathname', pathname + search);
  if (isPublicPath(pathname)) return NextResponse.next({ request: { headers: forward } });
  const hasSession = request.cookies.has('__Host-af_portal') || request.cookies.has('af_portal');
  if (!hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = '/entrar';
    url.search = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next({ request: { headers: forward } });
}

export const config = {
  matcher: ['/((?!v1/|_next/|favicon|icon|logo|robots|sw\\.js|manifest\\.webmanifest|pwa/).*)'],
};
