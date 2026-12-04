import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLENDSHAPE_COUNT, blendshapeIndex } from '../camera/faceFrame';
import { MUSCLE_ANCHORS } from './anchors';
import {
  EXPRESSION_THRESHOLD,
  GUIDED_EXPRESSIONS,
  MUSCLES,
  MUSCLE_GROUPS,
  MuscleActivationEstimator,
  NEUTRAL_CEILING,
  expressionById,
  expressionScore,
  groupActivations,
  isExpressionPerformed,
  muscleIndexForPackId,
  packStructureId,
  rawActivations,
  rawActivationsInto,
} from './muscles';

const REPO = path.resolve(import.meta.dirname, '../../../../..');
const SWIFT_DIR = path.join(REPO, 'apps/ios/Packages/ARMirror/Sources/ARMirror/Muscles');
const catalogSwift = readFileSync(path.join(SWIFT_DIR, 'MuscleCatalog.swift'), 'utf8');
const activationSwift = readFileSync(path.join(SWIFT_DIR, 'MuscleActivation.swift'), 'utf8');

interface SwiftMuscle {
  id: string;
  group: string;
  side: 'left' | 'right' | 'central';
  inputs: Record<string, number>;
  gain: number;
  confidence: 'direct' | 'indirect';
}

/** Parses the `[ "name": weight, … ]` literal that follows `inputs:` in a Swift statement. */
function swiftInputs(statement: string, side: 'Left' | 'Right' | null): Record<string, number> {
  const start = statement.indexOf('[', statement.indexOf('inputs:'));
  let depth = 0;
  let end = start;
  for (; end < statement.length; end++) {
    if (statement[end] === '[') depth++;
    if (statement[end] === ']' && --depth === 0) break;
  }
  const body = statement.slice(start + 1, end);
  const out: Record<string, number> = {};
  for (const m of body.matchAll(/"([^"]+)"\s*:\s*([\d.]+)/g)) {
    const name = m[1]!.replace('\\($0)', side ?? '');
    out[name] = Number(m[2]);
  }
  return out;
}

/** The iOS catalog, read from MuscleCatalog.swift itself. */
function parseSwiftCatalog(): SwiftMuscle[] {
  const block = catalogSwift.slice(catalogSwift.indexOf('public static let all'));
  const statements = block
    .split(/\n\s*m(?= \+=|\.append)/)
    .slice(1)
    .map((x) => x.trim());
  const out: SwiftMuscle[] = [];
  for (const st of statements) {
    const confidence = st.includes('.indirect') ? 'indirect' : 'direct';
    const gainMatch = /gain:\s*([\d.]+)/.exec(st);
    if (st.startsWith('+=')) {
      const group = /pair\("([a-z_]+)"/.exec(st)![1]!;
      const gain = gainMatch ? Number(gainMatch[1]) : 1.25; // the `pair` default
      for (const side of ['Left', 'Right'] as const) {
        out.push({
          id: `${group}.${side.toLowerCase()}`,
          group,
          side: side === 'Left' ? 'left' : 'right',
          inputs: swiftInputs(st, side),
          gain,
          confidence,
        });
      }
    } else {
      const id = /id:\s*"([a-z_.]+)"/.exec(st)![1]!;
      out.push({
        id,
        group: /groupId:\s*"([a-z_]+)"/.exec(st)![1]!,
        side: 'central',
        inputs: swiftInputs(st, null),
        gain: Number(gainMatch![1]),
        confidence,
      });
    }
  }
  return out;
}

describe('muscle catalog parity with iOS', () => {
  const swift = parseSwiftCatalog();

  it('has the same muscles, sides, inputs, weights, gains and confidence, in the same order', () => {
    expect(swift).toHaveLength(24);
    expect(
      MUSCLES.map((m) => ({
        id: m.id,
        group: m.groupId,
        side: m.side,
        inputs: m.inputs,
        gain: m.gain,
        confidence: m.confidence,
      })),
    ).toEqual(swift);
  });

  it('has the catalog groups of the AR pack format, in iOS order', () => {
    const swiftGroups = [...new Set(swift.map((m) => m.group))];
    expect([...MUSCLE_GROUPS]).toEqual(swiftGroups);
    expect(MUSCLE_GROUPS).toEqual([
      'corrugator',
      'procerus',
      'frontalis',
      'orbicularis_oculi',
      'zygomaticus_major',
      'zygomaticus_minor',
      'levator_labii_alaeque_nasi',
      'nasalis',
      'risorius',
      'orbicularis_oris',
      'depressor_anguli_oris',
      'depressor_labii_inferioris',
      'mentalis',
      'masseter',
      'platysma',
    ]);
  });

  it('uses only blend shapes MediaPipe outputs', () => {
    for (const m of MUSCLES)
      for (const name of Object.keys(m.inputs)) expect(blendshapeIndex(name)).toBeGreaterThan(0);
  });

  it('has the same guided expressions and thresholds', () => {
    const expressions = [
      ...activationSwift.matchAll(/GuidedExpression\(id: "([a-z_]+)", targetMuscles: \[([^\]]*)\]\)/g),
    ].map((m) => ({
      id: m[1],
      targetMuscles: [...m[2]!.matchAll(/"([a-z_]+)"/g)].map((x) => x[1]),
    }));
    expect(GUIDED_EXPRESSIONS.map((e) => ({ id: e.id, targetMuscles: [...e.targetMuscles] }))).toEqual(
      expressions,
    );
    expect(Number(/threshold: Float = ([\d.]+)/.exec(activationSwift)![1])).toBe(EXPRESSION_THRESHOLD);
    expect(Number(/neutralCeiling: Float = ([\d.]+)/.exec(activationSwift)![1])).toBe(NEUTRAL_CEILING);
    expect(Number(/timeConstant: Double = ([\d.]+)/.exec(activationSwift)![1])).toBe(
      new MuscleActivationEstimator().timeConstant,
    );
  });

  it('every muscle has a callout landmark', () => {
    for (const m of MUSCLES) expect(MUSCLE_ANCHORS[m.id]).toBeTypeOf('number');
  });
});

