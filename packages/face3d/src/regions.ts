import type { LocalizedLabel } from './types';

/**
 * Face regions of the engine's `regions.json` + `regions.u8`:
 * `{"version": 1, "regions": [{"id", "label": {"pt-BR", "en", "es"}}], "vertexRegion": "regions.u8"}` and one
 * uint8 region index per model vertex (255 = no region).
 */

export const NO_REGION = 255;

export interface RegionInfo {
  readonly id: string;
  readonly label: LocalizedLabel;
}

export interface RegionMap {
  readonly regions: readonly RegionInfo[];
  /** Region ids in index order. */
  readonly ids: readonly string[];
  /** One region index per model vertex; NO_REGION when none. */
  readonly vertexRegion: Uint8Array;
}

export class RegionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegionsError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates `regions.json` (already parsed) and its `regions.u8` against the head's vertex count. */
export function parseRegions(
  document: unknown,
  vertexRegion: ArrayBuffer | ArrayBufferView,
  vertexCount: number,
): RegionMap {
  if (!isRecord(document) || document.version !== 1)
    throw new RegionsError('regions.json must have version 1');
  const list = document.regions;
  if (!Array.isArray(list)) throw new RegionsError('regions must be an array');
  if (list.length >= NO_REGION) throw new RegionsError('at most 254 regions are supported');
  const regions: RegionInfo[] = [];
  const seen = new Set<string>();
  for (const entry of list as unknown[]) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id === '') {
      throw new RegionsError('every region needs a non-empty string id');
    }
    if (seen.has(entry.id)) throw new RegionsError(`duplicate region id ${entry.id}`);
    seen.add(entry.id);
    const label = entry.label;
    if (!isRecord(label) || typeof label['pt-BR'] !== 'string') {
      throw new RegionsError(`region ${entry.id} needs a pt-BR label`);
    }
    const clean: Record<string, string> = { 'pt-BR': label['pt-BR'] };
    for (const locale of ['en', 'es'] as const) {
      if (typeof label[locale] === 'string') clean[locale] = label[locale];
    }
    regions.push({ id: entry.id, label: clean as LocalizedLabel });
  }
  const bytes = ArrayBuffer.isView(vertexRegion)
    ? new Uint8Array(vertexRegion.buffer, vertexRegion.byteOffset, vertexRegion.byteLength)
    : new Uint8Array(vertexRegion);
  if (bytes.length !== vertexCount) {
    throw new RegionsError(`regions.u8 holds ${bytes.length} entries for ${vertexCount} vertices`);
  }
  for (let v = 0; v < bytes.length; v++) {
    const r = bytes[v]!;
    if (r !== NO_REGION && r >= regions.length) throw new RegionsError(`vertex ${v} has unknown region ${r}`);
  }
  return { regions, ids: regions.map((r) => r.id), vertexRegion: Uint8Array.from(bytes) };
}

/** Index of a region id, or −1. */
export function regionIndex(map: RegionMap, id: string): number {
  return map.ids.indexOf(id);
}

/** Model vertices of one region. */
export function regionVertices(map: RegionMap, index: number): Uint32Array {
  const out: number[] = [];
  for (let v = 0; v < map.vertexRegion.length; v++) if (map.vertexRegion[v] === index) out.push(v);
  return Uint32Array.from(out);
}

/** The label in the requested locale, falling back to pt-BR. */
export function localizedLabel(label: LocalizedLabel, locale: string): string {
  const value = (label as Record<string, string | undefined>)[locale];
  return value ?? label['pt-BR'];
}
