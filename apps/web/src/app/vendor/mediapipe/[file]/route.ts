import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import {
  expectedVersionToken,
  FACE_LANDMARKER_SHA256,
  isVendorFile,
  VENDOR_FILES,
  type VendorFile,
} from '@/features/camera/mediapipeAssets';
import { vendorSourceCandidates } from '@/features/camera/vendorPaths';

/**
 * Self-hosted MediaPipe runtime and model (nothing is fetched from Google's CDNs): the WebAssembly loader and binary
 * from `@mediapipe/tasks-vision`, and the Face Landmarker bundle the face engine ships. Only the allow-listed names
 * are served, with a strong ETag (SHA-256) and, for versioned URLs, a year-long immutable cache.
 *
 * The locations (features/camera/vendorPaths.ts) are static `path.join(process.cwd(), …)` expressions that Next's
 * output tracing follows, so the files are copied into `.next/standalone`.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface FileInfo {
  readonly path: string;
  readonly size: number;
  readonly etag: string;
}

const infos = new Map<VendorFile, Promise<FileInfo>>();

/** Hashes each file once per process; the model must match its pinned SHA-256 or it is never served. */
function fileInfo(file: VendorFile): Promise<FileInfo> {
  let info = infos.get(file);
  if (!info) {
    info = (async () => {
      let found: { path: string; bytes: Buffer } | null = null;
      for (const candidate of vendorSourceCandidates(file)) {
        try {
          found = { path: candidate, bytes: await readFile(candidate) };
          break;
        } catch {
          // Try the next location.
        }
      }
      if (!found) throw new Error(`${file} is missing from the server bundle`);
      const { path: p, bytes } = found;
      const st = await stat(p);
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (file === 'face_landmarker.task' && sha !== FACE_LANDMARKER_SHA256) {
        throw new Error('face_landmarker.task does not match its pinned SHA-256');
      }
      return { path: p, size: st.size, etag: `"${sha}"` };
    })();
    info.catch(() => infos.delete(file));
    infos.set(file, info);
  }
  return info;
}

function headersFor(file: VendorFile, info: FileInfo, versioned: boolean): Headers {
  return new Headers({
    'Content-Type': VENDOR_FILES[file].contentType,
    'Content-Length': String(info.size),
    ETag: info.etag,
    'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
}

async function serve(
  request: Request,
  params: Promise<{ file: string }>,
  withBody: boolean,
): Promise<Response> {
  const { file } = await params;
  if (!isVendorFile(file)) return new Response('Not found', { status: 404 });
  let info: FileInfo;
  try {
    info = await fileInfo(file);
  } catch (error) {
    console.error('vendor/mediapipe: cannot serve', file, error);
    return new Response('Unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const versioned = new URL(request.url).searchParams.get('v') === expectedVersionToken(file);
  const headers = headersFor(file, info, versioned);
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim().replace(/^W\//, '') === info.etag)) {
    headers.delete('Content-Length');
    return new Response(null, { status: 304, headers });
  }
  if (!withBody) return new Response(null, { status: 200, headers });
  const body = Readable.toWeb(createReadStream(info.path)) as ReadableStream<Uint8Array>;
  return new Response(body, { status: 200, headers });
}

export function GET(request: Request, ctx: { params: Promise<{ file: string }> }): Promise<Response> {
  return serve(request, ctx.params, true);
}

export function HEAD(request: Request, ctx: { params: Promise<{ file: string }> }): Promise<Response> {
  return serve(request, ctx.params, false);
}
