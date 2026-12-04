// @af/face3d — 3D face geometry for the web Studio, the API and the worker. Pure TypeScript, no DOM.

export type { ModelMesh, SurfaceAnchor, Vec3, Locale, LocalizedLabel } from './types';

export {
  parseGlb,
  readHeadGlb,
  AccessorReader,
  GlbError,
  SUPPORTED_EXTENSIONS,
  type GlbDocument,
  type GlbErrorCode,
  type GltfJson,
  type GltfNode,
  type GltfAccessor,
  type GltfBufferView,
  type GltfPrimitive,
  type HeadGlb,
  type ReadHeadOptions,
} from './glb';

export {
  buildModelMesh,
  computeVertexNormals,
  triangleArea,
  vertexAdjacency,
  withPositions,
  type Adjacency,
} from './mesh';

export { MeshBvh, type RayHit } from './bvh';

export {
  rigidAlign,
  applyRigid,
  verticesInRegions,
  quaternionToMatrix,
  largestEigenvector4,
  DEFAULT_ALIGNMENT_REGIONS,
  IDENTITY_TRANSFORM,
  type RigidTransform,
  type AlignOptions,
} from './align';

export {
  parseRegions,
  regionIndex,
  regionVertices,
  localizedLabel,
  RegionsError,
  NO_REGION,
  type RegionMap,
  type RegionInfo,
} from './regions';

export {
  beautyEvolution,
  evolutionFromDisplacement,
  normalDisplacementMm,
  type BeautyEvolution,
  type BeautyEvolutionOptions,
  type EvolutionResult,
  type RegionEvolution,
} from './evolution';

export {
  evaluateAnchor,
  anchorPoint,
  anchorFromModelTriangle,
  anchorFromGltfTriangle,
  anchorFromPoint,
  anchorRegion,
  nearestAnchor,
  withDepth,
  isValidAnchor,
  closestPointBarycentric,
  ANCHOR_STRIDE,
  type AnchorPoint,
  type AnchorCandidate,
  type ClosestAnchor,
} from './anchors';

export {
  parseAnchorsFile,
  AnchorsFileError,
  type EngineAnchor,
  type EngineAnchorsFile,
  type RiskLevel,
} from './engineAnchors';

export {
  divergingColor,
  heatMapColors,
  heatMapGradientCss,
  colorAt,
  hexToRgb,
  rgbToHex,
  srgbToLinear,
  linearToSrgb,
  HEAT_MAP_STOPS,
  HEAT_MAP_MISSING,
  DEFAULT_HEAT_RANGE_MM,
  type ColorStop,
  type HeatMapOptions,
} from './colormap';

export {
  simulateVolumes,
  displaceAlongNormals,
  regionFalloff,
  solveLinear,
  type VolumeTarget,
  type SimulationOptions,
  type SimulationResult,
  type RegionSimulation,
} from './simulation';
