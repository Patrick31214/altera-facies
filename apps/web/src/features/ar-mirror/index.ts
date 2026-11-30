// Web AR Live Muscle Mirror (screen 7 on the web).
export {
  ArMirror,
  type ArMirrorProps,
  type ArMirrorPlan,
  type ArMirrorConsent,
  type ArMirrorRecordingMeta,
} from './ArMirror';
export { BeforeAfter, type BeforeAfterProps } from './BeforeAfter';
export {
  MIRROR_LAYERS,
  ANATOMY_LAYERS,
  availability,
  type MirrorLayer,
  type MirrorLayerInput,
  type LayerAvailability,
} from './layers';
export {
  MUSCLES,
  MUSCLE_GROUPS,
  GUIDED_EXPRESSIONS,
  PRIMARY_EXPRESSIONS,
  EXPRESSION_THRESHOLD,
  NEUTRAL_CEILING,
  MuscleActivationEstimator,
  rawActivations,
  rawActivationsInto,
  groupActivations,
  expressionById,
  expressionScore,
  isExpressionPerformed,
  packStructureId,
  muscleIndexForPackId,
  type Muscle,
  type MuscleGroupId,
  type MuscleActivation,
  type GuidedExpression,
  type ExpressionId,
} from './muscles';
export { MUSCLE_ANCHORS, DEFAULT_CALLOUT_GROUPS } from './anchors';
export {
  layoutCallouts,
  relaxColumn,
  type CalloutInput,
  type CalloutPlacement,
  type CalloutBounds,
} from './calloutLayout';
export {
  parseArPack,
  loadArPack,
  PackError,
  UV_LAYOUT,
  type ParsedPack,
  type LoadedPack,
  type PackStructure,
  type PackErrorCode,
} from './pack';
export { decodePngFirstChannel, encodePng, PngError } from './png';
export { pickRecorderMimeType, prefersMp4, MAX_RECORDING_MS, type RecordedVideo } from './recorder';
export { coverCrop, toView, type CoverCrop } from './viewMapping';
