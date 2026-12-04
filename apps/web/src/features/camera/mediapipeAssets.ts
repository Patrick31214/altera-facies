/**
 * The self-hosted MediaPipe files (nothing is fetched from Google's CDNs). Served by
 * `app/vendor/mediapipe/[file]/route.ts` from `node_modules/@mediapipe/tasks-vision/wasm/*` and from the face
 * engine's model bundle. Shared by the route handler (allow-list) and the browser loader (URLs).
 */

/** Must equal the exact `@mediapipe/tasks-vision` version in apps/web/package.json (a unit test checks it). */
export const MEDIAPIPE_VERSION = '1.3.0';

/** SHA-256 of `face_landmarker.task` (Apache-2.0), pinned like in the face engine; verified on both sides. */
export const FACE_LANDMARKER_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';

export const VENDOR_FILES = {
  'vision_wasm_internal.js': { contentType: 'text/javascript; charset=utf-8', source: 'package' },
  'vision_wasm_internal.wasm': { contentType: 'application/wasm', source: 'package' },
  'face_landmarker.task': { contentType: 'application/octet-stream', source: 'model' },
} as const satisfies Record<string, { contentType: string; source: 'package' | 'model' }>;

export type VendorFile = keyof typeof VENDOR_FILES;

export function isVendorFile(name: string): name is VendorFile {
  return Object.prototype.hasOwnProperty.call(VENDOR_FILES, name);
}

/**
 * Versioned URL: the query string changes with every MediaPipe upgrade, so the year-long immutable cache can never
 * serve a loader that does not match its WebAssembly binary.
 */
export function vendorUrl(file: VendorFile): string {
  return `/vendor/mediapipe/${file}?v=${expectedVersionToken(file)}`;
}

/** The version token a request must carry to be cached as immutable. */
export function expectedVersionToken(file: VendorFile): string {
  return file === 'face_landmarker.task' ? FACE_LANDMARKER_SHA256.slice(0, 16) : MEDIAPIPE_VERSION;
}
