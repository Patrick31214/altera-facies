import { describe, expect, it } from 'vitest';
import { AnchorsFileError, parseAnchorsFile } from './engineAnchors';

const anchor = {
  id: 'temporal_superficial_1',
  layer: 'arteries',
  structure: 'superficial_temporal_artery',
  label: { 'pt-BR': 'A. temporal superficial', en: 'Superficial temporal artery' },
  technique: 'supraperiosteal',
  riskLevel: 'high',
  position: [0.06, 0.05, 0.01],
  surfacePoint: [0.065, 0.05, 0.012],
  depthMm: 4.2,
};

describe('anchors.json', () => {
  it('parses the engine output', () => {
    const file = parseAnchorsFile({
      estimated: true,
      labelKey: 'label.anatomy_estimated',
      anchors: [anchor],
    });
    expect(file.estimated).toBe(true);
    expect(file.anchors[0]).toMatchObject({
      id: anchor.id,
      riskLevel: 'high',
      technique: 'supraperiosteal',
      depthMm: 4.2,
    });
    expect(file.anchors[0]!.surfacePoint).toEqual([0.065, 0.05, 0.012]);
  });

  it('normalises optional fields and keeps the estimated flag unless explicitly false', () => {
    const file = parseAnchorsFile({ anchors: [{ ...anchor, technique: '', riskLevel: 'extreme' }] });
    expect(file.estimated).toBe(true);
    expect(file.anchors[0]!.technique).toBeNull();
    expect(file.anchors[0]!.riskLevel).toBeNull();
    const plain = parseAnchorsFile({
      estimated: false,
      anchors: [{ ...anchor, technique: undefined, riskLevel: undefined }],
    });
    expect(plain.estimated).toBe(false);
  });

  it('rejects malformed files', () => {
    const bad: unknown[] = [
      null,
      { anchors: {} },
      { anchors: [1] },
      { anchors: [{ ...anchor, id: '' }] },
      { anchors: [{ ...anchor, layer: 3 }] },
      { anchors: [{ ...anchor, label: { en: 'x' } }] },
      { anchors: [{ ...anchor, label: null }] },
      { anchors: [{ ...anchor, depthMm: -1 }] },
      { anchors: [{ ...anchor, depthMm: '1' }] },
      { anchors: [{ ...anchor, position: [0, 0] }] },
      { anchors: [{ ...anchor, surfacePoint: [0, 0, Number.NaN] }] },
      { anchors: [{ ...anchor, surfacePoint: 'x' }] },
    ];
    for (const doc of bad) expect(() => parseAnchorsFile(doc)).toThrow(AnchorsFileError);
  });
});
