/**
 * A bounding-volume hierarchy over a triangle mesh for fast ray casts: picking a point on the head and testing
 * whether a callout anchor is hidden behind the face, every frame, without allocating. Built once per topology;
 * `refit` updates the boxes when the vertices move (illustrative simulation) without rebuilding.
 */

export interface RayHit {
  /** Index of the triangle in the mesh's triangle list. */
  triangle: number;
  /** Distance along the (unit) ray direction. */
  t: number;
  /** Barycentric weights of the second and third corners (the first is 1 − u − v). */
  u: number;
  v: number;
}

const LEAF_SIZE = 6;
const EPSILON = 1e-12;

export class MeshBvh {
  private positions: Float32Array;
  private readonly triangles: Uint32Array;
  /** Triangle indices, permuted so each leaf covers a contiguous range. */
  private readonly order: Uint32Array;
  /** Per node: minX, minY, minZ, maxX, maxY, maxZ. */
  private readonly bounds: Float32Array;
  /** Per node: left child (or −1 for a leaf), right child, first triangle, triangle count. */
  private readonly nodes: Int32Array;
  private nodeCount = 0;
  private readonly stack = new Int32Array(128);

  constructor(positions: Float32Array, triangles: Uint32Array) {
    if (triangles.length % 3 !== 0) throw new RangeError('triangle list length must be a multiple of 3');
    this.positions = positions;
    this.triangles = triangles;
    const count = triangles.length / 3;
    this.order = new Uint32Array(count);
    for (let i = 0; i < count; i++) this.order[i] = i;
    const maxNodes = Math.max(1, 2 * count - 1);
    this.bounds = new Float32Array(maxNodes * 6);
    this.nodes = new Int32Array(maxNodes * 4);
    const centroids = new Float32Array(count * 3);
    for (let t = 0; t < count; t++) {
      for (let axis = 0; axis < 3; axis++) {
        centroids[t * 3 + axis] =
          (positions[triangles[t * 3]! * 3 + axis]! +
            positions[triangles[t * 3 + 1]! * 3 + axis]! +
            positions[triangles[t * 3 + 2]! * 3 + axis]!) /
          3;
      }
    }
    this.build(centroids, 0, count);
  }

  get triangleCount(): number {
    return this.order.length;
  }

