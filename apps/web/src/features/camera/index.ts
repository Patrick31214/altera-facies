// Shared camera and face-landmark infrastructure (Web AR mirror, guided photo capture). Everything runs on the
// device: frames, landmarks and blend shapes never leave the browser.
export {
  BLENDSHAPE_NAMES,
  BLENDSHAPE_COUNT,
  MAX_LANDMARKS,
  MESH_LANDMARKS,
  blendshapeIndex,
  blendshapeRecord,
  createFaceFrame,
  landmarkPx,
  type BlendshapeName,
  type FaceFrame,
} from './faceFrame';
export { poseFromMatrix, matrixFromPose, type HeadPose } from './pose';
export {
  IRIS_DIAMETER_MM,
  DEFAULT_DIAGONAL_FOV_DEG,
  focalLengthPx,
  irisDiameterPx,
  distanceFromIrisCm,
  faceBox,
  framing,
  eyeOpenness,
  type FaceBox,
  type GuideOval,
  type FramingResult,
} from './geometry';
export {
  rgbaToLuma,
  lumaHistogram,
  lightMetrics,
  lightVerdict,
  halfMeans,
  laplacianVariance,
  SharpnessTracker,
  LIGHT_LIMITS,
  SHARPNESS_FLOOR,
  SHARPNESS_RELATIVE,
  type LightMetrics,
  type LightVerdict,
} from './imageMetrics';
export { FaceQualitySampler, QUALITY_CROP, type FaceQuality } from './quality';
export {
  NEUTRAL_IGNORED,
  NEUTRAL_THRESHOLD,
  BLINK_THRESHOLD,
  maxExpressionCoefficient,
  isNeutral,
  eyesOpen,
} from './expression';
export { LM, IRIS_LEFT, IRIS_RIGHT, FACE_OVAL } from './landmarks';
export {
  videoConstraints,
  constraintLadder,
  classifyCameraError,
  detectPlatform,
  currentPlatform,
  cameraGuidance,
  openFrontCamera,
  stopStream,
  type CameraPurpose,
  type CameraErrorKind,
  type PlatformInfo,
  type CameraGuidance,
  type CameraGuidanceKey,
} from './stream';
export { PerformanceGovernor, GOVERNOR, reducedSize, type PerformanceLevel } from './governor';
export {
  loadFaceTracker,
  ModelIntegrityError,
  type FaceTracker,
  type RunningMode,
  type Delegate,
} from './landmarker';
export {
  FaceTrackingSession,
  startVideoFrameLoop,
  type SessionPhase,
  type SessionState,
  type FaceTrackingSessionOptions,
} from './session';
export { canonicalFaceMesh, type CanonicalFaceMesh } from './mesh/canonicalFace';
export {
  MEDIAPIPE_VERSION,
  FACE_LANDMARKER_SHA256,
  VENDOR_FILES,
  vendorUrl,
  type VendorFile,
} from './mediapipeAssets';
export { CameraProblem, type CameraProblemProps } from './CameraProblem';
