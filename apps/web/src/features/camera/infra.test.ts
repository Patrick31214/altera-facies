import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLENDSHAPE_COUNT, BLENDSHAPE_NAMES, blendshapeIndex, blendshapeRecord } from './faceFrame';
import {
  eyesOpen,
  isNeutral,
  maxExpressionCoefficient,
  NEUTRAL_THRESHOLD,
  BLINK_THRESHOLD,
} from './expression';
import { GOVERNOR, PerformanceGovernor, reducedSize } from './governor';
import {
  FACE_LANDMARKER_SHA256,
  MEDIAPIPE_VERSION,
  VENDOR_FILES,
  isVendorFile,
  vendorUrl,
} from './mediapipeAssets';
import {
  buildCanonicalFaceModule,
  parseCanonicalFaceObj,
  SOURCE_RELATIVE_PATH,
} from './mesh/generateCanonicalFace';
import { canonicalFaceMesh } from './mesh/canonicalFace';
import { vendorSourceCandidates } from './vendorPaths';

const WEB = path.resolve(import.meta.dirname, '../../..');
const REPO = path.resolve(WEB, '../..');

describe('blend shapes', () => {
  it('has MediaPipe’s 52 categories (51 ARKit shapes plus _neutral)', () => {
    expect(BLENDSHAPE_COUNT).toBe(52);
    expect(new Set(BLENDSHAPE_NAMES).size).toBe(52);
    expect(blendshapeIndex('browDownLeft')).toBe(1);
    expect(blendshapeIndex('tongueOut')).toBe(-1);
    expect(Object.keys(blendshapeRecord(new Float32Array(52)))).toHaveLength(52);
  });
});

describe('neutral expression (parity with the iOS scan)', () => {
  const ios = readFileSync(
    path.join(REPO, 'apps/ios/Packages/FaceScan/Sources/FaceScan/Guidance/ScanGuidance.swift'),
    'utf8',
  );

  it('uses the iOS thresholds and ignored shapes', () => {
    expect(Number(/neutralThreshold: Float = ([\d.]+)/.exec(ios)?.[1])).toBe(NEUTRAL_THRESHOLD);
    expect(Number(/blinkThreshold: Float = ([\d.]+)/.exec(ios)?.[1])).toBe(BLINK_THRESHOLD);
    const ignored = /ignored: Set<String> = \[([\s\S]*?)\]/
      .exec(ios)?.[1]
      ?.match(/"(\w+)"/g)
      ?.map((s) => s.slice(1, -1));
    expect(ignored).toHaveLength(10);
    const shapes = new Float32Array(52);
    for (const name of ignored ?? []) {
      if (name.startsWith('eyeBlink')) continue;
      shapes[blendshapeIndex(name)] = 0.9;
    }
    // Gaze does not break neutrality.
    expect(isNeutral(shapes)).toBe(true);
  });

  it('a smile is not neutral; closed eyes are reported separately', () => {
    const s = new Float32Array(52);
    s[blendshapeIndex('_neutral')] = 0.95;
    expect(isNeutral(s)).toBe(true);
    s[blendshapeIndex('mouthSmileLeft')] = 0.35;
    expect(isNeutral(s)).toBe(false);
    expect(maxExpressionCoefficient(s)).toBeCloseTo(0.35, 6);
    s[blendshapeIndex('eyeBlinkLeft')] = 0.6;
    expect(eyesOpen(s)).toBe(false);
  });
});

describe('performance governor', () => {
  it('steps down after sustained slow detections and back up after sustained fast ones', () => {
    const g = new PerformanceGovernor();
    let t = 0;
    for (; t < GOVERNOR.downAfterMs + 200; t += 33) g.record(40, t);
    expect(g.level).toBe(1);
    expect(g.downscale).toBe(true);
    for (let k = 0; k < 80; k++, t += 33) g.record(40, t);
    expect(g.level).toBe(2);
    // Minimal level detects every other frame.
    const pattern = [g.shouldDetect(), g.shouldDetect(), g.shouldDetect(), g.shouldDetect()];
    expect(pattern.filter(Boolean)).toHaveLength(2);
    for (let k = 0; k < 400 && g.level > 0; k++, t += 33) g.record(5, t);
    expect(g.level).toBe(0);
  });

  it('does not flap on a single slow frame', () => {
    const g = new PerformanceGovernor();
    g.record(8, 0);
    g.record(200, 33);
    for (let t = 66; t < 3000; t += 33) g.record(8, t);
    expect(g.level).toBe(0);
  });

  it('reduced detection size keeps the aspect ratio', () => {
    expect(reducedSize(1280, 720)).toEqual([480, 270]);
    expect(reducedSize(720, 1280)).toEqual([270, 480]);
    expect(reducedSize(320, 240)).toEqual([320, 240]);
  });
});