  private build(centroids: Float32Array, start: number, end: number): number {
    const node = this.nodeCount++;
    this.nodes[node * 4 + 2] = start;
    this.nodes[node * 4 + 3] = end - start;
    this.computeBounds(node, start, end);
    if (end - start <= LEAF_SIZE) {
      this.nodes[node * 4] = -1;
      this.nodes[node * 4 + 1] = -1;
      return node;
    }
    // Split at the median centroid along the widest axis of the centroids.
    let axis = 0;
    let widest = -1;
    for (let a = 0; a < 3; a++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = start; i < end; i++) {
        const c = centroids[this.order[i]! * 3 + a]!;
        if (c < lo) lo = c;
        if (c > hi) hi = c;
      }
      if (hi - lo > widest) {
        widest = hi - lo;
        axis = a;
      }
    }
    const mid = (start + end) >> 1;
    this.select(centroids, axis, start, end - 1, mid);
    this.nodes[node * 4] = this.build(centroids, start, mid);
    this.nodes[node * 4 + 1] = this.build(centroids, mid, end);
    return node;
  }

  /** Quickselect: places the k-th smallest centroid (along `axis`) at k, smaller ones before it. */
  private select(centroids: Float32Array, axis: number, left: number, right: number, k: number) {
    const order = this.order;
    while (right > left) {
      const pivot = centroids[order[(left + right) >> 1]! * 3 + axis]!;
      let i = left;
      let j = right;
      while (i <= j) {
        while (centroids[order[i]! * 3 + axis]! < pivot) i++;
        while (centroids[order[j]! * 3 + axis]! > pivot) j--;
        if (i <= j) {
          const tmp = order[i]!;
          order[i] = order[j]!;
          order[j] = tmp;
          i++;
          j--;
        }
      }
      if (k <= j) right = j;
      else if (k >= i) left = i;
      else return;
    }
  }

  private computeBounds(node: number, start: number, end: number) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const p = this.positions;
    const tris = this.triangles;
    for (let i = start; i < end; i++) {
      const t = this.order[i]! * 3;
      for (let c = 0; c < 3; c++) {
        const v = tris[t + c]! * 3;
        const x = p[v]!;
        const y = p[v + 1]!;
        const z = p[v + 2]!;
        // NaN corners (vertices missing from the file) never widen the box.
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
    const b = node * 6;
    this.bounds[b] = minX;
    this.bounds[b + 1] = minY;
    this.bounds[b + 2] = minZ;
    this.bounds[b + 3] = maxX;
    this.bounds[b + 4] = maxY;
    this.bounds[b + 5] = maxZ;
  }

  /** Recomputes the boxes for moved vertices (same topology); children before parents. */
  refit(positions: Float32Array) {
    if (positions.length !== this.positions.length) throw new RangeError('refit needs the same vertex count');
    this.positions = positions;
    for (let node = this.nodeCount - 1; node >= 0; node--) {
      const left = this.nodes[node * 4]!;
      if (left < 0) {
        const start = this.nodes[node * 4 + 2]!;
        this.computeBounds(node, start, start + this.nodes[node * 4 + 3]!);
        continue;
      }
      const right = this.nodes[node * 4 + 1]!;
      for (let a = 0; a < 3; a++) {
        this.bounds[node * 6 + a] = Math.min(this.bounds[left * 6 + a]!, this.bounds[right * 6 + a]!);
        this.bounds[node * 6 + 3 + a] = Math.max(
          this.bounds[left * 6 + 3 + a]!,
          this.bounds[right * 6 + 3 + a]!,
        );
      }
    }
  }

  /**
   * Closest intersection of the ray origin + t·dir (dir need not be unit; t is in units of |dir|) with
   * 0 ≤ t ≤ maxT. Writes into `out` and returns it, or returns null. Allocation-free.
   */
  raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    out: RayHit,
    maxT = Infinity,
    anyHit = false,
  ): RayHit | null {
    const invX = 1 / dx;
    const invY = 1 / dy;
    const invZ = 1 / dz;
    let best = maxT;
    let found = false;
    const stack = this.stack;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp]!;
      if (!this.hitsBox(node, ox, oy, oz, invX, invY, invZ, best)) continue;
      const left = this.nodes[node * 4]!;
      if (left >= 0) {
        stack[sp++] = this.nodes[node * 4 + 1]!;
        stack[sp++] = left;
        continue;
      }
      const start = this.nodes[node * 4 + 2]!;
      const end = start + this.nodes[node * 4 + 3]!;
      for (let i = start; i < end; i++) {
        const tri = this.order[i]!;
        if (this.intersect(tri, ox, oy, oz, dx, dy, dz, best, out)) {
          best = out.t;
          found = true;
          if (anyHit) return out;
        }
      }
    }
    return found ? out : null;
  }

  /** True when a triangle lies strictly between `from` and `to` (shrunk by `epsilon` at both ends, in metres). */
  occluded(
    fx: number,
    fy: number,
    fz: number,
    tx: number,
    ty: number,
    tz: number,
    scratch: RayHit,
    epsilon = 1e-4,
  ): boolean {
    const dx = tx - fx;
    const dy = ty - fy;
    const dz = tz - fz;
    const length = Math.hypot(dx, dy, dz);
    if (length <= 2 * epsilon) return false;
    const ux = dx / length;
    const uy = dy / length;
    const uz = dz / length;
    return (
      this.raycast(
        fx + ux * epsilon,
        fy + uy * epsilon,
        fz + uz * epsilon,
        ux,
        uy,
        uz,
        scratch,
        length - 2 * epsilon,
        true,
      ) !== null
    );
  }

  private hitsBox(
    node: number,
    ox: number,
    oy: number,
    oz: number,
    invX: number,
    invY: number,
    invZ: number,
    maxT: number,
  ): boolean {
    const b = node * 6;
    let t1 = (this.bounds[b]! - ox) * invX;
    let t2 = (this.bounds[b + 3]! - ox) * invX;
    let tmin = Math.min(t1, t2);
    let tmax = Math.max(t1, t2);
    t1 = (this.bounds[b + 1]! - oy) * invY;
    t2 = (this.bounds[b + 4]! - oy) * invY;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
    t1 = (this.bounds[b + 2]! - oz) * invZ;
    t2 = (this.bounds[b + 5]! - oz) * invZ;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
    // NaN (a zero direction component on the box plane) compares false: treat it as a hit to stay conservative.
    return !(tmax < Math.max(tmin, 0)) && !(tmin > maxT);
  }

  /** Möller–Trumbore, both faces. */
  private intersect(
    tri: number,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxT: number,
    out: RayHit,
  ): boolean {
    const p = this.positions;
    const a = this.triangles[tri * 3]! * 3;
    const b = this.triangles[tri * 3 + 1]! * 3;
    const c = this.triangles[tri * 3 + 2]! * 3;
    const ax = p[a]!;
    const ay = p[a + 1]!;
    const az = p[a + 2]!;
    const e1x = p[b]! - ax;
    const e1y = p[b + 1]! - ay;
    const e1z = p[b + 2]! - az;
    const e2x = p[c]! - ax;
    const e2y = p[c + 1]! - ay;
    const e2z = p[c + 2]! - az;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    // Also rejects NaN determinants (missing corners).
    if (!(Math.abs(det) > EPSILON)) return false;
    const inv = 1 / det;
    const sx = ox - ax;
    const sy = oy - ay;
    const sz = oz - az;
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (u < 0 || u > 1) return false;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) return false;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t < 0 || t > maxT) return false;
    out.triangle = tri;
    out.t = t;
    out.u = u;
    out.v = v;
    return true;
  }
}
