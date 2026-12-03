import { describe, expect, it } from 'vitest';
import { buildModelMesh, computeVertexNormals, triangleArea, vertexAdjacency, withPositions } from './mesh';
import { gridMesh, sphereMesh } from './test/helpers';

describe('mesh helpers', () => {
  it('builds model topology from seam-duplicated glTF vertices', () => {
    const mesh = buildModelMesh(
      [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 9, 9, 9],
      [0, 1, 2, 0, 2, 3, 3],
      [0, 1, 2, 3, 4, 5, 0, 3, 1],
      5,
    );
    // The last triangle is degenerate in model space (0, 0, 1) and dropped; vertex 4 is not in the file.
    expect([...mesh.triangles]).toEqual([0, 1, 2, 0, 2, 3]);
    expect([...mesh.present]).toEqual([1, 1, 1, 1, 0]);
    expect(Number.isNaN(mesh.positions[12])).toBe(true);
    expect(mesh.normals[2]).toBeCloseTo(1);
    expect([...mesh.normals.slice(12)]).toEqual([0, 0, 0]);
  });

  it('builds non-indexed meshes and validates input', () => {
    const mesh = buildModelMesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], null, 3);
    expect([...mesh.triangles]).toEqual([0, 1, 2]);
    expect(() => buildModelMesh([0, 0, 0], [0, 1], null, 2)).toThrow(RangeError);
    expect(() => buildModelMesh([0, 0, 0], [5], null, 2)).toThrow(/out of range/);
    expect(() => buildModelMesh([0, 0, 0], [0.5], null, 2)).toThrow(/out of range/);
    expect(() => buildModelMesh([0, 0, 0, 0, 0, 0], [0, 1], null, 2)).toThrow(/multiple of 3/);
    expect(() => buildModelMesh([0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2], [0, 1, 4], 3)).toThrow(
      /index out of range/,
    );
  });

  it('computes area-weighted normals and skips missing corners', () => {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, Number.NaN, 0, 0]);
    const normals = computeVertexNormals(positions, Uint32Array.from([0, 1, 2, 0, 1, 3]), 4);
    expect([...normals.slice(0, 3)]).toEqual([0, 0, 1]);
    expect([...normals.slice(9, 12)]).toEqual([0, 0, 0]);
    expect(() => computeVertexNormals(positions, new Uint32Array(0), 4, new Float32Array(3))).toThrow(
      RangeError,
    );
  });

  it('measures triangle areas', () => {
    const grid = gridMesh(2, 0.1);
    let total = 0;
    for (let t = 0; t < grid.triangles.length / 3; t++)
      total += triangleArea(grid.positions, grid.triangles, t);
    expect(total).toBeCloseTo(0.01, 8);
  });

  it('replaces positions and recomputes normals', () => {
    const sphere = sphereMesh(8, 12);
    const flipped = sphere.positions.map((v) => -v);
    const moved = withPositions(sphere, flipped);
    expect(moved.triangles).toBe(sphere.triangles);
    // Mirroring through the origin flips the orientation, so the normals now point inwards.
    expect(moved.normals[1]).toBeCloseTo(1, 5);
    expect(() => withPositions(sphere, new Float32Array(3))).toThrow(RangeError);
  });

  it('builds vertex adjacency', () => {
    const grid = gridMesh(1);
    const { offsets, neighbours } = vertexAdjacency(grid.triangles, grid.vertexCount);
    const of = (v: number) => [...neighbours.slice(offsets[v], offsets[v + 1])].sort();
    expect(of(0)).toEqual([1, 2, 3]);
    expect(of(1)).toEqual([0, 3]);
  });
});
