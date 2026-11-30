/**
 * Head pose from MediaPipe's facial transformation matrix (canonical face → camera space, column-major 4×4).
 *
 * Both spaces are right-handed with +y up; the canonical face looks toward +z and its +x is the subject's own left;
 * the camera looks down −z, so a face looking straight at the camera has (close to) the identity rotation.
 * The matrix may carry a uniform scale, which is removed before the decomposition.
 *
 * Conventions (same as the iOS scan, where `left_45` has yaw −45°):
 * - yaw   > 0: the head turns toward the subject's own left (the nose moves to the image's right, unmirrored);
 * - pitch > 0: the chin goes up (the nose points up);
 * - roll  > 0: the head tilts toward the subject's own left shoulder.
 */
export interface HeadPose {
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly rollDeg: number;
}

const DEG = 180 / Math.PI;

/** Element (row, col) of a column-major 4×4 matrix. */
function at(m: ArrayLike<number>, row: number, col: number): number {
  return m[col * 4 + row] ?? 0;
}

/**
 * Decomposes R = Ry(yaw) · Rx(−pitch) · Rz(−roll) (Y-X-Z intrinsic order: yaw is measured first, so it stays
 * meaningful at large turns such as the 45° views).
 */
export function poseFromMatrix(m: ArrayLike<number>): HeadPose {
  // Columns of the rotation part, normalized (removes the uniform scale).
  const sx = Math.hypot(at(m, 0, 0), at(m, 1, 0), at(m, 2, 0)) || 1;
  const sy = Math.hypot(at(m, 0, 1), at(m, 1, 1), at(m, 2, 1)) || 1;
  const sz = Math.hypot(at(m, 0, 2), at(m, 1, 2), at(m, 2, 2)) || 1;
  const r02 = at(m, 0, 2) / sz;
  const r12 = at(m, 1, 2) / sz;
  const r22 = at(m, 2, 2) / sz;
  const r10 = at(m, 1, 0) / sx;
  const r11 = at(m, 1, 1) / sy;
  const r00 = at(m, 0, 0) / sx;
  const r20 = at(m, 2, 0) / sx;
  const clamped = Math.max(-1, Math.min(1, r12));
  // Rx(b) maps the forward axis to (0, −sin b, cos b): chin up is b < 0, so pitch = −b = asin(r12).
  const pitch = Math.asin(clamped);
  let yaw: number;
  let roll: number;
  if (Math.abs(clamped) < 0.9999999) {
    yaw = Math.atan2(r02, r22);
    // Rz(c) tilts the head's up axis toward −x (the subject's right); roll toward the left shoulder is −c.
    roll = -Math.atan2(r10, r11);
  } else {
    yaw = Math.atan2(-r20, r00);
    roll = 0;
  }
  return { yawDeg: yaw * DEG, pitchDeg: pitch * DEG, rollDeg: roll * DEG };
}

/** Builds a column-major matrix from a pose (and optional uniform scale and translation); the inverse of poseFromMatrix. */
export function matrixFromPose(
  pose: HeadPose,
  scale = 1,
  translation: readonly [number, number, number] = [0, 0, -40],
): Float32Array {
  const a = pose.yawDeg / DEG;
  const b = -pose.pitchDeg / DEG;
  const c = -pose.rollDeg / DEG;
  const ry = [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
  const rx = [1, 0, 0, 0, Math.cos(b), -Math.sin(b), 0, Math.sin(b), Math.cos(b)];
  const rz = [Math.cos(c), -Math.sin(c), 0, Math.sin(c), Math.cos(c), 0, 0, 0, 1];
  const mul = (p: number[], q: number[]) => {
    const out = new Array<number>(9).fill(0);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += (p[i * 3 + k] ?? 0) * (q[k * 3 + j] ?? 0);
        out[i * 3 + j] = sum;
      }
    return out;
  };
  const r = mul(mul(ry, rx), rz); // row-major
  const m = new Float32Array(16);
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 3; col++) m[col * 4 + row] = (r[row * 3 + col] ?? 0) * scale;
  m[12] = translation[0];
  m[13] = translation[1];
  m[14] = translation[2];
  m[15] = 1;
  return m;
}
