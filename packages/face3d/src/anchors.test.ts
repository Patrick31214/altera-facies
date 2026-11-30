import { describe, expect, it } from 'vitest';
import {
  ANCHOR_STRIDE,
  anchorFromGltfTriangle,
  anchorFromModelTriangle,
  anchorFromPoint,
  anchorPoint,
  anchorRegion,
  closestPointBarycentric,
  evaluateAnchor,
  isValidAnchor,
  nearestAnchor,
  withDepth,
} from './anchors';
import { readHeadGlb } from './glb';
import { NO_REGION } from './regions';
import { gridMesh, readFixture, regionMapOf } from './test/helpers';
import type { Vec3 } from './types';

describe('surface anchors', () => {
  it('evaluates surface, normal and depth', () => {
    const grid = gridMesh(2, 0.1);
    const anchor = { vertices: [0, 1, 4] as const, barycentric: [0.5, 0.25, 0.25] as const, depthMm: 3 };
    const p = anchorPoint(grid, anchor)!;
    expect(p.normal[2]).toBeCloseTo(1);
    expect(p.surface[2]).toBeCloseTo(0);
    expect(p.position[2]).toBeCloseTo(-0.003);
    const out = new Float32Array(ANCHOR_STRIDE * 2);
    expect(evaluateAnchor(grid.positions, grid.normals, anchor, out, ANCHOR_STRIDE)).toBe(true);
    expect(out[ANCHOR_STRIDE + 8]).toBeCloseTo(-0.003);
  });

  it('returns null for anchors on missing vertices and rejects invalid anchors', () => {
    const grid = gridMesh(2, 0.1);
    const holed = { ...grid, positions: grid.positions.map((v, i) => (i < 3 ? Number.NaN : v)) };
    expect(anchorPoint(holed, { vertices: [0, 1, 4], barycentric: [0.4, 0.3, 0.3], depthMm: 0 })).toBeNull();
    const flat = { ...grid, normals: new Float32Array(grid.normals.length) };
    expect(anchorPoint(flat, { vertices: [0, 1, 4], barycentric: [0.4, 0.3, 0.3], depthMm: 0 })).toBeNull();
    expect(() =>
      anchorPoint(grid, { vertices: [0, 1, 99], barycentric: [0.4, 0.3, 0.3], depthMm: 0 }),
    ).toThrow(RangeError);
  });

  it('validates anchors', () => {
    const ok = { vertices: [0, 1, 2] as const, barycentric: [0.2, 0.3, 0.5] as const, depthMm: 1 };
    expect(isValidAnchor(ok, 3)).toBe(true);
    expect(isValidAnchor({ ...ok, vertices: [0, 1] as unknown as [number, number, number] }, 3)).toBe(false);
    expect(isValidAnchor({ ...ok, vertices: [0, 1, 1.5] }, 3)).toBe(false);
    expect(isValidAnchor({ ...ok, barycentric: [1.2, -0.1, -0.1] }, 3)).toBe(false);
    expect(isValidAnchor({ ...ok, barycentric: [0.5, 0.5, 0.5] }, 3)).toBe(false);
    expect(isValidAnchor({ ...ok, depthMm: -1 }, 3)).toBe(false);
    expect(isValidAnchor({ ...ok, depthMm: Number.NaN }, 3)).toBe(false);
  });

  it('builds anchors from hits', () => {
    const a = anchorFromModelTriangle(4, 5, 6, 0.25, 0.5, 2);
    expect(a).toEqual({ vertices: [4, 5, 6], barycentric: [0.25, 0.25, 0.5], depthMm: 2 });
    // Slightly outside the triangle (numerical noise) is clamped and renormalised; negative depth is clamped.
    const b = anchorFromModelTriangle(1, 2, 3, 0.7, 0.4, -1);
    expect(b.barycentric[0]).toBe(0);
    expect(b.barycentric[1] + b.barycentric[2]).toBeCloseTo(1);
    expect(b.depthMm).toBe(0);
    expect(anchorFromModelTriangle(1, 2, 3, Number.NaN, Number.NaN).barycentric).toEqual([
      1 / 3,
      1 / 3,
      1 / 3,
    ]);
    const g = anchorFromGltfTriangle([10, 11, 12, 10], 3, 1, 2, 0, 0);
    expect(g.vertices).toEqual([10, 11, 12]);
    expect(g.depthMm).toBe(0);
    expect(withDepth(a, 5).depthMm).toBe(5);
    expect(withDepth(a, -5).depthMm).toBe(0);
  });

  it('finds the region of an anchor', () => {
    const grid = gridMesh(2);
    const regions = regionMapOf(grid, ['a', 'b'], (x) => (x < 0 ? 0 : x > 0 ? 1 : NO_REGION));
    // Vertex 1 is at x = 0 (no region); the next heaviest corner decides.
    expect(anchorRegion({ vertices: [1, 2, 0], barycentric: [0.6, 0.3, 0.1], depthMm: 0 }, regions)).toBe(
      'b',
    );
    expect(
      anchorRegion({ vertices: [1, 4, 7], barycentric: [0.6, 0.3, 0.1], depthMm: 0 }, regions),
    ).toBeNull();
  });

  it('computes closest points in every Voronoi region of a triangle', () => {
    const a: Vec3 = [0, 0, 0];
    const b: Vec3 = [1, 0, 0];
    const c: Vec3 = [0, 1, 0];
    const cases: [Vec3, [number, number, number]][] = [
      [
        [-1, -1, 1],
        [1, 0, 0],
      ],
      [
        [2, -0.5, 0],
        [0, 1, 0],
      ],
      [
        [0.5, -1, 0],
        [0.5, 0.5, 0],
      ],
      [
        [-0.5, 2, 0],
        [0, 0, 1],
      ],
      [
        [-1, 0.5, 0],
        [0.5, 0, 0.5],
      ],
      [
        [1, 1, 0],
        [0, 0.5, 0.5],
      ],
      [
        [0.25, 0.25, 3],
        [0.5, 0.25, 0.25],
      ],
    ];
    for (const [p, w] of cases) {
      const r = closestPointBarycentric(p, a, b, c);
      for (let i = 0; i < 3; i++) expect(r[i]).toBeCloseTo(w[i]!);
    }
  });

  it('converts engine surface points to anchors on the fixture head', async () => {
    const { mesh } = await readHeadGlb(readFixture());
    const v = 1234;
    const point: Vec3 = [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
    const found = anchorFromPoint(mesh, point, 4)!;
    expect(found.distance).toBeLessThan(1e-7);
    expect(found.anchor.depthMm).toBe(4);
    const back = anchorPoint(mesh, found.anchor)!;
    for (let i = 0; i < 3; i++) expect(back.surface[i]).toBeCloseTo(point[i]!, 6);
  });

  it('skips missing triangles and handles empty meshes', () => {
    const grid = gridMesh(2, 0.1);
    const holed = { ...grid, positions: grid.positions.map((x, i) => (i < 3 ? Number.NaN : x)) };
    const found = anchorFromPoint(holed, [0.05, 0.05, 0.01], -2)!;
    expect(found.anchor.vertices).not.toContain(0);
    expect(found.anchor.depthMm).toBe(0);
    expect(anchorFromPoint({ ...grid, triangles: new Uint32Array(0) }, [0, 0, 0])).toBeNull();
  });

  it('finds the nearest anchor within a radius', () => {
    const candidates = [
      { id: 'a', position: [0, 0, 0] as Vec3 },
      { id: 'b', position: [0.01, 0, 0] as Vec3 },
      { id: 'c', position: [0.01, 0, 0] as Vec3 },
    ];
    expect(nearestAnchor(candidates, [0.009, 0, 0])).toEqual({
      id: 'b',
      distance: expect.closeTo(0.001) as number,
    });
    expect(nearestAnchor(candidates, [0.5, 0, 0], 0.1)).toBeNull();
    expect(nearestAnchor([], [0, 0, 0])).toBeNull();
  });
});
