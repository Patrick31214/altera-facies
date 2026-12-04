import { describe, expect, it } from 'vitest';
import { evolutionFromDisplacement } from './evolution';
import { NO_REGION } from './regions';
import { displaceAlongNormals, regionFalloff, simulateVolumes, solveLinear } from './simulation';
import { gridMesh, regionMapOf, sphereMesh } from './test/helpers';

describe('illustrative volume simulation', () => {
  const sphere = sphereMesh(40, 60, 0.1);
  const regions = regionMapOf(sphere, ['upper_lip', 'lower_lip', 'chin', 'empty'], (x, y, z) => {
    if (z < 0.05) return NO_REGION;
    if (y > 0.02) return 0;
    if (y > -0.02) return 1;
    return Math.abs(x) < 0.05 ? 2 : NO_REGION;
  });

  it('delivers exactly the requested volume per region, adjacent regions included', () => {
    const result = simulateVolumes(sphere, regions, [
      { regionId: 'upper_lip', volumeMl: 0.4 },
      { regionId: 'lower_lip', volumeMl: 0.6 },
      { regionId: 'chin', volumeMl: -0.3 },
    ]);
    const byId = Object.fromEntries(result.regions.map((r) => [r.regionId, r]));
    expect(byId.upper_lip!.achievedMl).toBeCloseTo(0.4, 6);
    expect(byId.lower_lip!.achievedMl).toBeCloseTo(0.6, 6);
    expect(byId.chin!.achievedMl).toBeCloseTo(-0.3, 6);
    expect(result.regions.every((r) => r.available)).toBe(true);
    // The Beauty Evolution measurement of the result agrees.
    const measured = evolutionFromDisplacement(sphere, result.displacementMm, regions);
    expect(measured.regions[0]!.volumeMl).toBeCloseTo(0.4, 6);
    expect(result.maxAbsMm).toBeGreaterThan(0);
    // Nothing moves outside the treated regions.
    for (let v = 0; v < sphere.vertexCount; v++) {
      if (regions.vertexRegion[v] === NO_REGION) expect(result.displacementMm[v]).toBe(0);
    }
  });

  it('merges repeated targets, reports unknown or empty regions as unavailable, and ignores zero requests', () => {
    const result = simulateVolumes(sphere, regions, [
      { regionId: 'upper_lip', volumeMl: 0.2 },
      { regionId: 'upper_lip', volumeMl: 0.1 },
      { regionId: 'temple_left', volumeMl: 0.5 },
      { regionId: 'empty', volumeMl: 0.5 },
      { regionId: 'chin', volumeMl: 0 },
    ]);
    const byId = Object.fromEntries(result.regions.map((r) => [r.regionId, r]));
    expect(byId.upper_lip!.requestedMl).toBeCloseTo(0.3);
    expect(byId.upper_lip!.achievedMl).toBeCloseTo(0.3, 6);
    expect(byId.temple_left).toMatchObject({ available: false, achievedMl: 0 });
    expect(byId.empty).toMatchObject({ available: false, achievedMl: 0 });
    expect(byId.chin).toMatchObject({ available: true, achievedMl: 0 });
    expect(simulateVolumes(sphere, regions, []).maxAbsMm).toBe(0);
  });

  it('keeps missing vertices NaN and rejects bad input', () => {
    const grid = gridMesh(6, 0.06);
    const holed = { ...grid, present: grid.present.map((p, i) => (i === 0 ? 0 : p)) };
    const map = regionMapOf(grid, ['all'], () => 0);
    const result = simulateVolumes(holed, map, [{ regionId: 'all', volumeMl: 0.1 }]);
    expect(Number.isNaN(result.displacementMm[0])).toBe(true);
    expect(() => simulateVolumes(grid, { ...map, vertexRegion: new Uint8Array(2) }, [])).toThrow(RangeError);
    expect(() => simulateVolumes(grid, map, [{ regionId: 'all', volumeMl: Number.NaN }])).toThrow(RangeError);
    expect(() => regionFalloff(grid, map, 0, 0)).toThrow(RangeError);
  });

  it('leaves flat regions with no measurable area unsimulated', () => {
    // All vertices collapsed: area 0, so the profile carries no volume.
    const grid = gridMesh(4, 0.04);
    const collapsed = { ...grid, positions: new Float32Array(grid.positions.length) };
    const map = regionMapOf(grid, ['all'], () => 0);
    const result = simulateVolumes(collapsed, map, [{ regionId: 'all', volumeMl: 0.1 }]);
    expect(result.regions[0]).toMatchObject({ available: false });
    expect(result.maxAbsMm).toBe(0);
  });

  it('fades the bump towards the region border', () => {
    const w = regionFalloff(sphere, regions, 0, 3);
    let max = 0;
    let borderMax = 0;
    for (let v = 0; v < sphere.vertexCount; v++) max = Math.max(max, w[v]!);
    // A whole-mesh region has no border: everything is at full height.
    const all = regionMapOf(sphere, ['all'], () => 0);
    expect(regionFalloff(sphere, all, 0).every((x) => x === 1)).toBe(true);
    for (let v = 0; v < sphere.vertexCount; v++) {
      if (regions.vertexRegion[v] === 0 && w[v]! < 1) borderMax = Math.max(borderMax, w[v]!);
    }
    expect(max).toBe(1);
    expect(borderMax).toBeLessThan(1);
  });

  it('displaces positions along the normals', () => {
    const grid = gridMesh(2, 0.02);
    const d = new Float32Array(grid.vertexCount).fill(2);
    d[0] = Number.NaN;
    const moved = displaceAlongNormals(grid, d);
    expect(moved[2]).toBe(0);
    expect(moved[5]).toBeCloseTo(0.002);
    expect(() => displaceAlongNormals(grid, new Float32Array(1))).toThrow(RangeError);
    expect(() => displaceAlongNormals(grid, d, new Float32Array(1))).toThrow(RangeError);
  });

  it('solves small linear systems and detects singular ones', () => {
    const x = solveLinear([Float64Array.of(0, 2), Float64Array.of(3, 1)], Float64Array.of(4, 5));
    expect([...x!].map((v) => +v.toFixed(9))).toEqual([1, 2]);
    expect(solveLinear([Float64Array.of(1, 2), Float64Array.of(2, 4)], Float64Array.of(1, 2))).toBeNull();
  });
});
