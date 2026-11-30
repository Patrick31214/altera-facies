// Guided photo capture: "3D from 1–3 photos" (3D estimado) and standardized photos (screen 6 on the web).
export {
  FaceCapture,
  type FaceCaptureProps,
  type FaceCaptureConsent,
  type ServerGateResult,
  type CaptureProgress,
} from './FaceCapture';
export {
  capturePlan,
  nextView,
  canSubmit,
  VIEW_SPECS,
  type CaptureMode,
  type CaptureView,
  type ViewSpec,
  type ViewExpression,
} from './views';
export {
  evaluate,
  LIMITS,
  type CheckId,
  type Measurements,
  type Evaluation,
  type GuidanceKey,
  type CheckResult,
} from './checks';
export {
  stepGate,
  manualShot,
  HOLD_MS,
  ARMED,
  DISARMED,
  type GateState,
  type GatePhase,
  type GateStep,
  type ManualShot,
} from './gate';
export { JPEG_QUALITY, type CapturedPhoto, type DeviceChecks } from './photo';
