import { describe, expect, it } from 'vitest';
import { blendshapeIndex, createFaceFrame } from '../camera/faceFrame';
import { FACE_OVAL, IRIS_LEFT, LM } from '../camera/landmarks';
import { matrixFromPose } from '../camera/pose';
import { MUSCLE_COUNT } from '../ar-mirror/muscles';
import { evaluate, LIMITS, type Measurements } from './checks';
import { deviceChecksFrom, measureFrame } from './engine';
import { ARMED, DISARMED, HOLD_MS, manualShot, stepGate, type GateState } from './gate';
import { canSubmit, capturePlan, nextView, VIEW_SPECS, type ViewSpec } from './views';

const front: ViewSpec = { ...VIEW_SPECS.front, required: true };
const left45: ViewSpec = { ...VIEW_SPECS.left_45, required: true };
const right45: ViewSpec = { ...VIEW_SPECS.right_45, required: true };
const smile: ViewSpec = { ...VIEW_SPECS.smile, required: false };

const good: Measurements = {
  faceFound: true,
  framing: { inside: true, fill: 0.8 },
  distanceCm: 33,
  pose: { yawDeg: 2, pitchDeg: -3, rollDeg: 1 },
  light: 'ok',
  sharp: true,
  neutral: true,
  eyesOpen: true,
  expressionPerformed: null,
};

describe('capture plans', () => {
  it('reconstruction: front required, 45° views optional, labelled for the 3D estimate', () => {
    const plan = capturePlan('reconstruction', true);
    expect(plan.map((v) => [v.id, v.required])).toEqual([
      ['front', true],
      ['left_45', false],
      ['right_45', false],
    ]);
  });

  it('standardized: three required views, expression views only when asked', () => {
    expect(capturePlan('standardized', false).map((v) => v.id)).toEqual(['front', 'left_45', 'right_45']);
    const withExpr = capturePlan('standardized', true);
    expect(withExpr.map((v) => v.id)).toEqual([
      'front',
      'left_45',
      'right_45',
      'frown',
      'raise_brows',
      'smile',
    ]);
    expect(withExpr.filter((v) => v.required)).toHaveLength(3);
  });

  it('targets yaw 0°, −45° (left side shown) and +45°', () => {
    expect(VIEW_SPECS.front.yawDeg).toBe(0);
    expect(VIEW_SPECS.left_45.yawDeg).toBe(-45);
    expect(VIEW_SPECS.right_45.yawDeg).toBe(45);
  });

  it('next view and submission rules', () => {
    const plan = capturePlan('reconstruction', false);
    expect(nextView(plan, new Set())?.id).toBe('front');
    expect(nextView(plan, new Set(['front']))?.id).toBe('left_45');
    expect(nextView(plan, new Set(['front', 'left_45', 'right_45']))).toBeNull();
    expect(canSubmit(plan, new Set())).toBe(false);
    expect(canSubmit(plan, new Set(['front']))).toBe(true);
    expect(canSubmit(capturePlan('standardized', false), new Set(['front', 'left_45']))).toBe(false);
  });
});

