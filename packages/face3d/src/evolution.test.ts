import { describe, expect, it } from 'vitest';
import { applyRigid, quaternionToMatrix } from './align';
import { beautyEvolution, evolutionFromDisplacement, normalDisplacementMm } from './evolution';
import { withPositions } from './mesh';
import { NO_REGION } from './regions';
import { gridMesh, regionMapOf, sphereMesh } from './test/helpers';

describe('Beauty Evolution', () => {
  it('measures a uniform lift of a flat patch exactly', () => {
    const grid = gridMesh(10, 0.1); // 100 cm²
    const lifted = grid.positions.map((v, i) => (i % 3 === 2 ? v + 0.001 : v)); // +1 mm
    const d = normalDisplacementMm(grid, lifted);
    expect(d.every((x) => Math.abs(x - 1) < 1e-4)).toBe(true);
    const regions = regionMapOf(grid, ['left', 'right', 'empty'], (x) => (x < 0 ? 0 : x > 0 ? 1 : NO_REGION));
    const result = evolutionFromDisplacement(grid, d, regions);
    // 100 cm² × 1 mm = 10 000 mm³ = 10 ml.
    expect(result.totalVolumeMl).toBeCloseTo(10, 3);
    expect(result.totalAreaCm2).toBeCloseTo(100, 3);
    expect(result.validVertexCount).toBe(grid.vertexCount);
    const [left, right, empty] = result.regions;
    expect(left!.volumeMl + right!.volumeMl).toBeLessThanOrEqual(10.0001);
    expect(left!.volumeMl).toBeCloseTo(right!.volumeMl, 4);
    expect(left!.meanMm).toBeCloseTo(1, 4);
    expect(left!.peakMm).toBeCloseTo(1, 4);
    expect(left!.areaCm2).toBeGreaterThan(40);
    // A region with no vertex reports nulls, never zeros.
    expect(empty).toMatchObject({
      vertexCount: 0,
      volumeMl: 0,
      meanMm: null,
      minMm: null,
      maxMm: null,
      peakMm: null,
    });
  });

  it('reports signed peaks and skips missing vertices', () => {
    const grid = gridMesh(4, 0.04);
    const d = new Float32Array(grid.vertexCount).fill(0.5);
    d[0] = -2;
    d[1] = Number.NaN;
    const regions = regionMapOf(grid, ['all'], () => 0);
    const result = evolutionFromDisplacement(grid, d, regions);
    expect(result.validVertexCount).toBe(grid.vertexCount - 1);
    expect(result.regions[0]).toMatchObject({ minMm: -2, maxMm: 0.5, peakMm: -2 });
    // Without regions only totals are given.
    expect(evolutionFromDisplacement(grid, d).regions).toEqual([]);
  });

  it('validates sizes', () => {
    const grid = gridMesh(2);
    expect(() => normalDisplacementMm(grid, new Float32Array(3))).toThrow(RangeError);
    expect(() => evolutionFromDisplacement(grid, new Float32Array(2))).toThrow(RangeError);
    const wrong = { ids: ['a'], regions: [], vertexRegion: new Uint8Array(2) };
    expect(() => evolutionFromDisplacement(grid, new Float32Array(grid.vertexCount), wrong)).toThrow(
      RangeError,
    );
  });

  it('marks vertices without a normal or not in the file as unknown', () => {
    const grid = gridMesh(2);
    const holed = { ...grid, present: grid.present.map((p, i) => (i === 4 ? 0 : p)) };
    const d = normalDisplacementMm(holed, grid.positions);
    expect(Number.isNaN(d[4])).toBe(true);
    const flat = { ...grid, normals: new Float32Array(grid.normals.length) };
    expect(normalDisplacementMm(flat, grid.positions).every(Number.isNaN)).toBe(true);
  });

  it('aligns on stable regions before measuring a treated region', () => {
    const sphere = sphereMesh(32, 48, 0.1);
    const regions = regionMapOf(sphere, ['forehead', 'nose', 'scalp_ears', 'cheek_left'], (x, y, z) =>
      z > 0.06 && x < -0.03 ? 3 : y > 0.05 ? 0 : y < -0.05 ? 2 : 1,
    );
    // The later session: cheek inflated by 1 mm along the normal, then the whole head moved.
    const later = sphere.positions.slice();
    for (let v = 0; v < sphere.vertexCount; v++) {
      if (regions.vertexRegion[v] === 3)
        for (let a = 0; a < 3; a++) later[v * 3 + a] = later[v * 3 + a]! + sphere.normals[v * 3 + a]! * 0.001;
    }
    const moved = applyRigid(later, {
      rotation: quaternionToMatrix(0.995, 0.05, 0.08, 0),
      translation: Float64Array.of(0.004, -0.002, 0.01),
      rmsMm: 0,
      count: 0,
    });
    const result = beautyEvolution(sphere, withPositions(sphere, moved), { regions });
    expect(result.alignedOnRegions).toBe(true);
    const cheek = result.regions.find((r) => r.id === 'cheek_left')!;
    expect(cheek.meanMm!).toBeCloseTo(1, 2);
    const forehead = result.regions.find((r) => r.id === 'forehead')!;
    expect(Math.abs(forehead.meanMm!)).toBeLessThan(0.01);
    // A positive volume shows up in the cheek, close to its area × 1 mm.
    expect(cheek.volumeMl).toBeGreaterThan(0);
  });

  it('falls back to whole-head alignment and can skip alignment', () => {
    const sphere = sphereMesh(8, 12);
    const regions = regionMapOf(sphere, ['other'], () => 0);
    const result = beautyEvolution(sphere, sphere, { regions, alignmentRegions: ['forehead'] });
    expect(result.alignedOnRegions).toBe(false);
    expect(result.totalVolumeMl).toBeCloseTo(0, 6);
    const none = beautyEvolution(sphere, sphere, { align: false });
    expect(none.alignment.count).toBe(0);
    const noRegions = beautyEvolution(sphere, sphere);
    expect(noRegions.alignedOnRegions).toBe(false);
    expect(() => beautyEvolution(sphere, gridMesh(2))).toThrow(RangeError);
  });
});
