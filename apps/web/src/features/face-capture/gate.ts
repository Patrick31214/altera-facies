/**
 * The shutter's state machine. The shutter enables only when every check passes; holding the pose for 600 ms
 * captures automatically. A manual shot while checks fail is allowed for accessibility and marks the photo
 * "fora do padrão". After a capture the gate stays closed until the next view is armed.
 */
export const HOLD_MS = 600;

export type GatePhase = 'disarmed' | 'aligning' | 'holding' | 'captured';

export interface GateState {
  readonly phase: GatePhase;
  readonly holdStartMs: number | null;
}

export const DISARMED: GateState = { phase: 'disarmed', holdStartMs: null };
export const ARMED: GateState = { phase: 'aligning', holdStartMs: null };

export interface GateStep {
  readonly state: GateState;
  /** Take the automatic photo now (fires once). */
  readonly fire: boolean;
  /** 0–1 progress of the hold, for the ring around the oval. */
  readonly holdFraction: number;
}

export function stepGate(state: GateState, allPass: boolean, nowMs: number): GateStep {
  if (state.phase === 'disarmed' || state.phase === 'captured')
    return { state, fire: false, holdFraction: 0 };
  if (!allPass) {
    return { state: state.phase === 'aligning' ? state : ARMED, fire: false, holdFraction: 0 };
  }
  if (state.phase === 'aligning' || state.holdStartMs === null) {
    return { state: { phase: 'holding', holdStartMs: nowMs }, fire: false, holdFraction: 0 };
  }
  const held = nowMs - state.holdStartMs;
  if (held >= HOLD_MS)
    return { state: { phase: 'captured', holdStartMs: null }, fire: true, holdFraction: 1 };
  return { state, fire: false, holdFraction: held / HOLD_MS };
}

export interface ManualShot {
  readonly state: GateState;
  readonly allowed: boolean;
  /** The photo did not meet every check (manual override): it is labelled "fora do padrão". */
  readonly outOfStandard: boolean;
}

/** The shutter button. When checks pass it is a normal shot; otherwise it is the accessibility override. */
export function manualShot(state: GateState, allPass: boolean): ManualShot {
  if (state.phase === 'disarmed' || state.phase === 'captured')
    return { state, allowed: false, outOfStandard: false };
  return { state: { phase: 'captured', holdStartMs: null }, allowed: true, outOfStandard: !allPass };
}
