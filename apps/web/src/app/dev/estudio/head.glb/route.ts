import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const dynamic = 'force-dynamic';

/**
 * Development only: serves the face engine's synthetic test head (no person) to the Studio preview at
 * /dev/estudio and to end-to-end tests. 404 in production.
 */
export async function GET(): Promise<Response> {
  if (process.env.NODE_ENV === 'production') return new Response('Not found', { status: 404 });
  const file = path.join(process.cwd(), 'e2e/fixtures/face3d/synthetic_head.glb');
  const bytes = await readFile(file);
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'model/gltf-binary',
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'no-store',
    },
  });
}
