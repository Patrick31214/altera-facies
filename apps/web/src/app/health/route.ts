/** Build 6A · liveness of the clinic web app: the process answers (container checks and the deploy's smoke tests). */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
}
