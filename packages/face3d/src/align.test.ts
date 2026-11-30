import { describe, expect, it } from 'vitest';
import {
  applyRigid,
  IDENTITY_TRANSFORM,
  largestEigenvector4,
  quaternionToMatrix,
  rigidAlign,
  verticesInRegions,
} from './align';
import { readHeadGlb } from './glb';
import { readFixture, regionMapOf, sphereMesh } from './test/helpers';

function transformOf(axis: [number, number, number], angle: number, t: [number, number, number]) {
  const len = Math.hypot(...axis);
  const s = Math.sin(angle / 2) / len;
  return {
    rotation: quaternionToMatrix(Math.cos(angle / 2), axis[0] * s, axis[1] * s, axis[2] * s),
    translation: Float64Array.from(t),
    rmsMm: 0,
    count: 0,
  };
}

describe('rigid alignment', () => {
  it('recovers a known rotation and translation of the fixture head', async () => {
    const { mesh } = await readHeadGlb(readFixture());
    const truth = transformOf([0.2, 1, 0.1], 0.35, [0.01, -0.02, 0.005]);
    const moved = applyRigid(mesh.positions, truth);
    const fit = rigidAlign(mesh.positions, moved);
    expect(fit.count).toBe(mesh.vertexCount);
    expect(fit.rmsMm).toBeLessThan(1e-3);
    for (let i = 0; i < 9; i++) expect(fit.rotation[i]).toBeCloseTo(truth.rotation[i]!, 5);
    for (let i = 0; i < 3; i++) expect(fit.translation[i]).toBeCloseTo(truth.translation[i]!, 6);
  });

  it('aligns on chosen vertices only, ignoring changed regions', () => {
    const sphere = sphereMesh(16, 24, 0.1);
    const truth = transformOf([0, 0, 1], 0.2, [0.003, 0, 0]);
    const moved = applyRigid(sphere.positions, truth);
    // Inflate the front (z > 0.05) of the moved head: a "treated" region.
    for (let v = 0; v < sphere.vertexCount; v++) {
      if (sphere.positions[v * 3 + 2]! > 0.05)
        for (let a = 0; a < 3; a++) moved[v * 3 + a] = moved[v * 3 + a]! * 1.05;
    }
    const regions = regionMapOf(sphere, ['front', 'back'], (_x, _y, z) => (z > 0.04 ? 0 : 1));
    const stable = verticesInRegions(regions, ['back', 'unknown']);
    const fit = rigidAlign(sphere.positions, moved, { vertices: stable });
    for (let i = 0; i < 9; i++) expect(fit.rotation[i]).toBeCloseTo(truth.rotation[i]!, 5);
    const naive = rigidAlign(sphere.positions, moved);
    expect(naive.rmsMm).toBeGreaterThan(fit.rmsMm);
  });

  it('uses weights and skips missing vertices', () => {
    const sphere = sphereMesh(8, 12, 0.1);
    const target = applyRigid(sphere.positions, transformOf([1, 0, 0], 0.1, [0, 0.01, 0]));
    target[0] = Number.NaN;
    const weights = new Float32Array(sphere.vertexCount).fill(1);
    weights[1] = 0;
    const fit = rigidAlign(sphere.positions, target, { weights });
    expect(fit.count).toBe(sphere.vertexCount - 2);
    expect(fit.rmsMm).toBeLessThan(1e-3);
  });

  it('rejects unusable input', () => {
    const a = new Float32Array(9);
    expect(() => rigidAlign(a, new Float32Array(6))).toThrow(RangeError);
    expect(() => rigidAlign(new Float32Array(4), new Float32Array(4))).toThrow(RangeError);
    expect(() => rigidAlign(a, a, { vertices: [0, 1] })).toThrow(/at least 3/);
    expect(() => rigidAlign(a, a, { vertices: [0, 1, 7] })).toThrow(/out of range/);
  });

  it('keeps identity for identical heads and degenerate covariance', () => {
    const sphere = sphereMesh(6, 8);
    const fit = rigidAlign(sphere.positions, sphere.positions);
    for (let i = 0; i < 9; i++) expect(fit.rotation[i]).toBeCloseTo(IDENTITY_TRANSFORM.rotation[i]!, 9);
    // Three identical points: zero covariance, still a valid rotation.
    const same = new Float32Array(9).fill(0.5);
    const degenerate = rigidAlign(same, same);
    expect(degenerate.rmsMm).toBeCloseTo(0);
  });

  it('applies transforms into a given buffer', () => {
    const out = new Float32Array(3);
    applyRigid(Float32Array.from([1, 2, 3]), IDENTITY_TRANSFORM, out);
    expect([...out]).toEqual([1, 2, 3]);
    expect(() => applyRigid(Float32Array.from([1, 2, 3]), IDENTITY_TRANSFORM, new Float32Array(6))).toThrow(
      RangeError,
    );
  });

  it('finds the dominant eigenvector of a symmetric matrix', () => {
    const v = largestEigenvector4([
      [2, 0, 0, 0],
      [0, 5, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, -3],
    ]);
    expect(Math.abs(v[1])).toBeCloseTo(1);
    const w = largestEigenvector4([
      [1, 2, 0, 0],
      [2, 1, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    expect(Math.abs(w[0])).toBeCloseTo(Math.SQRT1_2);
    expect(Math.abs(w[1])).toBeCloseTo(Math.SQRT1_2);
  });
});
