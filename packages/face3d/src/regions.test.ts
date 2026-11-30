import { describe, expect, it } from 'vitest';
import {
  localizedLabel,
  NO_REGION,
  parseRegions,
  regionIndex,
  regionVertices,
  RegionsError,
} from './regions';

const doc = {
  version: 1,
  regions: [
    { id: 'forehead', label: { 'pt-BR': 'Testa', en: 'Forehead', es: 'Frente', fr: 'ignored' } },
    { id: 'chin', label: { 'pt-BR': 'Mento' } },
  ],
  vertexRegion: 'regions.u8',
};

describe('regions', () => {
  it('parses a valid map', () => {
    const map = parseRegions(doc, Uint8Array.from([0, 1, NO_REGION, 0]), 4);
    expect(map.ids).toEqual(['forehead', 'chin']);
    expect(map.regions[0]!.label).toEqual({ 'pt-BR': 'Testa', en: 'Forehead', es: 'Frente' });
    expect(regionIndex(map, 'chin')).toBe(1);
    expect(regionIndex(map, 'nose')).toBe(-1);
    expect([...regionVertices(map, 0)]).toEqual([0, 3]);
    expect(localizedLabel(map.regions[0]!.label, 'en')).toBe('Forehead');
    expect(localizedLabel(map.regions[1]!.label, 'es')).toBe('Mento');
  });

  it('accepts ArrayBuffer and DataView sources and copies them', () => {
    const bytes = Uint8Array.from([1, 0]);
    const fromBuffer = parseRegions(doc, bytes.buffer, 2);
    const fromView = parseRegions(doc, new DataView(bytes.buffer), 2);
    bytes[0] = 0;
    expect(fromBuffer.vertexRegion[0]).toBe(1);
    expect(fromView.vertexRegion[0]).toBe(1);
  });

  it('rejects invalid documents', () => {
    const bad: [unknown, Uint8Array, number][] = [
      [null, new Uint8Array(1), 1],
      [{ ...doc, version: 2 }, new Uint8Array(1), 1],
      [{ ...doc, regions: {} }, new Uint8Array(1), 1],
      [
        {
          ...doc,
          regions: Array.from({ length: 255 }, (_, i) => ({ id: `r${i}`, label: { 'pt-BR': 'x' } })),
        },
        new Uint8Array(1),
        1,
      ],
      [{ ...doc, regions: [{ id: '', label: { 'pt-BR': 'x' } }] }, new Uint8Array(1), 1],
      [{ ...doc, regions: ['forehead'] }, new Uint8Array(1), 1],
      [{ ...doc, regions: [doc.regions[0], doc.regions[0]] }, new Uint8Array(1), 1],
      [{ ...doc, regions: [{ id: 'x', label: { en: 'X' } }] }, new Uint8Array(1), 1],
      [{ ...doc, regions: [{ id: 'x' }] }, new Uint8Array(1), 1],
      [doc, new Uint8Array(3), 2],
      [doc, Uint8Array.from([2]), 1],
    ];
    for (const [d, bytes, count] of bad) expect(() => parseRegions(d, bytes, count)).toThrow(RegionsError);
  });
});