describe('live checks', () => {
  it('everything in range passes and says to hold', () => {
    const e = evaluate(front, good);
    expect(e.allPass).toBe(true);
    expect(e.guidance).toBe('capture.guide.hold');
  });

  it('no face', () => {
    const e = evaluate(front, { ...good, faceFound: false });
    expect(e.allPass).toBe(false);
    expect(e.guidance).toBe('capture.guide.findFace');
  });

  it('distance 25–45 cm, from the iris and from the face size', () => {
    expect(evaluate(front, { ...good, distanceCm: 60 }).guidance).toBe('capture.guide.closer');
    expect(evaluate(front, { ...good, distanceCm: 20 }).guidance).toBe('capture.guide.farther');
    expect(evaluate(front, { ...good, distanceCm: LIMITS.maxDistanceCm }).allPass).toBe(true);
    expect(evaluate(front, { ...good, framing: { inside: false, fill: 1.2 } }).guidance).toBe(
      'capture.guide.farther',
    );
    expect(evaluate(front, { ...good, framing: { inside: true, fill: 0.4 } }).guidance).toBe(
      'capture.guide.closer',
    );
    expect(evaluate(front, { ...good, framing: { inside: false, fill: 0.8 } }).guidance).toBe(
      'capture.guide.center',
    );
  });

  it('turn guidance points the right way for each view (±10°)', () => {
    // left_45 needs yaw −45: from the front the person turns to their own right.
    expect(evaluate(left45, { ...good, pose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 } }).guidance).toBe(
      'capture.guide.turnRight',
    );
    expect(evaluate(left45, { ...good, pose: { yawDeg: -70, pitchDeg: 0, rollDeg: 0 } }).guidance).toBe(
      'capture.guide.turnLeft',
    );
    expect(evaluate(left45, { ...good, pose: { yawDeg: -36, pitchDeg: 0, rollDeg: 0 } }).allPass).toBe(true);
    expect(evaluate(right45, { ...good, pose: { yawDeg: 10, pitchDeg: 0, rollDeg: 0 } }).guidance).toBe(
      'capture.guide.turnLeft',
    );
    expect(evaluate(right45, { ...good, pose: { yawDeg: 54, pitchDeg: 0, rollDeg: 0 } }).allPass).toBe(true);
    expect(evaluate(front, { ...good, pose: { yawDeg: 15, pitchDeg: 0, rollDeg: 0 } }).guidance).toBe(
      'capture.guide.lookAhead',
    );
  });

  it('pitch and roll limits', () => {
    expect(evaluate(front, { ...good, pose: { yawDeg: 0, pitchDeg: 20, rollDeg: 0 } }).guidance).toBe(
      'capture.guide.chinDown',
    );
    expect(evaluate(front, { ...good, pose: { yawDeg: 0, pitchDeg: -20, rollDeg: 0 } }).guidance).toBe(
      'capture.guide.chinUp',
    );
    expect(evaluate(front, { ...good, pose: { yawDeg: 0, pitchDeg: 0, rollDeg: 12 } }).guidance).toBe(
      'capture.guide.level',
    );
  });

  it('light, eyes, expression and sharpness', () => {
    expect(evaluate(front, { ...good, light: 'too_dark' }).guidance).toBe('capture.guide.light');
    expect(evaluate(front, { ...good, light: 'too_bright' }).guidance).toBe('capture.guide.tooBright');
    expect(evaluate(front, { ...good, light: null }).allPass).toBe(false);
    expect(evaluate(front, { ...good, eyesOpen: false }).guidance).toBe('capture.guide.eyes');
    expect(evaluate(front, { ...good, neutral: false }).guidance).toBe('capture.guide.neutral');
    expect(evaluate(front, { ...good, sharp: false }).guidance).toBe('capture.guide.still');
  });

  it('expression views require the requested expression instead of neutrality', () => {
    expect(evaluate(smile, { ...good, neutral: false, expressionPerformed: false }).guidance).toBe(
      'capture.guide.smile',
    );
    expect(evaluate(smile, { ...good, neutral: false, expressionPerformed: true }).allPass).toBe(true);
  });

  it('chosen files: unknown distance and no oval do not block', () => {
    expect(evaluate(front, { ...good, distanceCm: null, framing: null }).allPass).toBe(true);
  });
});

describe('shutter gate', () => {
  it('auto-captures once after the pose is held for 600 ms', () => {
    let s: GateState = ARMED;
    let r = stepGate(s, true, 1000);
    s = r.state;
    expect(r.fire).toBe(false);
    r = stepGate(s, true, 1000 + HOLD_MS / 2);
    s = r.state;
    expect(r.holdFraction).toBeCloseTo(0.5, 6);
    expect(r.fire).toBe(false);
    r = stepGate(s, true, 1000 + HOLD_MS);
    s = r.state;
    expect(r.fire).toBe(true);
    expect(s.phase).toBe('captured');
    expect(stepGate(s, true, 5000).fire).toBe(false);
  });

  it('breaking the pose restarts the hold', () => {
    let s = stepGate(ARMED, true, 0).state;
    s = stepGate(s, true, 500).state;
    s = stepGate(s, false, 550).state;
    expect(s.phase).toBe('aligning');
    s = stepGate(s, true, 560).state;
    const r = stepGate(s, true, 1100);
    expect(r.fire).toBe(false);
    expect(stepGate(r.state, true, 560 + HOLD_MS).fire).toBe(true);
  });

  it('is inert while disarmed', () => {
    expect(stepGate(DISARMED, true, 0)).toEqual({ state: DISARMED, fire: false, holdFraction: 0 });
    expect(manualShot(DISARMED, true).allowed).toBe(false);
  });

  it('manual shots: standard when checks pass, "fora do padrão" override otherwise', () => {
    expect(manualShot(ARMED, true)).toMatchObject({ allowed: true, outOfStandard: false });
    expect(manualShot(ARMED, false)).toMatchObject({ allowed: true, outOfStandard: true });
    expect(manualShot({ phase: 'captured', holdStartMs: null }, true).allowed).toBe(false);
  });
});

