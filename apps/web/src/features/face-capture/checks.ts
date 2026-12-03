import { type FramingResult } from '../camera/geometry';
import { type LightVerdict } from '../camera/imageMetrics';
import { type HeadPose } from '../camera/pose';
import { type ViewSpec } from './views';

/** Live guidance limits for standardized and reconstruction photos. */
export const LIMITS = {
  yawToleranceDeg: 10,
  pitchLimitDeg: 12,
  rollLimitDeg: 8,
  minDistanceCm: 25,
  maxDistanceCm: 45,
  /** Face height (forehead to chin) over the oval height. */
  minFill: 0.58,
  maxFill: 1.0,
} as const;

export type CheckId =
  'face' | 'framing' | 'distance' | 'yaw' | 'pitch' | 'roll' | 'light' | 'expression' | 'eyes' | 'sharpness';

/** Everything measured on one frame (null: not measured yet / not measurable). */
export interface Measurements {
  readonly faceFound: boolean;
  /** Null when not measurable (a chosen file has no guide oval). */
  readonly framing: FramingResult | null;
  /** Null when unknown (no iris landmarks, or a chosen file whose camera is unknown). */
  readonly distanceCm: number | null;
  readonly pose: HeadPose | null;
  readonly light: LightVerdict | null;
  readonly sharp: boolean | null;
  readonly neutral: boolean | null;
  readonly eyesOpen: boolean | null;
  /** The requested expression (frown, raise brows, smile) is being made. */
  readonly expressionPerformed: boolean | null;
}

export type GuidanceKey =
  | 'capture.guide.findFace'
  | 'capture.guide.center'
  | 'capture.guide.closer'
  | 'capture.guide.farther'
  | 'capture.guide.turnLeft'
  | 'capture.guide.turnRight'
  | 'capture.guide.lookAhead'
  | 'capture.guide.chinUp'
  | 'capture.guide.chinDown'
  | 'capture.guide.level'
  | 'capture.guide.light'
  | 'capture.guide.tooBright'
  | 'capture.guide.neutral'
  | 'capture.guide.eyes'
  | 'capture.guide.frown'
  | 'capture.guide.raiseBrows'
  | 'capture.guide.smile'
  | 'capture.guide.still'
  | 'capture.guide.hold';

export interface CheckResult {
  readonly id: CheckId;
  readonly ok: boolean;
}

export interface Evaluation {
  readonly checks: readonly CheckResult[];
  readonly allPass: boolean;
  /** The single most useful instruction right now. */
  readonly guidance: GuidanceKey;
}

const EXPRESSION_GUIDE: Record<'frown' | 'raise_brows' | 'smile', GuidanceKey> = {
  frown: 'capture.guide.frown',
  raise_brows: 'capture.guide.raiseBrows',
  smile: 'capture.guide.smile',
};

/**
 * Evaluates every check for the view and picks the guidance in order of what the person must fix first: find the
 * face, frame it, distance, turn, tilt, light, expression, then stand still.
 */
export function evaluate(view: ViewSpec, m: Measurements): Evaluation {
  const pitchLimit = LIMITS.pitchLimitDeg;
  const face = m.faceFound;
  // Null framing / distance: not measurable (a chosen file), so they do not block.
  const framing =
    face &&
    (m.framing === null ||
      (m.framing.inside && m.framing.fill >= LIMITS.minFill && m.framing.fill <= LIMITS.maxFill));
  const distance =
    face &&
    (m.distanceCm === null || (m.distanceCm >= LIMITS.minDistanceCm && m.distanceCm <= LIMITS.maxDistanceCm));
  const yawError = m.pose ? m.pose.yawDeg - view.yawDeg : null;
  const yaw = face && yawError !== null && Math.abs(yawError) <= LIMITS.yawToleranceDeg;
  const pitch = face && m.pose !== null && Math.abs(m.pose.pitchDeg) <= pitchLimit;
  const roll = face && m.pose !== null && Math.abs(m.pose.rollDeg) <= LIMITS.rollLimitDeg;
  const light = face && m.light === 'ok';
  const eyes = face && m.eyesOpen !== false;
  const expression =
    face && (view.expression === 'neutral' ? m.neutral === true : m.expressionPerformed === true);
  const sharp = face && m.sharp === true;

  const checks: CheckResult[] = [
    { id: 'face', ok: face },
    { id: 'framing', ok: framing },
    { id: 'distance', ok: distance },
    { id: 'yaw', ok: yaw },
    { id: 'pitch', ok: pitch },
    { id: 'roll', ok: roll },
    { id: 'light', ok: light },
    { id: 'expression', ok: expression },
    { id: 'eyes', ok: eyes },
    { id: 'sharpness', ok: sharp },
  ];
  const allPass = checks.every((c) => c.ok);

  let guidance: GuidanceKey = 'capture.guide.hold';
  if (!face) guidance = 'capture.guide.findFace';
  else if (m.distanceCm !== null && m.distanceCm > LIMITS.maxDistanceCm) guidance = 'capture.guide.closer';
  else if (m.distanceCm !== null && m.distanceCm < LIMITS.minDistanceCm) guidance = 'capture.guide.farther';
  else if (m.framing && m.framing.fill > LIMITS.maxFill) guidance = 'capture.guide.farther';
  else if (m.framing && m.framing.fill < LIMITS.minFill) guidance = 'capture.guide.closer';
  else if (!framing) guidance = 'capture.guide.center';
  else if (!yaw && yawError !== null) {
    // Positive yaw turns toward the subject's own left; the preview is a mirror, so "your right" is on screen right.
    if (view.yawDeg === 0) guidance = 'capture.guide.lookAhead';
    else guidance = yawError > 0 ? 'capture.guide.turnRight' : 'capture.guide.turnLeft';
  } else if (!pitch && m.pose)
    guidance = m.pose.pitchDeg > 0 ? 'capture.guide.chinDown' : 'capture.guide.chinUp';
  else if (!roll) guidance = 'capture.guide.level';
  else if (!light) guidance = m.light === 'too_bright' ? 'capture.guide.tooBright' : 'capture.guide.light';
  else if (!eyes) guidance = 'capture.guide.eyes';
  else if (!expression)
    guidance = view.expression === 'neutral' ? 'capture.guide.neutral' : EXPRESSION_GUIDE[view.expression];
  else if (!sharp) guidance = 'capture.guide.still';
  return { checks, allPass, guidance };
}
