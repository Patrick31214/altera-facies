import { describe, expect, it } from 'vitest';
import { MeshBvh, type RayHit } from './bvh';
import { readHeadGlb } from './glb';
import { gridMesh, readFixture, sphereMesh } from './test/helpers';

const hit = (): RayHit => ({ triangle: -1, t: 0, u: 0, v: 0 });

/** Brute-force reference intersection. */
function bruteForce(positions: Float32Array, triangles: Uint32Array, o: number[], d: number[]): number {
  let best = Infinity;
  for (let t = 0; t < triangles.length / 3; t++) {
    const one = new MeshBvh(positions, triangles.slice(t * 3, t * 3 + 3));
    const r = one.raycast(o[0]!, o[1]!, o[2]!, d[0]!, d[1]!, d[2]!, hit());
    if (r && r.t < best) best = r.t;
  }
  return best;
}

describe('MeshBvh', () => {
  it('finds the closest hit on a sphere from every side', () => {
    const sphere = sphereMesh(24, 32, 0.1);
    const bvh = new MeshBvh(sphere.positions, sphere.triangles);
    expect(bvh.triangleCount).toBe(sphere.triangles.length / 3);
    const out = hit();
    for (const [dx, dy, dz] of [
      [0, 0, -1],
      [0, 0, 1],
      [1, 0, 0],
      [0, -1, 0],
      [0.3, -0.4, 0.866],
    ] as const) {
      const len = Math.hypot(dx, dy, dz);
      const r = bvh.raycast(
        (-dx * 0.5) / len,
        (-dy * 0.5) / len,
        (-dz * 0.5) / len,
        dx / len,
        dy / len,
        dz / len,
        out,
      );
      expect(r).not.toBeNull();
      expect(r!.t).toBeGreaterThan(0.39);
      expect(r!.t).toBeLessThan(0.401);
    }
    expect(bvh.raycast(0, 0.5, 0.5, 0, 0, -1, out)).toBeNull();
  });

  it('agrees with brute force on the fixture head', async () => {
    const { mesh } = await readHeadGlb(readFixture());
    const bvh = new MeshBvh(mesh.positions, mesh.triangles);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
    for (let i = 0; i < 12; i++) {
      const o = [rnd() * 0.05, rnd() * 0.05, 0.4];
      const d = [rnd() * 0.1, rnd() * 0.1, -1];
      const len = Math.hypot(d[0]!, d[1]!, d[2]!);
      const dir = d.map((x) => x / len);
      const r = bvh.raycast(o[0]!, o[1]!, o[2]!, dir[0]!, dir[1]!, dir[2]!, hit());
      const expected = bruteForce(mesh.positions, mesh.triangles, o, dir);
      if (expected === Infinity) expect(r).toBeNull();
      else expect(r!.t).toBeCloseTo(expected, 9);
    }
  });

  it('honours maxT and any-hit queries', () => {
    const grid = gridMesh(4, 0.1);
    const bvh = new MeshBvh(grid.positions, grid.triangles);
    const out = hit();
    expect(bvh.raycast(0.01, 0.01, 1, 0, 0, -1, out, 0.5)).toBeNull();
    const r = bvh.raycast(0.01, 0.01, 1, 0, 0, -1, out, Infinity, true);
    expect(r!.t).toBeCloseTo(1);
    expect(r!.u + r!.v).toBeLessThanOrEqual(1);
    // Parallel ray never hits.
    expect(bvh.raycast(0, 0, 0, 1, 0, 0, out)).toBeNull();
    // Behind the origin.
    expect(bvh.raycast(0.01, 0.01, -1, 0, 0, -1, out)).toBeNull();
  });

  it('answers occlusion between two points', () => {
    const sphere = sphereMesh(16, 24, 0.1);
    const bvh = new MeshBvh(sphere.positions, sphere.triangles);
    const out = hit();
    // From the camera in front to the front pole: visible. To the back pole: hidden by the front.
    expect(bvh.occluded(0, 0, 1, 0, 0, 0.1, out)).toBe(false);
    expect(bvh.occluded(0, 0, 1, 0, 0, -0.0999, out)).toBe(true);
    expect(bvh.occluded(0, 0, 0, 0, 0, 0.00001, out)).toBe(false);
  });

  it('refits after the vertices move', () => {
    const grid = gridMesh(4, 0.1);
    const bvh = new MeshBvh(grid.positions, grid.triangles);
    const out = hit();
    const lifted = grid.positions.map((v, i) => (i % 3 === 2 ? 0.2 : v));
    bvh.refit(lifted);
    expect(bvh.raycast(0.01, 0.01, 1, 0, 0, -1, out)!.t).toBeCloseTo(0.8);
    expect(() => bvh.refit(new Float32Array(3))).toThrow(RangeError);
  });

  it('ignores triangles with missing corners and handles empty meshes', () => {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, Number.NaN, Number.NaN, Number.NaN]);
    const bvh = new MeshBvh(positions, Uint32Array.from([0, 1, 3, 0, 1, 2]));
    const r = bvh.raycast(0.2, 0.2, 1, 0, 0, -1, hit());
    expect(r!.triangle).toBe(1);
    const empty = new MeshBvh(new Float32Array(0), new Uint32Array(0));
    expect(empty.raycast(0, 0, 1, 0, 0, -1, hit())).toBeNull();
    expect(() => new MeshBvh(positions, Uint32Array.from([0, 1]))).toThrow(RangeError);
  });

  it('builds over duplicate centroids', () => {
    // Many identical triangles exercise the median split with equal keys.
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const triangles = new Uint32Array(60).map((_, i) => i % 3);
    const bvh = new MeshBvh(positions, triangles);
    expect(bvh.raycast(0.2, 0.2, 1, 0, 0, -1, hit())!.t).toBeCloseTo(1);
  });
});