describe('self-hosted MediaPipe', () => {
  it('pins the installed @mediapipe/tasks-vision version', () => {
    const pkg = JSON.parse(readFileSync(path.join(WEB, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['@mediapipe/tasks-vision']).toBe(MEDIAPIPE_VERSION);
  });

  it('allow-lists only the runtime and the model, with versioned URLs', () => {
    expect(Object.keys(VENDOR_FILES).sort()).toEqual([
      'face_landmarker.task',
      'vision_wasm_internal.js',
      'vision_wasm_internal.wasm',
    ]);
    expect(VENDOR_FILES['vision_wasm_internal.wasm'].contentType).toBe('application/wasm');
    expect(isVendorFile('../../etc/passwd')).toBe(false);
    expect(isVendorFile('toString')).toBe(false);
    expect(vendorUrl('vision_wasm_internal.js')).toBe(
      `/vendor/mediapipe/vision_wasm_internal.js?v=${MEDIAPIPE_VERSION}`,
    );
    expect(vendorUrl('face_landmarker.task')).toContain(FACE_LANDMARKER_SHA256.slice(0, 16));
  });

  it('every served file is found from apps/web, and the store path carries the pinned version', () => {
    const cwd = process.cwd();
    process.chdir(WEB);
    try {
      for (const file of Object.keys(VENDOR_FILES) as (keyof typeof VENDOR_FILES)[]) {
        const candidates = vendorSourceCandidates(file);
        if (file !== 'face_landmarker.task') {
          expect(candidates.some((c) => c.includes(`@mediapipe+tasks-vision@${MEDIAPIPE_VERSION}/`))).toBe(
            true,
          );
        }
        expect(candidates.some((c) => existsSync(c))).toBe(true);
      }
    } finally {
      process.chdir(cwd);
    }
  });
});

describe('canonical face mesh asset', () => {
  const objText = readFileSync(path.join(REPO, SOURCE_RELATIVE_PATH), 'utf8');

  it('the committed module is up to date with the face engine’s OBJ', () => {
    const committed = readFileSync(
      path.join(import.meta.dirname, 'mesh/canonicalFaceMesh.generated.ts'),
      'utf8',
    );
    expect(committed).toBe(buildCanonicalFaceModule(objText));
  });

  it('decodes to the MediaPipe topology with per-landmark UVs in the pack layout', () => {
    const mesh = canonicalFaceMesh();
    const parsed = parseCanonicalFaceObj(objText);
    expect(mesh.vertexCount).toBe(468);
    expect(mesh.triangles).toEqual(parsed.triangles);
    expect(mesh.triangles.length).toBe(898 * 3);
    expect(Math.max(...mesh.triangles)).toBe(467);
    // UVs: u toward the subject's left; v flipped to image rows (forehead near the top).
    const u = (i: number) => mesh.uvs[i * 2]!;
    const v = (i: number) => mesh.uvs[i * 2 + 1]!;
    expect(u(263)).toBeGreaterThan(u(33)); // left eye corner right of the right eye corner
    expect(v(10)).toBeLessThan(v(152)); // forehead above chin
    expect(Math.abs(u(1) - parsed.uvs[2]!)).toBeLessThan(1 / 65535);
    expect(Math.abs(v(1) - (1 - parsed.uvs[3]!))).toBeLessThan(1 / 65535);
    // Every edge of a closed-surface patch appears once.
    expect(mesh.edges.length % 2).toBe(0);
    expect(mesh.edges.length / 2).toBeGreaterThan(1300);
  });
});
