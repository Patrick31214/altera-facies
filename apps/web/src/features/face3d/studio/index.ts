// 3D Face Studio (screen 2). The WebGL engine is loaded lazily from inside the component.
export { FaceStudio } from './FaceStudio';
export {
  STUDIO_TABS,
  type FaceStudioProps,
  type PointFormValues,
  type StudioCosts,
  type StudioChoice,
  type StudioEvolution,
  type StudioEvolutionRegion,
  type StudioHistoryEntry,
  type StudioMapping,
  type StudioPatient,
  type StudioPermissions,
  type StudioProductChoice,
  type StudioSafetyItem,
  type StudioSource,
  type StudioSourceStatus,
  type StudioTab,
  type StudioTimelineItem,
  type StudioTreatmentRegion,
} from './types';
export {
  SIMULATION_PROFILES,
  profileTargets,
  type SimulationProfile,
  type SimulationValues,
} from './simulationProfiles';
export {
  layoutCallouts,
  type CalloutInput,
  type CalloutPlacement,
  type CalloutLayoutOptions,
} from './calloutLayout';
export { quantityTotals, productLines, type QuantityTotal, type ProductLine } from './totals';
