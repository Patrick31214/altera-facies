import { describe, expect, it } from 'vitest';
import { createFaceFrame } from './faceFrame';
import {
  distanceFromIrisCm,
  eyeOpenness,
  faceBox,
  focalLengthPx,
  framing,
  IRIS_DIAMETER_MM,
  irisDiameterPx,
} from './geometry';
import { FACE_OVAL, IRIS_LEFT, IRIS_RIGHT, LM } from './landmarks';

const W = 1280;
const H = 720;

function setPx(lm: Float32Array, i: number, x: number, y: number) {
  lm[i * 3] = x / W;
  lm[i * 3 + 1] = y / H;
}

/** Places an iris of the given pixel diameter around (cx, cy). */
function placeIris(lm: Float32Array, iris: readonly number[], cx: number, cy: number, diameter: number) {
  const r = diameter / 2;
  setPx(lm, iris[0]!, cx, cy);
  setPx(lm, iris[1]!, cx + r, cy);
  setPx(lm, iris[2]!, cx, cy - r);
  setPx(lm, iris[3]!, cx - r, cy);
  setPx(lm, iris[4]!, cx, cy + r);
}

describe('iris distance', () => {
  it('follows the pinhole model with the 11.7 mm iris', () => {
    const lm = new Float32Array(478 * 3);
    const f = focalLengthPx(W, H);
    const targetCm = 35;
    const d = (f * IRIS_DIAMETER_MM) / (targetCm * 10);
    placeIris(lm, IRIS_LEFT, 700, 360, d);
    placeIris(lm, IRIS_RIGHT, 580, 360, d * 0.9);
    expect(irisDiameterPx(lm, IRIS_LEFT, W, H)).toBeCloseTo(d, 3);
    expect(distanceFromIrisCm(lm, 478, W, H)).toBeCloseTo(targetCm, 3);
  });

  it('uses the larger contour diameter, so a turned (foreshortened) iris still measures right', () => {
    const lm = new Float32Array(478 * 3);
    const d = 30;
    placeIris(lm, IRIS_LEFT, 700, 360, d);
    // Squash horizontally as in a 45° turn.
    setPx(lm, IRIS_LEFT[1], 700 + d * 0.35, 360);
    setPx(lm, IRIS_LEFT[3], 700 - d * 0.35, 360);
    expect(irisDiameterPx(lm, IRIS_LEFT, W, H)).toBeCloseTo(d, 3);
  });

  it('halves when the distance doubles', () => {
    const near = new Float32Array(478 * 3);
    const far = new Float32Array(478 * 3);
    placeIris(near, IRIS_LEFT, 640, 360, 40);
    placeIris(far, IRIS_LEFT, 640, 360, 20);
    const a = distanceFromIrisCm(near, 478, W, H)!;
    const b = distanceFromIrisCm(far, 478, W, H)!;
    expect(b / a).toBeCloseTo(2, 5);
  });

  it('is unknown without iris landmarks', () => {
    expect(distanceFromIrisCm(new Float32Array(478 * 3), 468, W, H)).toBeNull();
    expect(distanceFromIrisCm(new Float32Array(478 * 3), 478, W, H)).toBeNull();
  });

  it('focal length from the diagonal field of view', () => {
    // A 90° diagonal FOV puts the focal length at half the diagonal.
    expect(focalLengthPx(300, 400, 90)).toBeCloseTo(250, 6);
  });
});

function faceFrame(cx: number, cy: number, rx: number, ry: number) {
  const frame = createFaceFrame();
  frame.hasFace = true;
  frame.imageWidth = W;
  frame.imageHeight = H;
  frame.landmarkCount = 478;
  FACE_OVAL.forEach((i, k) => {
    const a = (k / FACE_OVAL.length) * Math.PI * 2 - Math.PI / 2;
    setPx(frame.landmarks, i, cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
  });
  setPx(frame.landmarks, LM.foreheadTop, cx, cy - ry);
  setPx(frame.landmarks, LM.chin, cx, cy + ry);
  return frame;
}

describe('framing', () => {
  const oval = { cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.42 };

  it('accepts a face inside the oval and measures its fill', () => {
    const frame = faceFrame(640, 360, 200, 250);
    const r = framing(frame, oval);
    expect(r.inside).toBe(true);
    expect(r.fill).toBeCloseTo(500 / (2 * 0.42 * H), 5);
  });

  it('rejects a face that leaves the oval', () => {
    expect(framing(faceFrame(900, 360, 200, 250), oval).inside).toBe(false);
    expect(framing(faceFrame(640, 360, 300, 330), oval).inside).toBe(false);
  });

  it('bounding box of the outline', () => {
    const box = faceBox(faceFrame(640, 360, 100, 200));
    expect(box.minX * W).toBeCloseTo(540, 3);
    expect(box.maxX * W).toBeCloseTo(740, 3);
    expect(box.minY * H).toBeCloseTo(160, 3);
    expect(box.maxY * H).toBeCloseTo(560, 3);
  });
});

describe('eye openness', () => {
  it('measures each eye of the subject separately', () => {
    const lm = new Float32Array(478 * 3);
    setPx(lm, LM.leftEyeOuter, 760, 300);
    setPx(lm, LM.leftEyeInner, 700, 300);
    setPx(lm, LM.leftEyeUpper, 730, 290);
    setPx(lm, LM.leftEyeLower, 730, 308);
    setPx(lm, LM.rightEyeOuter, 520, 300);
    setPx(lm, LM.rightEyeInner, 580, 300);
    setPx(lm, LM.rightEyeUpper, 550, 299);
    setPx(lm, LM.rightEyeLower, 550, 301);
    const o = eyeOpenness(lm, W, H);
    expect(o.left).toBeCloseTo(18 / 60, 5);
    expect(o.right).toBeCloseTo(2 / 60, 5);
  });
});
