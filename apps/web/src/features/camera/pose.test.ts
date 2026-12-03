import { describe, expect, it } from 'vitest';
import { matrixFromPose, poseFromMatrix } from './pose';

const close = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('poseFromMatrix', () => {
  it('reads the identity as a frontal face', () => {
    const m = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -40, 1]);
    const p = poseFromMatrix(m);
    close(p.yawDeg, 0);
    close(p.pitchDeg, 0);
    close(p.rollDeg, 0);
  });

  it('round-trips yaw, pitch and roll, including the 45° views', () => {
    for (const pose of [
      { yawDeg: -45, pitchDeg: 0, rollDeg: 0 },
      { yawDeg: 45, pitchDeg: 5, rollDeg: -3 },
      { yawDeg: 12, pitchDeg: -20, rollDeg: 8 },
      { yawDeg: -60, pitchDeg: 30, rollDeg: 15 },
    ]) {
      const p = poseFromMatrix(matrixFromPose(pose));
      close(p.yawDeg, pose.yawDeg, 1e-2);
      close(p.pitchDeg, pose.pitchDeg, 1e-2);
      close(p.rollDeg, pose.rollDeg, 1e-2);
    }
  });

  it('ignores a uniform scale in the matrix', () => {
    const pose = { yawDeg: 30, pitchDeg: -10, rollDeg: 4 };
    const p = poseFromMatrix(matrixFromPose(pose, 3.7));
    close(p.yawDeg, 30, 1e-2);
    close(p.pitchDeg, -10, 1e-2);
    close(p.rollDeg, 4, 1e-2);
  });

  it('turning toward the subject’s left moves the nose to +x (image right, unmirrored) and is positive yaw', () => {
    const m = matrixFromPose({ yawDeg: 45, pitchDeg: 0, rollDeg: 0 });
    // The canonical forward axis (0, 0, 1) maps to the third column.
    expect(m[8]).toBeGreaterThan(0.7);
  });

  it('chin up points the nose up (+y) and is positive pitch', () => {
    const m = matrixFromPose({ yawDeg: 0, pitchDeg: 20, rollDeg: 0 });
    expect(m[9]).toBeGreaterThan(0.3);
  });

  it('tilting toward the left shoulder moves the head’s up axis to +x and is positive roll', () => {
    const m = matrixFromPose({ yawDeg: 0, pitchDeg: 0, rollDeg: 20 });
    // The up axis (0, 1, 0) maps to the second column.
    expect(m[4]).toBeGreaterThan(0.3);
  });

  it('handles gimbal lock (looking straight up)', () => {
    const p = poseFromMatrix(matrixFromPose({ yawDeg: 0, pitchDeg: 90, rollDeg: 0 }));
    close(p.pitchDeg, 90, 1e-2);
    expect(Number.isFinite(p.yawDeg)).toBe(true);
    expect(p.rollDeg).toBe(0);
  });
});
