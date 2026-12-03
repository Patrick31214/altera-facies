/** Pages anyone can open: sign-in, the clinic's invitation link and the offline page. */
export const PUBLIC_PATHS = ['/entrar', '/convite', '/offline'] as const;

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
