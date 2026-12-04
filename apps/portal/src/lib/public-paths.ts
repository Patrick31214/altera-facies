/** Pages anyone can open: sign-in, the clinic's invitation link, the offline page and shared Passport links (/p/<token>). */
export const PUBLIC_PATHS = ['/entrar', '/convite', '/offline', '/p', /* Build 6A: container liveness and readiness */ '/health', '/ready'] as const;

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
