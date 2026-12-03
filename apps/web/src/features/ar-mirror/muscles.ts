import { blendshapeIndex } from '../camera/faceFrame';

/**
 * Facial muscles of the AR Live Muscle Mirror, with the documented blend-shape → activation mapping. This is the
 * same table, groups, gains and confidence as the iOS app (apps/ios/Packages/ARMirror/.../MuscleCatalog.swift);
 * MediaPipe's Face Landmarker outputs the same ARKit-named blend shapes. A unit test parses the Swift file and
 * fails on any difference.
 *
 * Blend shapes describe surface movement, not muscles: each muscle's activation is estimated as a weighted sum of
 * the blend shapes its contraction produces (FACS action units), scaled so that a full voluntary expression reads
 * about 100 %:
 *
 *     activation = clamp(gain × Σ weightᵢ × blendShapeᵢ, 0, 1)
 *
 * | Muscle (side)                    | FACS | Blend shapes (weight)                                          | Confidence |
 * |----------------------------------|------|----------------------------------------------------------------|------------|
 * | Corrugator supercilii (L/R)      | AU4  | browDown (1.0)                                                 | direct     |
 * | Procerus                         | AU4  | browDownL+R (0.3 each), noseSneerL+R (0.2 each)                | direct     |
 * | Frontalis                        | AU1+2| browInnerUp (0.5), browOuterUpL+R (0.25 each)                  | direct     |
 * | Orbicularis oculi (L/R)          | AU6/7| eyeSquint (0.5), cheekSquint (0.3), eyeBlink (0.2)             | direct     |
 * | Zygomaticus major (L/R)          | AU12 | mouthSmile (1.0)                                               | direct     |
 * | Zygomaticus minor / LLS (L/R)    | AU10 | mouthUpperUp (0.7), noseSneer (0.3)                            | direct     |
 * | Levator labii sup. alaeque nasi  | AU9  | noseSneer (1.0)                                                | direct     |
 * | Nasalis                          | AU9  | noseSneerL+R (0.5 each)                                        | direct     |
 * | Risorius (L/R)                   | AU20 | mouthStretch (0.6), mouthDimple (0.4)                          | direct     |
 * | Orbicularis oris                 | AU18/22/23/24/28 | mouthPucker (0.4), mouthFunnel (0.3), mouthPressL+R, mouthRollLower/Upper (0.075 each) | direct |
 * | Depressor anguli oris (L/R)      | AU15 | mouthFrown (1.0)                                               | direct     |
 * | Depressor labii inferioris (L/R) | AU16 | mouthLowerDown (1.0)                                           | direct     |
 * | Mentalis                         | AU17 | mouthShrugLower (0.7), mouthShrugUpper (0.3)                   | direct     |
 * | Masseter (L/R)                   | AU31 | mouthPressL+R (0.25 each), mouthClose (0.3), jawForward (0.2)  | indirect   |
 * | Platysma                         | AU21 | mouthStretchL+R (0.25 each), mouthFrownL+R (0.15 each), jawOpen (0.2) | indirect |
 *
 * "Indirect" muscles have no surface signature of their own (the masseter clenches without moving the face much);
 * the interface labels them as an indirect estimate. "Left"/"right" are the subject's own sides.
 */

export const MUSCLE_GROUPS = [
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
] as const;
export type MuscleGroupId = (typeof MUSCLE_GROUPS)[number];
export type MuscleSide = 'left' | 'right' | 'central';
export type MuscleConfidence = 'direct' | 'indirect';

export interface Muscle {
  /** Unique id with side, as on iOS: "corrugator.left", "procerus". */
  readonly id: string;
  readonly groupId: MuscleGroupId;
  readonly side: MuscleSide;
  /** Blend shape name → weight. */
  readonly inputs: Readonly<Record<string, number>>;
  readonly gain: number;
  readonly confidence: MuscleConfidence;
}

function pair(
  group: MuscleGroupId,
  inputs: (side: 'Left' | 'Right') => Record<string, number>,
  gain = 1.25,
  confidence: MuscleConfidence = 'direct',
): Muscle[] {
  return [
    { id: `${group}.left`, groupId: group, side: 'left', inputs: inputs('Left'), gain, confidence },
    { id: `${group}.right`, groupId: group, side: 'right', inputs: inputs('Right'), gain, confidence },
  ];
}

function central(
  group: MuscleGroupId,
  inputs: Record<string, number>,
  gain: number,
  confidence: MuscleConfidence,
): Muscle {
  return { id: group, groupId: group, side: 'central', inputs, gain, confidence };
}