describe('measurements and device checks', () => {
  const W = 1920;
  const H = 1440;

  function trackedFrame(yawDeg: number) {
    const frame = createFaceFrame();
    frame.hasFace = true;
    frame.imageWidth = W;
    frame.imageHeight = H;
    frame.landmarkCount = 478;
    frame.hasMatrix = true;
    frame.matrix.set(matrixFromPose({ yawDeg, pitchDeg: 0, rollDeg: 0 }));
    frame.hasBlendshapes = true;
    // An outline that fits a centred oval.
    FACE_OVAL.forEach((i, k) => {
      const a = (k / FACE_OVAL.length) * Math.PI * 2;
      frame.landmarks[i * 3] = 0.5 + Math.cos(a) * 0.15;
      frame.landmarks[i * 3 + 1] = 0.5 + Math.sin(a) * 0.3;
    });
    frame.landmarks[LM.foreheadTop * 3] = 0.5;
    frame.landmarks[LM.foreheadTop * 3 + 1] = 0.2;
    frame.landmarks[LM.chin * 3] = 0.5;
    frame.landmarks[LM.chin * 3 + 1] = 0.8;
    // A 48 px iris.
    const [c, a, b, d, e] = IRIS_LEFT;
    const set = (i: number, x: number, y: number) => {
      frame.landmarks[i * 3] = x / W;
      frame.landmarks[i * 3 + 1] = y / H;
    };
    set(c, 1000, 600);
    set(a, 1024, 600);
    set(b, 1000, 576);
    set(d, 976, 600);
    set(e, 1000, 624);
    return frame;
  }

  it('measures pose, framing, distance and expression from a tracked frame', () => {
    const frame = trackedFrame(-44);
    const oval = { cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.4 };
    const r = measureFrame(
      frame,
      left45,
      oval,
      { light: 'ok', sharp: true },
      new Float32Array(MUSCLE_COUNT),
      true,
    );
    expect(r.pose?.yawDeg).toBeCloseTo(-44, 3);
    expect(r.measurements.framing?.inside).toBe(true);
    expect(r.measurements.distanceCm).toBeGreaterThan(25);
    expect(r.measurements.distanceCm).toBeLessThan(80);
    expect(r.measurements.neutral).toBe(true);
    expect(r.maxExpression).toBe(0);
  });

  it('detects a requested smile from the blend shapes', () => {
    const frame = trackedFrame(0);
    frame.blendshapes[blendshapeIndex('mouthSmileLeft')] = 0.7;
    frame.blendshapes[blendshapeIndex('mouthSmileRight')] = 0.7;
    frame.blendshapes[blendshapeIndex('eyeSquintLeft')] = 0.5;
    frame.blendshapes[blendshapeIndex('eyeSquintRight')] = 0.5;
    frame.blendshapes[blendshapeIndex('cheekSquintLeft')] = 0.5;
    frame.blendshapes[blendshapeIndex('cheekSquintRight')] = 0.5;
    const r = measureFrame(frame, smile, null, null, new Float32Array(MUSCLE_COUNT), false);
    expect(r.measurements.expressionPerformed).toBe(true);
    expect(r.measurements.neutral).toBe(false);
    expect(r.measurements.framing).toBeNull();
    expect(r.measurements.distanceCm).toBeNull();
  });

  it('device checks record the override and every check', () => {
    const e = evaluate(front, { ...good, light: 'too_dark' });
    const checks = deviceChecksFrom({
      source: 'camera',
      measurements: { ...good, light: 'too_dark' },
      evaluation: e,
      quality: null,
      pose: good.pose,
      maxExpression: 0.1234,
      manualOverride: true,
      delegate: 'GPU',
    });
    expect(checks).toMatchObject({
      source: 'camera',
      evaluated: true,
      outOfStandard: true,
      manualOverride: true,
      yawDeg: 2,
      distanceCm: 33,
      maxExpressionCoefficient: 0.123,
      delegate: 'GPU',
    });
    expect(checks.checks.find((c) => c.id === 'light')?.ok).toBe(false);
    const unevaluated = deviceChecksFrom({
      source: 'file',
      measurements: null,
      evaluation: null,
      quality: null,
      pose: null,
      maxExpression: null,
      manualOverride: false,
      delegate: null,
    });
    expect(unevaluated).toMatchObject({ evaluated: false, outOfStandard: true, checks: [] });
  });
});
