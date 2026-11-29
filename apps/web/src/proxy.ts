import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC = ['/entrar', '/redefinir-senha', '/convite', '/p/', '/dev/'];

/** Fast gate before rendering: signed-out visitors go to the sign-in page. The API validates every session. */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`) || pathname === p.replace(/\/$/, ''))) {
    return NextResponse.next();
  }
  const hasSession = request.cookies.has('__Host-af_session') || request.cookies.has('af_session');
  if (!hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = '/entrar';
    url.search = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname + request.nextUrl.search)}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!v1/|_next/|favicon|icon|logo|robots).*)'],
};