export const MUSCLES: readonly Muscle[] = [
  ...pair('corrugator', (s) => ({ [`browDown${s}`]: 1.0 })),
  central(
    'procerus',
    { browDownLeft: 0.3, browDownRight: 0.3, noseSneerLeft: 0.2, noseSneerRight: 0.2 },
    1.3,
    'direct',
  ),
  central('frontalis', { browInnerUp: 0.5, browOuterUpLeft: 0.25, browOuterUpRight: 0.25 }, 1.25, 'direct'),
  ...pair('orbicularis_oculi', (s) => ({
    [`eyeSquint${s}`]: 0.5,
    [`cheekSquint${s}`]: 0.3,
    [`eyeBlink${s}`]: 0.2,
  })),
  ...pair('zygomaticus_major', (s) => ({ [`mouthSmile${s}`]: 1.0 })),
  ...pair('zygomaticus_minor', (s) => ({ [`mouthUpperUp${s}`]: 0.7, [`noseSneer${s}`]: 0.3 })),
  ...pair('levator_labii_alaeque_nasi', (s) => ({ [`noseSneer${s}`]: 1.0 })),
  central('nasalis', { noseSneerLeft: 0.5, noseSneerRight: 0.5 }, 1.25, 'direct'),
  ...pair('risorius', (s) => ({ [`mouthStretch${s}`]: 0.6, [`mouthDimple${s}`]: 0.4 })),
  central(
    'orbicularis_oris',
    {
      mouthPucker: 0.4,
      mouthFunnel: 0.3,
      mouthPressLeft: 0.075,
      mouthPressRight: 0.075,
      mouthRollLower: 0.075,
      mouthRollUpper: 0.075,
    },
    1.3,
    'direct',
  ),
  ...pair('depressor_anguli_oris', (s) => ({ [`mouthFrown${s}`]: 1.0 })),
  ...pair('depressor_labii_inferioris', (s) => ({ [`mouthLowerDown${s}`]: 1.0 })),
  central('mentalis', { mouthShrugLower: 0.7, mouthShrugUpper: 0.3 }, 1.3, 'direct'),
  ...pair(
    'masseter',
    () => ({ mouthPressLeft: 0.25, mouthPressRight: 0.25, mouthClose: 0.3, jawForward: 0.2 }),
    1.4,
    'indirect',
  ),
  central(
    'platysma',
    {
      mouthStretchLeft: 0.25,
      mouthStretchRight: 0.25,
      mouthFrownLeft: 0.15,
      mouthFrownRight: 0.15,
      jawOpen: 0.2,
    },
    1.3,
    'indirect',
  ),
];

export const MUSCLE_COUNT = MUSCLES.length;
const MUSCLE_INDEX = new Map(MUSCLES.map((m, i) => [m.id, i]));
export function muscleIndex(id: string): number {
  return MUSCLE_INDEX.get(id) ?? -1;
}

/** Structure id inside AR layer packs: `<group>` (central) or `<group>_left` / `<group>_right`. */
export function packStructureId(m: Muscle): string {
  return m.side === 'central' ? m.groupId : `${m.groupId}_${m.side}`;
}
const BY_PACK_ID = new Map(MUSCLES.map((m, i) => [packStructureId(m), i]));
/** Muscle index of a pack structure id, or -1 for structures without an activation estimate. */
export function muscleIndexForPackId(structureId: string): number {
  return BY_PACK_ID.get(structureId) ?? -1;
}

/** The catalog compiled to blend-shape indices, for the per-frame path (no lookups, no allocation). */
const COMPILED = MUSCLES.map((m) => ({
  gain: m.gain,
  inputs: Object.entries(m.inputs).map(([name, w]) => {
    const i = blendshapeIndex(name);
    if (i < 0) throw new Error(`unknown blend shape ${name}`);
    return [i, w] as const;
  }),
}));

/** Raw activation of every muscle (catalog order) from blend shapes in BLENDSHAPE_NAMES order. */
export function rawActivationsInto(shapes: ArrayLike<number>, out: Float32Array): Float32Array {
  for (let k = 0; k < COMPILED.length; k++) {
    const c = COMPILED[k];
    if (!c) continue;
    let sum = 0;
    for (const [i, w] of c.inputs) sum += w * (shapes[i] ?? 0);
    out[k] = Math.min(1, Math.max(0, sum * c.gain));
  }
  return out;
}

/** Name-based form of the formula (as written on iOS): muscle id → raw activation. */
export function rawActivations(shapes: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of MUSCLES) {
    let sum = 0;
    for (const [name, w] of Object.entries(m.inputs)) sum += w * (shapes[name] ?? 0);
    out[m.id] = Math.min(1, Math.max(0, sum * m.gain));
  }
  return out;
}

/** The estimated activation of one muscle group (max of its sides). */
export interface MuscleActivation {
  readonly groupId: MuscleGroupId;
  /** 0–1. */
  readonly value: number;
  readonly left: number | null;
  readonly right: number | null;
  readonly confidence: MuscleConfidence;
}

export function percent(value: number): number {
  return Math.round(value * 100);
}