describe('activation formula', () => {
  it('activation = clamp(gain × Σ weight × blend shape, 0, 1)', () => {
    const a = rawActivations({
      browDownLeft: 0.6,
      browDownRight: 0.2,
      noseSneerLeft: 0.1,
      noseSneerRight: 0.1,
    });
    expect(a['corrugator.left']).toBeCloseTo(0.75, 6);
    expect(a['corrugator.right']).toBeCloseTo(0.25, 6);
    expect(a.procerus).toBeCloseTo(1.3 * (0.3 * 0.6 + 0.3 * 0.2 + 0.2 * 0.1 + 0.2 * 0.1), 6);
    expect(rawActivations({ mouthSmileLeft: 1 })['zygomaticus_major.left']).toBe(1); // clamped
    expect(rawActivations({})['masseter.left']).toBe(0);
  });

  it('the index-based form matches the name-based form', () => {
    const shapes = new Float32Array(BLENDSHAPE_COUNT);
    for (let i = 1; i < BLENDSHAPE_COUNT; i++) shapes[i] = ((i * 37) % 100) / 140;
    const record: Record<string, number> = {};
    for (const m of MUSCLES) for (const n of Object.keys(m.inputs)) record[n] = shapes[blendshapeIndex(n)]!;
    const byName = rawActivations(record);
    const byIndex = rawActivationsInto(shapes, new Float32Array(MUSCLES.length));
    MUSCLES.forEach((m, k) => expect(byIndex[k]).toBeCloseTo(byName[m.id]!, 5));
  });

  it('groups sides by their maximum, strongest first, ties in catalog order', () => {
    const values = new Float32Array(MUSCLES.length);
    values[MUSCLES.findIndex((m) => m.id === 'corrugator.left')] = 0.72;
    values[MUSCLES.findIndex((m) => m.id === 'corrugator.right')] = 0.6;
    values[MUSCLES.findIndex((m) => m.id === 'procerus')] = 0.64;
    const g = groupActivations(values);
    expect(g[0]).toMatchObject({ groupId: 'corrugator', value: expect.closeTo(0.72, 5) as number });
    expect(g[0]!.left).toBeCloseTo(0.72, 5);
    expect(g[0]!.right).toBeCloseTo(0.6, 5);
    expect(g[1]).toMatchObject({ groupId: 'procerus', left: null, right: null });
    expect(g[2]!.groupId).toBe('frontalis');
    expect(g.find((x) => x.groupId === 'masseter')!.confidence).toBe('indirect');
  });

  it('smooths with the 0.12 s time constant', () => {
    const est = new MuscleActivationEstimator();
    const shapes = new Float32Array(BLENDSHAPE_COUNT);
    const k = MUSCLES.findIndex((m) => m.id === 'corrugator.left');
    est.update(shapes, 0);
    shapes[blendshapeIndex('browDownLeft')] = 0.8;
    const v = est.update(shapes, 0.12)[k]!;
    expect(v).toBeCloseTo(1.0 * (1 - Math.exp(-1)), 5); // target 1.0 (clamped), one time constant
    // The first sample is taken as is.
    est.reset();
    expect(est.update(shapes, 5)[k]).toBeCloseTo(1, 6);
  });
});

describe('guided expressions', () => {
  const groups = (values: Partial<Record<string, number>>) => {
    const v = new Float32Array(MUSCLES.length);
    MUSCLES.forEach((m, k) => {
      v[k] = values[m.id] ?? 0;
    });
    return groupActivations(v);
  };

  it('frown is reached with the corrugators and procerus contracted', () => {
    const a = groups({ 'corrugator.left': 0.72, 'corrugator.right': 0.7, procerus: 0.64 });
    expect(isExpressionPerformed(expressionById('frown'), a)).toBe(true);
    expect(expressionScore(expressionById('frown'), a)).toBeCloseTo(0.68, 5);
    expect(isExpressionPerformed(expressionById('smile'), a)).toBe(false);
  });

  it('neutral needs every muscle below the ceiling', () => {
    expect(isExpressionPerformed(expressionById('neutral'), groups({ frontalis: 0.1 }))).toBe(true);
    expect(isExpressionPerformed(expressionById('neutral'), groups({ frontalis: 0.2 }))).toBe(false);
    expect(expressionScore(expressionById('neutral'), groups({}))).toBe(1);
  });
});

describe('pack structure ids', () => {
  it('uses <group> for central muscles and <group>_left / <group>_right for paired ones', () => {
    expect(MUSCLES.map(packStructureId)).toContain('corrugator_left');
    expect(MUSCLES.map(packStructureId)).toContain('procerus');
    expect(muscleIndexForPackId('masseter_right')).toBe(MUSCLES.findIndex((m) => m.id === 'masseter.right'));
    expect(muscleIndexForPackId('temporalis')).toBe(-1);
  });
});
