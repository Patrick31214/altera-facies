import { zipSync } from 'fflate';
import { canonicalFaceMesh } from '@/features/camera/mesh/canonicalFace';
import { MUSCLE_ANCHORS } from '@/features/ar-mirror/anchors';
import { webCryptoDigest, UV_LAYOUT } from '@/features/ar-mirror/pack';
import { encodePng } from '@/features/ar-mirror/png';
import { MUSCLES, packStructureId } from '@/features/ar-mirror/muscles';

/**
 * Development only: a UV diagnostic pack in the real AR pack format (like the iOS app's developer UV pattern), to
 * exercise download, SHA-256 verification, PNG decoding, the GPU path and the per-muscle highlight before a licensed
 * atlas exists. It is a checkerboard tinted by U (red) and V (green) plus one disc per muscle anchor in the id map;
 * it is not anatomy and is never offered outside /dev.
 */
export async function buildDiagnosticPackUrl(): Promise<string> {
  const size = 512;
  const rgba = new Uint8Array(size * size * 4);
  const cell = size / 16;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const u = x / (size - 1);
      const v = y / (size - 1);
      const checker = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
      const base = checker ? 0.85 : 0.55;
      const grid = x % cell === 0 || y % cell === 0;
      rgba[i] = grid ? 20 : Math.min(255, base * (0.4 + 0.6 * u) * 255);
      rgba[i + 1] = grid ? 20 : Math.min(255, base * (0.4 + 0.6 * v) * 255);
      rgba[i + 2] = grid ? 20 : base * 0.5 * 255;
      rgba[i + 3] = 150;
    }
  }
  const ids = new Uint8Array(size * size);
  const mesh = canonicalFaceMesh();
  const radius = size * 0.035;
  MUSCLES.forEach((m, k) => {
    const landmark = MUSCLE_ANCHORS[m.id];
    if (landmark === undefined) return;
    const cx = (mesh.uvs[landmark * 2] ?? 0) * size;
    const cy = (mesh.uvs[landmark * 2 + 1] ?? 0) * size;
    for (let y = Math.max(0, Math.floor(cy - radius)); y < Math.min(size, cy + radius); y++) {
      for (let x = Math.max(0, Math.floor(cx - radius)); x < Math.min(size, cx + radius); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius) ids[y * size + x] = k + 1;
      }
    }
  });
  const texture = encodePng(size, size, 4, rgba);
  const idMap = encodePng(size, size, 1, ids);
  const manifest = {
    layerId: 'muscles',
    version: 'dev-uv-diagnostic',
    uvLayout: UV_LAYOUT,
    texture: 'texture.png',
    textureSHA256: await webCryptoDigest(texture),
    licence: 'Development diagnostic pattern (no anatomy)',
    structures: MUSCLES.map((m, k) => ({
      id: packStructureId(m),
      label: { 'pt-BR': m.id, en: m.id, es: m.id },
      index: k + 1,
    })),
    idMap: 'ids.png',
    idMapSHA256: await webCryptoDigest(idMap),
  };
  const zip = zipSync({
    'pack.json': new TextEncoder().encode(JSON.stringify(manifest)),
    'texture.png': texture,
    'ids.png': idMap,
  });
  return URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
}