/** Groups sides; sorted by activation, strongest first (ties in catalog order), as on iOS. */
export function groupActivations(values: ArrayLike<number>): MuscleActivation[] {
  const groups = new Map<
    MuscleGroupId,
    { value: number; left: number | null; right: number | null; confidence: MuscleConfidence }
  >();
  MUSCLES.forEach((m, k) => {
    const v = values[k] ?? 0;
    const g = groups.get(m.groupId) ?? { value: 0, left: null, right: null, confidence: m.confidence };
    if (m.side === 'left') g.left = v;
    if (m.side === 'right') g.right = v;
    g.value = Math.max(g.value, v);
    groups.set(m.groupId, g);
  });
  return MUSCLE_GROUPS.map((groupId) => {
    const g = groups.get(groupId);
    return {
      groupId,
      value: g?.value ?? 0,
      left: g?.left ?? null,
      right: g?.right ?? null,
      confidence: g?.confidence ?? 'direct',
    };
  }).sort((a, b) =>
    a.value !== b.value
      ? b.value - a.value
      : MUSCLE_GROUPS.indexOf(a.groupId) - MUSCLE_GROUPS.indexOf(b.groupId),
  );
}

/**
 * Smoothed activations ("Músculos ativos agora"): exponential smoothing with a 0.12 s time constant, fast enough
 * to follow expressions and slow enough that the meters do not flicker (iOS `MuscleActivationEstimator`).
 */
export class MuscleActivationEstimator {
  readonly timeConstant: number;
  readonly smoothed = new Float32Array(MUSCLE_COUNT);
  private readonly raw = new Float32Array(MUSCLE_COUNT);
  private lastTimestamp: number | null = null;
  private empty = true;

  constructor(timeConstantSeconds = 0.12) {
    this.timeConstant = timeConstantSeconds;
  }

  /** Updates from blend shapes (BLENDSHAPE_NAMES order); `timestamp` in seconds. Returns the smoothed values. */
  update(shapes: ArrayLike<number>, timestamp: number): Float32Array {
    rawActivationsInto(shapes, this.raw);
    let alpha: number;
    if (this.lastTimestamp !== null && timestamp > this.lastTimestamp) {
      alpha = 1 - Math.exp(-(timestamp - this.lastTimestamp) / this.timeConstant);
    } else {
      alpha = this.empty ? 1 : 0.5;
    }
    this.lastTimestamp = timestamp;
    for (let k = 0; k < MUSCLE_COUNT; k++) {
      const v = this.raw[k] ?? 0;
      const prev = this.empty ? v : (this.smoothed[k] ?? 0);
      this.smoothed[k] = prev + (v - prev) * alpha;
    }
    this.empty = false;
    return this.smoothed;
  }

  reset(): void {
    this.smoothed.fill(0);
    this.lastTimestamp = null;
    this.empty = true;
  }
}

/** The expression guide (left panel): what to ask, which muscles it shows, whether it is being done now. */
export interface GuidedExpression {
  readonly id:
    'neutral' | 'frown' | 'raise_brows' | 'smile' | 'squeeze_eyes' | 'scrunch_nose' | 'pucker' | 'sad_mouth';
  readonly targetMuscles: readonly MuscleGroupId[];
}
export type ExpressionId = GuidedExpression['id'];

export const EXPRESSION_THRESHOLD = 0.35;
export const NEUTRAL_CEILING = 0.15;

export const GUIDED_EXPRESSIONS: readonly GuidedExpression[] = [
  { id: 'neutral', targetMuscles: [] },
  { id: 'frown', targetMuscles: ['corrugator', 'procerus'] },
  { id: 'raise_brows', targetMuscles: ['frontalis'] },
  { id: 'smile', targetMuscles: ['zygomaticus_major', 'orbicularis_oculi'] },
  { id: 'squeeze_eyes', targetMuscles: ['orbicularis_oculi'] },
  { id: 'scrunch_nose', targetMuscles: ['nasalis', 'levator_labii_alaeque_nasi'] },
  { id: 'pucker', targetMuscles: ['orbicularis_oris', 'mentalis'] },
  { id: 'sad_mouth', targetMuscles: ['depressor_anguli_oris', 'platysma'] },
];

/** The five shown first, as in the mockup (Neutra, Franzir a testa, Elevar sobrancelhas, Sorrir, Apertar os olhos). */
export const PRIMARY_EXPRESSIONS: readonly ExpressionId[] = [
  'neutral',
  'frown',
  'raise_brows',
  'smile',
  'squeeze_eyes',
];

export function expressionById(id: ExpressionId): GuidedExpression {
  return GUIDED_EXPRESSIONS.find((e) => e.id === id) ?? GUIDED_EXPRESSIONS[0]!;
}

/** 0–1: how well the current activations match the expression. */
export function expressionScore(
  expression: GuidedExpression,
  activations: readonly MuscleActivation[],
): number {
  if (expression.targetMuscles.length === 0) {
    const peak = activations.reduce((m, a) => Math.max(m, a.value), 0);
    return Math.max(0, 1 - peak / NEUTRAL_CEILING);
  }
  const byId = new Map(activations.map((a) => [a.groupId, a.value]));
  const values = expression.targetMuscles.map((id) => byId.get(id) ?? 0);
  return values.reduce((s, v) => s + v, 0) / values.length;
}

export function isExpressionPerformed(
  expression: GuidedExpression,
  activations: readonly MuscleActivation[],
): boolean {
  if (expression.targetMuscles.length === 0) {
    return activations.reduce((m, a) => Math.max(m, a.value), 0) < NEUTRAL_CEILING;
  }
  return expressionScore(expression, activations) >= EXPRESSION_THRESHOLD;
}
