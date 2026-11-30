import 'server-only';
import path from 'node:path';
import { type VendorFile } from './mediapipeAssets';

/**
 * Where the server finds each self-hosted MediaPipe file, in order. Every entry is a static
 * `path.join(process.cwd(), '<literal>')` so Next's output tracing copies the file into `.next/standalone`
 * (whose working directory is `apps/web`, like in development).
 *
 * - The package files: first through the workspace symlink (development), then through pnpm's real store path,
 *   which is what the standalone output contains (it does not recreate the `apps/web/node_modules` symlinks).
 *   The store directory carries the exact version; a unit test keeps it equal to MEDIAPIPE_VERSION.
 * - The model: the face engine's bundle at the repository root (the same file, pinned by SHA-256).
 */
export function vendorSourceCandidates(file: VendorFile): string[] {
  switch (file) {
    case 'vision_wasm_internal.js':
      return [
        path.join(process.cwd(), 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js'),
        path.join(
          process.cwd(),
          '../../node_modules/.pnpm/@mediapipe+tasks-vision@1.2.3/node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js',
        ),
      ];
    case 'vision_wasm_internal.wasm':
      return [
        path.join(process.cwd(), 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm'),
        path.join(
          process.cwd(),
          '../../node_modules/.pnpm/@mediapipe+tasks-vision@1.2.3/node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm',
        ),
      ];
    case 'face_landmarker.task':
      return [
        path.join(
          process.cwd(),
          '../../services/face-engine/src/face_engine/data/mediapipe/face_landmarker.task',
        ),
      ];
  }
}
