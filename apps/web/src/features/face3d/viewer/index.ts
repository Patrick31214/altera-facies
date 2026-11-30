// The Studio's WebGL engine. Import it dynamically (it pulls three.js): `const { FaceViewer } = await import(...)`.
export { FaceViewer, WebGL2UnavailableError, SupersededError } from './FaceViewer';
export type {
  FaceViewerOptions,
  FrameListener,
  HeadInfo,
  LayerInfo,
  PickOptions,
  PickResult,
  PickTarget,
  StructureAnchor,
  StructureInfo,
  TrackedAnchor,
  ViewerFrame,
  ViewerStatus,
} from './types';
// Geometry the Studio computes on the loaded head (kept in the same lazily loaded chunk).
export { simulateVolumes, type VolumeTarget, type SimulationResult } from '@af/face3d';
