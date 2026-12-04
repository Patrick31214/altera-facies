import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC = ['/entrar', '/redefinir-senha', '/convite', '/p/', '/dev/', /* Build 2 */ '/offline', /* Build 4: public payment page */ '/pagar/', /* Build 4: referral links */ '/r/', /* Build 3B: self-hosted MediaPipe files */ '/vendor/', /* Build 2 · marketing: unsubscribe link of marketing e-mails */ '/descadastro/', /* Build 2 · documents: the patient's signing link and the return from the ICP-Brasil PSC */ '/assinar/', '/assinatura-icp/', /* Build 2 · Beauty Plan: the patient's plan link */ '/plano/', /* Build 5B: universal links and passkeys of the iPhone/iPad app */ '/.well-known/'];

/** Fast gate before rendering: signed-out visitors go to the sign-in page. The API validates every session. */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`) || pathname === p.replace(/\/$/, ''))) {
    return NextResponse.next();
  }
  const hasSession = request.cookies.has('__Host-af_session') || request.cookies.has('af_session');
  // Lets server components know the current path (the server API client uses it to pick the space).
  const forward = new Headers(request.headers);
  forward.set('x-af-pathname', pathname);
  if (!hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = '/entrar';
    url.search = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname + request.nextUrl.search)}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next({ request: { headers: forward } });
}

export const config = {
  matcher: ['/((?!v1/|_next/|favicon|icon|logo|robots|sw\\.js|manifest\\.webmanifest|pwa/).*)'],
};
