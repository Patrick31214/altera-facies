/** Build 6A · readiness of the pre-marketing site: it can reach the API it renders from (internal network only). */
export const dynamic = 'force-dynamic';

const API = (process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');

export async function GET(): Promise<Response> {
  const headers = { 'cache-control': 'no-store' };
  try {
    const res = await fetch(`${API}/health`, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (res.ok) return Response.json({ status: 'ready' }, { headers });
  } catch {
    // Unreachable: reported below.
  }
  return Response.json({ status: 'unavailable', dependency: 'api' }, { status: 503, headers });
}
