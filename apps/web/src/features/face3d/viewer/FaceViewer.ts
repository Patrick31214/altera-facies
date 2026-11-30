import {
  ANCHOR_STRIDE,
  anchorFromModelTriangle,
  anchorFromPoint,
  anchorRegion,
  buildModelMesh,
  computeVertexNormals,
  displaceAlongNormals,
  evaluateAnchor,
  heatMapColors,
  localizedLabel,
  MeshBvh,
  parseAnchorsFile,
  parseRegions,
  type LocalizedLabel,
  type ModelMesh,
  type RayHit,
  type RegionMap,
} from '@af/face3d';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  NeutralToneMapping,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type MeshStandardMaterial,
  type Object3D,
  type ShaderMaterial,
} from 'three';
import {
  LAYER_IDS,
  PRODUCT_COLORS,
  type CameraPreset,
  type LayerId,
  type PlannedPointView,
  type StudioHead,
} from '../model';
import {
  CAMERA_FOV_DEG,
  cameraPosition,
  clampState,
  dragOrbit,
  lerpState,
  orbitAzimuth,
  orbitLimits,
  ORBIT_DURATION_MS,
  panState,
  pixelRatioCap,
  presetState,
  PRESET_DURATION_MS,
  zoomState,
  type HeadBounds,
  type OrbitLimits,
  type OrbitState,
} from './cameraMath';
import { OrbitInput } from './controls';
import { fetchBinary, fetchJson, parseGltf, type LodGroupData } from './loaders';
import { chooseLod, screenCoverage } from './lodMath';
import {
  applyOpacity,
  createHaloMaterial,
  createHatchMaterial,
  createHeatMaterial,
  createLayerMaterial,
  createOutlineMaterial,
  createPointMaterial,
  createWireframeMaterial,
  LAYER_RENDER_ORDER,
  OUTLINE_ORDER,
  WIREFRAME_ORDER,
} from './materials';
import type {
  FaceViewerOptions,
  FrameListener,
  HeadInfo,
  LayerInfo,
  PickOptions,
  PickResult,
  StructureAnchor,
  StructureInfo,
  TrackedAnchor,
  ViewerFrame,
  ViewerStatus,
} from './types';
import { burnWatermark } from './watermark';

/** Thrown by the constructor when the browser has no WebGL 2 (the Studio shows its fallback state). */
export class WebGL2UnavailableError extends Error {
  constructor() {
    super('WebGL 2 is not available');
    this.name = 'WebGL2UnavailableError';
  }
}

/** Thrown by a load that a newer load replaced. */
export class SupersededError extends Error {
  constructor() {
    super('superseded by a newer load');
    this.name = 'AbortError';
  }
}

interface MutableFrame {
  version: number;
  width: number;
  height: number;
  headX: number;
  headY: number;
  headRadius: number;
  ids: readonly string[];
  x: Float32Array;
  y: Float32Array;
  visible: Uint8Array;
}

interface StructureRange {
  /** First triangle of the structure in the merged layer geometry. */
  readonly start: number;
  readonly count: number;
  readonly info: StructureInfo;
}

interface LayerEntry {
  readonly id: LayerId;
  readonly mesh: Mesh;
  readonly material: Material;
  readonly ranges: readonly StructureRange[];
  readonly info: LayerInfo;
}

interface HeadEntry {
  readonly root: Object3D;
  readonly levels: readonly Mesh[];
  readonly coverage: readonly number[] | null;
  readonly lod0: Mesh;
  readonly skinMaterial: MeshStandardMaterial;
  readonly gltfToModel: Uint32Array;
  readonly gltfCount: number;
  /** As loaded (restored when a simulation ends). */
  readonly basePositions: Float32Array;
  readonly baseNormals: Float32Array;
  readonly model: ModelMesh;
  /** Current model positions and normals (moved by a simulation); the BVH is built on `positions`. */
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly bvh: MeshBvh;
  readonly bounds: HeadBounds;
  readonly textures: readonly Texture[];
  regions: RegionMap | null;
  structureAnchors: readonly StructureAnchor[];
  heatColors: Float32Array | null;
  modelColors: Float32Array | null;
}

/** Point marker radius and its halo, metres. */
const POINT_RADIUS = 0.0016;
const HALO_RADIUS = 0.0032;
/** Markers float this far above the skin so they never z-fight with it. */
const POINT_LIFT = 0.0006;
/** Pick radius around a point marker, CSS px (touch gets more). */
const POINT_PICK_PX = 16;
const POINT_PICK_PX_TOUCH = 24;
const MIN_PICK_OPACITY = 0.1;
const SKIN_BLOCKS_PICK_OPACITY = 0.6;

const PACK_LAYERS: readonly LayerId[] = LAYER_IDS.filter((l) => l !== 'skin' && l !== 'planned_points');

/**
 * The Studio's WebGL 2 engine on three.js. Framework-agnostic: React (or anything else) drives it through
 * methods and listens to `subscribe` for the screen positions callouts need.
 *
 * Performance: renders on demand only (no loop while idle), caps the pixel ratio, picks the level of detail by
 * projected size, reuses every per-frame object, shares materials, merges each anatomy layer into one draw call
 * and uploads textures once. It survives a lost WebGL context and restores itself.
 */
export class FaceViewer {
  static isSupported(): boolean {
    if (typeof document === 'undefined') return false;
    try {
      const probe = document.createElement('canvas');
      const gl = probe.getContext('webgl2');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return gl !== null;
    } catch {
      return false;
    }
  }

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(CAMERA_FOV_DEG, 1, 0.005, 5);
  private readonly input: OrbitInput;
  private readonly resizeObserver: ResizeObserver;
  private readonly options: FaceViewerOptions;
  private readonly reducedMotion: boolean;
  private readonly coarsePointer: boolean;

  private status: ViewerStatus = 'loading';
  private disposed = false;
  private contextLost = false;
  private frameHandle = 0;
  private loadGeneration = 0;

  private head: HeadEntry | null = null;
  private readonly layers = new Map<LayerId, LayerEntry>();
  private readonly layerVisible = new Map<LayerId, boolean>();
  private readonly layerOpacity = new Map<LayerId, number>();
  private wireframe = false;
  private heatValues: Float32Array | null = null;
  private heatRange = 2;
  private simulation: Float32Array | null = null;
  private currentLod = -1;

  // Camera
  private readonly orbit: OrbitState = {
    azimuth: 0,
    elevation: 0,
    distance: 1,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
  };
  private readonly animFrom: OrbitState = { ...this.orbit };
  private readonly animTo: OrbitState = { ...this.orbit };
  private limits: OrbitLimits = { minDistance: 0.1, maxDistance: 3, maxElevation: 1.4 };
  private animStart = -1;
  private animKind: 'none' | 'ease' | 'turntable' = 'none';
  private turntableStart = 0;
  private width = 1;
  private height = 1;

  // Shared materials and helpers
  private readonly heatMaterial = createHeatMaterial();
  private readonly wireMaterial = createWireframeMaterial();
  private readonly pointMaterial = createPointMaterial();
  private readonly haloMaterial = createHaloMaterial();
  private readonly outlineMaterial = createOutlineMaterial();
  private wireMesh: Mesh | null = null;
  private outlineMesh: Mesh | null = null;
  private selected: { layerId: LayerId; structureId: string } | null = null;

  // Planned points
  private readonly pointGeometry = new SphereGeometry(POINT_RADIUS, 16, 12);
  private readonly haloGeometry = new SphereGeometry(HALO_RADIUS, 16, 12);
  private pointMesh: InstancedMesh | null = null;
  private haloMesh: InstancedMesh | null = null;
  private points: readonly PlannedPointView[] = [];
  private pointData = new Float32Array(0);
  private highlighted: string | null = null;

  // Tracked anchors and the frame emitted to listeners
  private tracked: readonly TrackedAnchor[] = [];
  private trackedData = new Float32Array(0);
  private readonly listeners = new Set<FrameListener>();
  private frameInfo: MutableFrame = {
    version: 0,
    width: 0,
    height: 0,
    headX: 0,
    headY: 0,
    headRadius: 0,
    ids: [],
    x: new Float32Array(0),
    y: new Float32Array(0),
    visible: new Uint8Array(0),
  };
  private projectionDirty = true;

  // Scratch objects (no allocation per frame)
  private readonly v1 = new Vector3();
  private readonly camPos: [number, number, number] = [0, 0, 0];
  private readonly hit: RayHit = { triangle: -1, t: 0, u: 0, v: 0 };
  private readonly matrix = new Matrix4();
  private readonly quaternion = new Quaternion();
  private readonly scale = new Vector3();
  private readonly color = new Color();
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    options: FaceViewerOptions,
  ) {
    this.options = options;
    const context = canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!context) throw new WebGL2UnavailableError();
    this.renderer = new WebGLRenderer({ canvas, context });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setClearColor(
      new Color(options.background ?? '#0A0B0F'),
      options.background === null ? 0 : 1,
    );
    const media = (query: string) => typeof matchMedia === 'function' && matchMedia(query).matches;
    this.reducedMotion = options.reducedMotion ?? media('(prefers-reduced-motion: reduce)');
    this.coarsePointer = media('(pointer: coarse)');
    const cap =
      options.maxPixelRatio ??
      pixelRatioCap(this.coarsePointer, Math.min(screen.width || 0, screen.height || 0));
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, cap));

    const hemi = new HemisphereLight('#f6eee8', '#221d2a', 1.35);
    const key = new DirectionalLight('#fff4ea', 2.2);
    key.position.set(-0.6, 0.8, 1.2);
    const fill = new DirectionalLight('#dfe3ff', 0.7);
    fill.position.set(0.9, 0.1, 0.8);
    const rim = new DirectionalLight('#f2b9ca', 1.1);
    rim.position.set(0.2, 0.6, -1.2);
    this.scene.add(hemi, key, fill, rim);

    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    this.input = new OrbitInput(canvas, {
      orbitBy: (dx, dy) => this.userMove(() => dragOrbit(this.orbit, dx, dy, this.width)),
      panBy: (dx, dy) => this.userMove(() => panState(this.orbit, dx, dy, this.height)),
      zoomBy: (factor) => this.userMove(() => zoomState(this.orbit, factor)),
      orbitStep: (dAz, dEl) =>
        this.userMove(() => {
          this.orbit.azimuth += dAz;
          this.orbit.elevation += dEl;
        }),
      reset: () => this.setCameraPreset('front'),
      tap: (x, y) => this.options.onTap?.(x, y),
      interact: () => this.options.onInteract?.(),
    });
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  // ---------------------------------------------------------------- loading

  /** Loads a head (StudioHead with its companion files, or a GLB). Replaces the current head and its layers. */
  async loadHead(source: StudioHead | ArrayBuffer, signal?: AbortSignal): Promise<HeadInfo> {
    this.assertAlive();
    const generation = ++this.loadGeneration;
    this.setStatus('loading');
    const warnings: string[] = [];
    try {
      const studio = source instanceof ArrayBuffer ? null : source;
      const data = studio ? await fetchBinary(studio.headUrl, signal) : (source as ArrayBuffer);
      const gltf = await parseGltf(data);
      if (generation !== this.loadGeneration || this.disposed) {
        disposeObject(gltf.scene);
        throw new SupersededError();
      }
      const entry = this.buildHead(gltf.scene);
      if (studio?.regionsUrl && studio.regionMapUrl) {
        try {
          const [json, bytes] = await Promise.all([
            fetchJson(studio.regionsUrl, signal),
            fetchBinary(studio.regionMapUrl, signal),
          ]);
          entry.regions = parseRegions(json, bytes, entry.model.vertexCount);
        } catch (error) {
          if (isAbort(error)) throw error;
          warnings.push('regions');
        }
      }
      if (studio?.anchorsUrl) {
        try {
          entry.structureAnchors = this.placeAnchors(entry.model, await fetchJson(studio.anchorsUrl, signal));
        } catch (error) {
          if (isAbort(error)) throw error;
          warnings.push('anchors');
        }
      }
      if (generation !== this.loadGeneration || this.disposed) {
        disposeObject(entry.root);
        throw new SupersededError();
      }
      this.installHead(entry);
      this.setStatus('ready');
      return {
        vertexCount: entry.model.vertexCount,
        regions: entry.regions,
        structureAnchors: entry.structureAnchors,
        extras: gltf.scenes[0]?.userData ?? {},
        warnings,
      };
    } catch (error) {
      if (generation === this.loadGeneration && !isAbort(error)) this.setStatus('error');
      throw error;
    }
  }

  /** Region map for a head given as a GLB (the StudioHead path loads it automatically). */
  loadRegions(document: unknown, vertexRegion: ArrayBuffer | ArrayBufferView): RegionMap {
    const head = this.requireHead();
    head.regions = parseRegions(document, vertexRegion, head.model.vertexCount);
    return head.regions;
  }

  /** Engine anchors (anchors.json) for a head given as a GLB. */
  loadAnchors(document: unknown): readonly StructureAnchor[] {
    const head = this.requireHead();
    head.structureAnchors = this.placeAnchors(head.model, document);
    return head.structureAnchors;
  }

  private placeAnchors(model: ModelMesh, document: unknown): StructureAnchor[] {
    const file = parseAnchorsFile(document);
    const out: StructureAnchor[] = [];
    for (const a of file.anchors) {
      const closest = anchorFromPoint(model, a.surfacePoint, a.depthMm);
      if (!closest) continue;
      out.push({
        id: a.id,
        layer: a.layer,
        structure: a.structure,
        label: a.label,
        technique: a.technique,
        riskLevel: a.riskLevel,
        depthMm: a.depthMm,
        anchor: closest.anchor,
      });
    }
    return out;
  }

  private buildHead(root: Object3D): HeadEntry {
    let lodGroup: Object3D | null = null;
    root.traverse((o) => {
      if (!lodGroup && (o.userData as Partial<LodGroupData>).msftLod) lodGroup = o;
    });
    const levels: Mesh[] = [];
    let coverage: readonly number[] | null = null;
    if (lodGroup) {
      const group: Object3D = lodGroup;
      coverage = (group.userData as LodGroupData).screenCoverage;
      for (const child of group.children) {
        const mesh = firstMesh(child);
        if (mesh) levels.push(mesh);
      }
    } else {
      const mesh = firstMesh(root);
      if (mesh) levels.push(mesh);
    }
    const lod0 = levels.find((m) => m.geometry.getAttribute('_model_vertex') !== undefined);
    if (!lod0) throw new Error('the head file has no LOD0 with _MODEL_VERTEX');
    const geometry = lod0.geometry;
    const position = geometry.getAttribute('position') as BufferAttribute;
    const normal = geometry.getAttribute('normal') as BufferAttribute | undefined;
    const modelAttr = geometry.getAttribute('_model_vertex') as BufferAttribute;
    const gltfCount = position.count;
    const gltfToModel = new Uint32Array(gltfCount);
    let max = 0;
    for (let i = 0; i < gltfCount; i++) {
      const m = Math.round(modelAttr.getX(i));
      gltfToModel[i] = m;
      if (m > max) max = m;
    }
    const index = geometry.getIndex();
    const positionArray = position.array as Float32Array;
    const model = buildModelMesh(positionArray, gltfToModel, index ? index.array : null, max + 1);
    const positions = model.positions.slice();
    const normals = model.normals.slice();
    if (!normal) {
      // Normals for the glTF vertices from the model topology (no seams).
      const array = new Float32Array(gltfCount * 3);
      scatter(model.normals, gltfToModel, array);
      geometry.setAttribute('normal', new BufferAttribute(array, 3));
    }
    const skinMaterial = lod0.material as MeshStandardMaterial;
    skinMaterial.userData.keepDepthWrite = true;
    skinMaterial.polygonOffset = true;
    skinMaterial.polygonOffsetFactor = 1;
    skinMaterial.polygonOffsetUnits = 1;
    const textures: Texture[] = [];
    for (const level of levels) {
      level.renderOrder = LAYER_RENDER_ORDER.skin;
      const materials = Array.isArray(level.material) ? level.material : [level.material];
      for (const material of materials) {
        for (const value of Object.values(material) as unknown[]) {
          if (value instanceof Texture && !textures.includes(value as Texture))
            textures.push(value as Texture);
        }
      }
    }
    geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere!;
    return {
      root,
      levels,
      coverage,
      lod0,
      skinMaterial,
      gltfToModel,
      gltfCount,
      basePositions: positionArray.slice(),
      baseNormals: (geometry.getAttribute('normal').array as Float32Array).slice(),
      model,
      positions,
      normals,
      bvh: new MeshBvh(positions, model.triangles),
      bounds: { center: [sphere.center.x, sphere.center.y, sphere.center.z], radius: sphere.radius },
      textures,
      regions: null,
      structureAnchors: [],
      heatColors: null,
      modelColors: null,
    };
  }

  private installHead(entry: HeadEntry) {
    this.removeHead();
    for (const id of [...this.layers.keys()]) this.unloadLayer(id);
    this.head = entry;
    this.scene.add(entry.root);
    for (const texture of entry.textures) this.renderer.initTexture(texture);
    this.wireMesh = new Mesh(entry.lod0.geometry, this.wireMaterial);
    this.wireMesh.renderOrder = WIREFRAME_ORDER;
    this.wireMesh.visible = this.wireframe;
    this.scene.add(this.wireMesh);
    this.currentLod = -1;
    this.applySkinState();
    if (this.heatValues) this.applyHeatMap();
    if (this.simulation) this.applySimulation();
    this.updatePoints();
    this.recomputeTracked();
    this.setCameraPreset('front', true);
  }

  private removeHead() {
    const head = this.head;
    if (!head) return;
    this.scene.remove(head.root);
    if (this.wireMesh) this.scene.remove(this.wireMesh);
    this.wireMesh = null;
    disposeObject(head.root);
    this.head = null;
  }

  /** Loads an installed anatomy layer (one node per structure), merged into one draw call. */
  async loadLayer(id: LayerId, source: string | ArrayBuffer, signal?: AbortSignal): Promise<LayerInfo> {
    this.assertAlive();
    if (!PACK_LAYERS.includes(id)) throw new Error(`${id} is not an anatomy pack layer`);
    const generation = this.loadGeneration;
    const data = typeof source === 'string' ? await fetchBinary(source, signal) : source;
    const gltf = await parseGltf(data);
    if (generation !== this.loadGeneration || this.disposed) {
      disposeObject(gltf.scene);
      throw new SupersededError();
    }
    const json = gltf.parser.json as { nodes?: { name?: string }[] };
    const parts: { geometry: BufferGeometry; info: StructureInfo }[] = [];
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      const nodeIndex = gltf.parser.associations.get(object)?.nodes;
      const node = nodeIndex === undefined ? undefined : json.nodes?.[nodeIndex];
      const extras = object.userData as { label?: unknown; notes?: unknown; kind?: unknown };
      const structureId = node?.name ?? object.name;
      const label = isLabel(extras.label) ? extras.label : { 'pt-BR': structureId };
      const geometry = (object.geometry as BufferGeometry).clone().applyMatrix4(object.matrixWorld);
      parts.push({
        geometry,
        info: {
          id: structureId,
          label,
          notes: readNotes(extras.notes, this.options.locale ?? 'pt-BR'),
          kind: typeof extras.kind === 'string' ? extras.kind : null,
        },
      });
    });
    const sceneExtras = gltf.scenes[0]?.userData as { estimated?: unknown } | undefined;
    disposeObject(gltf.scene);
    const merged = mergeParts(parts);
    for (const p of parts) p.geometry.dispose();
    const material: Material =
      id === 'risk_zones' ? createHatchMaterial(this.renderer.getPixelRatio()) : createLayerMaterial(id);
    const mesh = new Mesh(merged.geometry, material);
    mesh.renderOrder = LAYER_RENDER_ORDER[id];
    mesh.name = `layer:${id}`;
    const info: LayerInfo = {
      id,
      structures: merged.ranges.map((r) => r.info),
      estimated: sceneExtras?.estimated !== false,
    };
    this.unloadLayer(id);
    this.layers.set(id, { id, mesh, material, ranges: merged.ranges, info });
    this.scene.add(mesh);
    this.applyLayerState(id);
    this.requestRender();
    return info;
  }

  unloadLayer(id: LayerId) {
    const entry = this.layers.get(id);
    if (!entry) return;
    this.scene.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    entry.material.dispose();
    this.layers.delete(id);
    if (this.selected?.layerId === id) this.setSelectedStructure(null);
    this.requestRender();
  }

  // ---------------------------------------------------------------- layers and display

  setLayerVisible(id: LayerId, visible: boolean) {
    this.layerVisible.set(id, visible);
    this.applyLayerState(id);
  }

  /** Opacity 0–1. */
  setLayerOpacity(id: LayerId, opacity: number) {
    this.layerOpacity.set(id, Math.min(1, Math.max(0, opacity)));
    this.applyLayerState(id);
  }

  /** "Zonas de risco": the hatched risk-zone layer of the anatomy pack. */
  setRiskZones(visible: boolean) {
    this.setLayerVisible('risk_zones', visible);
  }

  /** "Malha do escaneamento": shows the scan's triangles (always at full detail). */
  setMeshWireframe(on: boolean) {
    this.wireframe = on;
    if (this.wireMesh) this.wireMesh.visible = on;
    this.requestRender();
  }

  private visibleOf(id: LayerId) {
    return this.layerVisible.get(id) ?? true;
  }

  private opacityOf(id: LayerId) {
    return this.layerOpacity.get(id) ?? 1;
  }

  private applyLayerState(id: LayerId) {
    if (id === 'skin') {
      this.applySkinState();
    } else if (id === 'planned_points') {
      if (this.pointMesh) this.pointMesh.visible = this.visibleOf(id);
      if (this.haloMesh) this.haloMesh.visible = this.visibleOf(id);
      this.projectionDirty = true;
    } else {
      const entry = this.layers.get(id);
      if (entry) {
        const opacity = this.opacityOf(id);
        entry.mesh.visible = this.visibleOf(id) && opacity > 0;
        if ('uniforms' in entry.material) {
          (entry.material as ShaderMaterial).uniforms.uOpacity!.value = opacity;
        } else {
          applyOpacity(entry.material, opacity);
        }
      }
    }
    this.requestRender();
  }

  private applySkinState() {
    const head = this.head;
    if (!head) return;
    const visible = this.visibleOf('skin');
    const opacity = this.opacityOf('skin');
    head.root.visible = visible && opacity > 0;
    applyOpacity(head.skinMaterial, opacity);
    applyOpacity(this.heatMaterial, opacity);
    this.heatMaterial.depthWrite = true;
    this.projectionDirty = true;
    this.requestRender();
  }

  // ---------------------------------------------------------------- heat map and simulation

  /** Beauty Evolution heat map: one displacement (mm) per model vertex, or null to show the skin again. */
  setHeatMap(values: Float32Array | null, rangeMm = 2) {
    this.heatValues = values;
    this.heatRange = rangeMm;
    this.applyHeatMap();
  }

  private applyHeatMap() {
    const head = this.head;
    if (!head) return;
    const geometry = head.lod0.geometry;
    const values = this.heatValues;
    if (!values) {
      head.lod0.material = head.skinMaterial;
      this.requestRender();
      return;
    }
    if (values.length !== head.model.vertexCount) throw new RangeError('one heat value per model vertex');
    head.modelColors ??= new Float32Array(head.model.vertexCount * 3);
    head.heatColors ??= new Float32Array(head.gltfCount * 3);
    heatMapColors(values, { rangeMm: this.heatRange, linear: true }, head.modelColors);
    scatter(head.modelColors, head.gltfToModel, head.heatColors);
    const existing = geometry.getAttribute('color') as BufferAttribute | undefined;
    if (existing && existing.array === head.heatColors) existing.needsUpdate = true;
    else geometry.setAttribute('color', new BufferAttribute(head.heatColors, 3));
    head.lod0.material = this.heatMaterial;
    this.requestRender();
  }

  /** Illustrative deformation: one displacement (mm, along the normal) per model vertex, or null. */
  setSimulation(displacementMm: Float32Array | null) {
    this.simulation = displacementMm;
    this.applySimulation();
  }

  private applySimulation() {
    const head = this.head;
    if (!head) return;
    const geometry = head.lod0.geometry;
    const position = geometry.getAttribute('position') as BufferAttribute;
    const normal = geometry.getAttribute('normal') as BufferAttribute;
    const d = this.simulation;
    if (!d) {
      (position.array as Float32Array).set(head.basePositions);
      (normal.array as Float32Array).set(head.baseNormals);
      head.positions.set(head.model.positions);
      head.normals.set(head.model.normals);
    } else {
      if (d.length !== head.model.vertexCount) throw new RangeError('one displacement per model vertex');
      displaceAlongNormals(head.model, d, head.positions);
      computeVertexNormals(head.positions, head.model.triangles, head.model.vertexCount, head.normals);
      scatter(head.positions, head.gltfToModel, position.array as Float32Array);
      scatter(head.normals, head.gltfToModel, normal.array as Float32Array);
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
    geometry.computeBoundingSphere();
    head.bvh.refit(head.positions);
    this.updatePoints();
    this.recomputeTracked();
    this.requestRender();
  }

  /** Whether the image currently shows illustrative or comparative content (watermarked on export). */
  get showsIllustration(): boolean {
    return this.simulation !== null || this.heatValues !== null;
  }

  // ---------------------------------------------------------------- planned points and selection

  setPlannedPoints(points: readonly PlannedPointView[]) {
    this.points = points;
    this.updatePoints();
  }

  setHighlightedPoint(id: string | null) {
    this.highlighted = id;
    this.updatePoints();
  }

  /** Outlines one structure of a loaded layer (null clears). */
  setSelectedStructure(selection: { layerId: LayerId; structureId: string } | null) {
    this.selected = selection;
    if (this.outlineMesh) {
      this.scene.remove(this.outlineMesh);
      this.outlineMesh = null;
    }
    if (selection) {
      const entry = this.layers.get(selection.layerId);
      const range = entry?.ranges.find((r) => r.info.id === selection.structureId);
      if (entry && range) {
        // Same geometry, restricted to the structure's triangles: no copy.
        const outline = new Mesh(entry.mesh.geometry, this.outlineMaterial);
        outline.renderOrder = OUTLINE_ORDER;
        outline.onBeforeRender = (_r, _s, _c, geometry) =>
          geometry.setDrawRange(range.start * 3, range.count * 3);
        outline.onAfterRender = (_r, _s, _c, geometry) => geometry.setDrawRange(0, Infinity);
        this.outlineMesh = outline;
        this.scene.add(outline);
      }
    }
    this.requestRender();
  }

  private updatePoints() {
    const head = this.head;
    const points = this.points;
    if (this.pointData.length < points.length * ANCHOR_STRIDE)
      this.pointData = new Float32Array(points.length * ANCHOR_STRIDE);
    const capacity = this.pointMesh?.instanceMatrix.count ?? 0;
    if (!this.pointMesh || capacity < points.length) {
      const size = Math.max(8, 2 ** Math.ceil(Math.log2(Math.max(1, points.length))));
      if (this.pointMesh) {
        this.scene.remove(this.pointMesh, this.haloMesh!);
        this.pointMesh.dispose();
        this.haloMesh!.dispose();
      }
      this.pointMesh = new InstancedMesh(this.pointGeometry, this.pointMaterial, size);
      this.haloMesh = new InstancedMesh(this.haloGeometry, this.haloMaterial, size);
      this.pointMesh.renderOrder = LAYER_RENDER_ORDER.planned_points;
      this.haloMesh.renderOrder = LAYER_RENDER_ORDER.planned_points + 1;
      this.pointMesh.frustumCulled = false;
      this.haloMesh.frustumCulled = false;
      this.scene.add(this.pointMesh, this.haloMesh);
    }
    const pointMesh = this.pointMesh;
    const haloMesh = this.haloMesh!;
    let n = 0;
    if (head) {
      for (let i = 0; i < points.length; i++) {
        const point = points[i]!;
        const offset = i * ANCHOR_STRIDE;
        const valid =
          isAnchorOnHead(point.anchor, head.model.vertexCount) &&
          evaluateAnchor(head.positions, head.normals, point.anchor, this.pointData, offset);
        if (!valid) continue;
        const d = this.pointData;
        const highlighted = point.id === this.highlighted;
        this.v1.set(
          d[offset]! + d[offset + 3]! * POINT_LIFT,
          d[offset + 1]! + d[offset + 4]! * POINT_LIFT,
          d[offset + 2]! + d[offset + 5]! * POINT_LIFT,
        );
        const s = highlighted ? 1.6 : point.status === 'applied' ? 0.85 : 1;
        this.scale.set(s, s, s);
        this.matrix.compose(this.v1, this.quaternion.identity(), this.scale);
        pointMesh.setMatrixAt(n, this.matrix);
        this.scale.setScalar(highlighted ? 1.9 : 1);
        this.matrix.compose(this.v1, this.quaternion, this.scale);
        haloMesh.setMatrixAt(n, this.matrix);
        this.color.set(PRODUCT_COLORS[point.productKind]);
        pointMesh.setColorAt(n, this.color);
        haloMesh.setColorAt(n, this.color);
        n++;
      }
    }
    pointMesh.count = n;
    haloMesh.count = n;
    pointMesh.instanceMatrix.needsUpdate = true;
    haloMesh.instanceMatrix.needsUpdate = true;
    if (pointMesh.instanceColor) pointMesh.instanceColor.needsUpdate = true;
    if (haloMesh.instanceColor) haloMesh.instanceColor.needsUpdate = true;
    const visible = this.visibleOf('planned_points');
    pointMesh.visible = visible;
    haloMesh.visible = visible;
    this.projectionDirty = true;
    this.requestRender();
  }

  // ---------------------------------------------------------------- tracked anchors (callouts)

  /** Anchors whose screen positions callouts need (planned points, structure anchors). */
  setTrackedAnchors(items: readonly TrackedAnchor[]) {
    this.tracked = items;
    const n = items.length;
    this.trackedData = new Float32Array(n * ANCHOR_STRIDE);
    this.frameInfo = {
      version: this.frameInfo.version,
      width: this.width,
      height: this.height,
      headX: this.frameInfo.headX,
      headY: this.frameInfo.headY,
      headRadius: this.frameInfo.headRadius,
      ids: items.map((i) => i.id),
      x: new Float32Array(n),
      y: new Float32Array(n),
      visible: new Uint8Array(n),
    };
    this.recomputeTracked();
  }

  /** Listens to screen positions of the tracked anchors; returns the unsubscribe function. */
  subscribe(listener: FrameListener): () => void {
    this.listeners.add(listener);
    this.projectionDirty = true;
    this.requestRender();
    return () => this.listeners.delete(listener);
  }

  private recomputeTracked() {
    const head = this.head;
    for (let i = 0; i < this.tracked.length; i++) {
      const anchor = this.tracked[i]!.anchor;
      const ok =
        head !== null &&
        isAnchorOnHead(anchor, head.model.vertexCount) &&
        evaluateAnchor(head.positions, head.normals, anchor, this.trackedData, i * ANCHOR_STRIDE);
      if (!ok) this.trackedData.fill(Number.NaN, i * ANCHOR_STRIDE, (i + 1) * ANCHOR_STRIDE);
    }
    this.projectionDirty = true;
    this.requestRender();
  }

  private emitFrame() {
    const info = this.frameInfo;
    info.width = this.width;
    info.height = this.height;
    const head = this.head;
    if (head) {
      const [hx, hy, hz] = head.bounds.center;
      this.v1.set(hx, hy, hz).project(this.camera);
      info.headX = ((this.v1.x + 1) / 2) * this.width;
      info.headY = ((1 - this.v1.y) / 2) * this.height;
      const distance = Math.max(
        1e-6,
        Math.hypot(this.camPos[0] - hx, this.camPos[1] - hy, this.camPos[2] - hz),
      );
      info.headRadius =
        (head.bounds.radius / (distance * Math.tan((CAMERA_FOV_DEG * Math.PI) / 360))) * (this.height / 2);
    }
    const occlude = head !== null && head.root.visible && this.opacityOf('skin') >= SKIN_BLOCKS_PICK_OPACITY;
    const [cx, cy, cz] = this.camPos;
    for (let i = 0; i < info.ids.length; i++) {
      const o = i * ANCHOR_STRIDE;
      const d = this.trackedData;
      const px = d[o]!;
      const py = d[o + 1]!;
      const pz = d[o + 2]!;
      if (!Number.isFinite(px)) {
        info.visible[i] = 0;
        continue;
      }
      this.v1.set(px, py, pz).project(this.camera);
      info.x[i] = ((this.v1.x + 1) / 2) * this.width;
      info.y[i] = ((1 - this.v1.y) / 2) * this.height;
      const facing = d[o + 3]! * (cx - px) + d[o + 4]! * (cy - py) + d[o + 5]! * (cz - pz) > 0;
      const inView = this.v1.z > -1 && this.v1.z < 1;
      let visible = facing && inView;
      if (visible && occlude) {
        const lift = 0.0003;
        visible = !head.bvh.occluded(
          cx,
          cy,
          cz,
          px + d[o + 3]! * lift,
          py + d[o + 4]! * lift,
          pz + d[o + 5]! * lift,
          this.hit,
        );
      }
      info.visible[i] = visible ? 1 : 0;
    }
    info.version++;
    for (const listener of this.listeners) listener(info);
  }

  getTrackedFrame(): ViewerFrame {
    return this.frameInfo;
  }

  getModelMesh(): ModelMesh | null {
    return this.head?.model ?? null;
  }

  getRegions(): RegionMap | null {
    return this.head?.regions ?? null;
  }

  getStructureAnchors(): readonly StructureAnchor[] {
    return this.head?.structureAnchors ?? [];
  }

  getLayerInfo(id: LayerId): LayerInfo | null {
    return this.layers.get(id)?.info ?? null;
  }

  // ---------------------------------------------------------------- picking

  /** What is under a canvas point (CSS px): a planned point, an anatomy structure or the skin surface. */
  pick(x: number, y: number, options: PickOptions = {}): PickResult | null {
    const head = this.head;
    if (!head) return null;
    const targets = options.targets ?? ['point', 'structure', 'surface'];
    this.updateCamera();
    const [cx, cy, cz] = this.camPos;
    if (targets.includes('point') && this.visibleOf('planned_points') && this.points.length > 0) {
      const radius = this.coarsePointer ? POINT_PICK_PX_TOUCH : POINT_PICK_PX;
      let best: string | null = null;
      let bestDistance = radius;
      for (let i = 0; i < this.points.length; i++) {
        const o = i * ANCHOR_STRIDE;
        const d = this.pointData;
        if (!Number.isFinite(d[o])) continue;
        this.v1.set(d[o]!, d[o + 1]!, d[o + 2]).project(this.camera);
        const sx = ((this.v1.x + 1) / 2) * this.width;
        const sy = ((1 - this.v1.y) / 2) * this.height;
        const distance = Math.hypot(sx - x, sy - y);
        if (distance > bestDistance) continue;
        const facing =
          d[o + 3]! * (cx - d[o]!) + d[o + 4]! * (cy - d[o + 1]!) + d[o + 5]! * (cz - d[o + 2]!) > 0;
        if (!facing) continue;
        best = this.points[i]!.id;
        bestDistance = distance;
      }
      if (best) return { kind: 'point', id: best };
    }
    this.ndc.set((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const { origin, direction } = this.raycaster.ray;
    const skinHit =
      head.root.visible && this.opacityOf('skin') > 0
        ? head.bvh.raycast(origin.x, origin.y, origin.z, direction.x, direction.y, direction.z, this.hit)
        : null;
    const skinT = skinHit ? skinHit.t : Infinity;
    const skinTriangle = skinHit ? skinHit.triangle : -1;
    const skinU = skinHit ? skinHit.u : 0;
    const skinV = skinHit ? skinHit.v : 0;
    if (targets.includes('structure')) {
      const skinBlocks = this.opacityOf('skin') >= SKIN_BLOCKS_PICK_OPACITY && head.root.visible;
      let best: { entry: LayerEntry; t: number; face: number; point: Vector3 } | null = null;
      for (const entry of this.layers.values()) {
        if (!entry.mesh.visible || this.opacityOf(entry.id) < MIN_PICK_OPACITY) continue;
        const hits = this.raycaster.intersectObject(entry.mesh, false);
        const first = hits[0];
        if (
          first &&
          first.faceIndex !== undefined &&
          first.faceIndex !== null &&
          (!best || first.distance < best.t)
        ) {
          best = { entry, t: first.distance, face: first.faceIndex, point: first.point };
        }
      }
      if (best && (!skinBlocks || best.t <= skinT + 1e-4)) {
        const range = findRange(best.entry.ranges, best.face);
        if (range) {
          const surface = anchorFromPoint(head.model, [best.point.x, best.point.y, best.point.z]);
          const locale = this.options.locale ?? 'pt-BR';
          return {
            kind: 'structure',
            layerId: best.entry.id,
            structureId: range.info.id,
            label: localizedLabel(range.info.label, locale),
            ...(range.info.notes ? { notes: range.info.notes } : {}),
            depthMm: surface ? Math.round(surface.distance * 10000) / 10 : 0,
          };
        }
      }
    }
    if (targets.includes('surface') && skinTriangle >= 0) {
      const tris = head.model.triangles;
      const anchor = anchorFromModelTriangle(
        tris[skinTriangle * 3]!,
        tris[skinTriangle * 3 + 1]!,
        tris[skinTriangle * 3 + 2]!,
        skinU,
        skinV,
      );
      const regionId = head.regions ? anchorRegion(anchor, head.regions) : null;
      return { kind: 'surface', anchor, ...(regionId ? { regionId } : {}) };
    }
    return null;
  }

  // ---------------------------------------------------------------- camera

  /** Moves to a preset with an eased transition (instant with reduced motion); `orbit` turns once around. */
  setCameraPreset(preset: CameraPreset, instant = false) {
    const head = this.head;
    if (!head) return;
    const aspect = this.width / this.height;
    this.limits = orbitLimits(head.bounds, aspect);
    if (preset === 'orbit') {
      Object.assign(this.animFrom, this.orbit);
      this.turntableStart = this.orbit.azimuth;
      this.animKind = 'turntable';
      this.animStart = -1;
      this.requestRender();
      return;
    }
    const target = presetState(preset, head.bounds, aspect);
    if (instant || this.reducedMotion) {
      Object.assign(this.orbit, target);
      this.animKind = 'none';
    } else {
      Object.assign(this.animFrom, this.orbit);
      Object.assign(this.animTo, target);
      this.animKind = 'ease';
      this.animStart = -1;
    }
    this.requestRender();
  }

  /** Zooms by a factor (< 1 = closer), within the limits. */
  zoomBy(factor: number) {
    this.userMove(() => zoomState(this.orbit, factor));
  }

  /** Stops a running turntable or transition where it is. */
  stopCameraAnimation() {
    this.animKind = 'none';
  }

  private userMove(change: () => void) {
    this.animKind = 'none';
    change();
    clampState(this.orbit, this.limits);
    this.requestRender();
  }

  private updateCamera() {
    cameraPosition(this.orbit, this.camPos);
    this.camera.position.set(this.camPos[0], this.camPos[1], this.camPos[2]);
    this.camera.lookAt(this.orbit.targetX, this.orbit.targetY, this.orbit.targetZ);
    this.camera.updateMatrixWorld();
  }

  // ---------------------------------------------------------------- rendering

  /** Schedules one frame (render on demand: nothing runs while idle). */
  requestRender() {
    if (this.frameHandle || this.disposed || this.contextLost) return;
    this.frameHandle = requestAnimationFrame(this.frame);
  }

  private readonly frame = (time: number) => {
    this.frameHandle = 0;
    if (this.disposed || this.contextLost) return;
    let animating = false;
    if (this.animKind !== 'none') {
      if (this.animStart < 0) this.animStart = time;
      const elapsed = time - this.animStart;
      if (this.animKind === 'ease') {
        const t = elapsed / PRESET_DURATION_MS;
        lerpState(this.animFrom, this.animTo, t, this.orbit);
        animating = t < 1;
      } else {
        const duration = this.reducedMotion ? ORBIT_DURATION_MS * 2 : ORBIT_DURATION_MS;
        this.orbit.azimuth = orbitAzimuth(this.turntableStart, elapsed, duration);
        animating = elapsed < duration;
      }
      if (!animating) this.animKind = 'none';
      this.projectionDirty = true;
    }
    this.renderNow();
    if (animating) this.requestRender();
  };

  private cameraKey = new Float64Array(7);

  private renderNow() {
    this.updateCamera();
    const head = this.head;
    if (head) {
      const forced = this.wireframe || this.heatValues !== null || this.simulation !== null;
      const dx = this.camPos[0] - head.bounds.center[0];
      const dy = this.camPos[1] - head.bounds.center[1];
      const dz = this.camPos[2] - head.bounds.center[2];
      const coverage = screenCoverage(head.bounds.radius, Math.hypot(dx, dy, dz), CAMERA_FOV_DEG);
      const level = forced ? 0 : chooseLod(coverage, head.coverage, head.levels.length);
      if (level !== this.currentLod) {
        head.levels.forEach((mesh, i) => (mesh.visible = i === level));
        this.currentLod = level;
      }
    }
    this.renderer.render(this.scene, this.camera);
    const key = this.cameraKey;
    const o = this.orbit;
    const moved =
      key[0] !== o.azimuth ||
      key[1] !== o.elevation ||
      key[2] !== o.distance ||
      key[3] !== o.targetX ||
      key[4] !== o.targetY ||
      key[5] !== o.targetZ ||
      key[6] !== this.width * 100000 + this.height;
    if (moved) {
      key[0] = o.azimuth;
      key[1] = o.elevation;
      key[2] = o.distance;
      key[3] = o.targetX;
      key[4] = o.targetY;
      key[5] = o.targetZ;
      key[6] = this.width * 100000 + this.height;
    }
    if ((moved || this.projectionDirty) && this.listeners.size > 0) {
      this.projectionDirty = false;
      this.emitFrame();
    }
  }

  private resize() {
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.head) this.limits = orbitLimits(this.head.bounds, width / height);
    this.projectionDirty = true;
    this.requestRender();
  }

  /** The current view as an image; simulations and heat maps carry the burnt-in "simulação ilustrativa". */
  async screenshot(type = 'image/png', quality?: number): Promise<Blob> {
    this.assertAlive();
    if (this.contextLost) throw new Error('the 3D view is being restored');
    this.renderNow();
    const source = this.renderer.domElement;
    const out = document.createElement('canvas');
    out.width = source.width;
    out.height = source.height;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.fillStyle = this.options.background ?? '#0A0B0F';
    ctx.fillRect(0, 0, out.width, out.height);
    // Read in the same task as the render: the drawing buffer is not preserved.
    ctx.drawImage(source, 0, 0);
    if (this.showsIllustration) burnWatermark(ctx, out.width, out.height, this.options.watermarkText);
    return new Promise((resolve, reject) =>
      out.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('could not encode the image'))),
        type,
        quality,
      ),
    );
  }

  // ---------------------------------------------------------------- lifecycle

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
    this.setStatus('context-lost');
  };

  private readonly onContextRestored = () => {
    // three.js re-creates its GL state; geometry, textures and attributes are re-uploaded from the CPU copies.
    this.contextLost = false;
    this.currentLod = -1;
    this.projectionDirty = true;
    this.setStatus(this.head ? 'ready' : 'loading');
    this.requestRender();
  };

  private setStatus(status: ViewerStatus) {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus?.(status);
  }

  getStatus(): ViewerStatus {
    return this.status;
  }

  private assertAlive() {
    if (this.disposed) throw new Error('the viewer was disposed');
  }

  private requireHead(): HeadEntry {
    if (!this.head) throw new Error('load a head first');
    return this.head;
  }

  /** Releases every GPU resource, listener and observer. The canvas can then be removed. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.loadGeneration++;
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
    this.input.dispose();
    this.resizeObserver.disconnect();
    this.listeners.clear();
    for (const id of [...this.layers.keys()]) this.unloadLayer(id);
    if (this.outlineMesh) this.scene.remove(this.outlineMesh);
    this.removeHead();
    this.pointMesh?.dispose();
    this.haloMesh?.dispose();
    this.pointGeometry.dispose();
    this.haloGeometry.dispose();
    for (const material of [
      this.heatMaterial,
      this.wireMaterial,
      this.pointMaterial,
      this.haloMaterial,
      this.outlineMaterial,
    ]) {
      material.dispose();
    }
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.renderer.dispose();
    // Free the GPU memory now when the canvas is gone; a canvas that stays (React Strict Mode re-mount) keeps
    // its context so a new viewer can use it.
    if (!this.canvas.isConnected) this.renderer.forceContextLoss();
  }
}

// -------------------------------------------------------------------- helpers

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function isAnchorOnHead(anchor: { vertices: readonly number[] }, vertexCount: number): boolean {
  return anchor.vertices.every((v) => v >= 0 && v < vertexCount);
}

function firstMesh(object: Object3D): Mesh | null {
  let found: Mesh | null = null;
  object.traverse((o) => {
    if (!found && o instanceof Mesh) found = o;
  });
  return found;
}

/** Copies per-model-vertex triples to the glTF vertices (seam duplicates get the same value). */
function scatter(model: Float32Array, gltfToModel: Uint32Array, out: Float32Array) {
  for (let i = 0; i < gltfToModel.length; i++) {
    const m = gltfToModel[i]! * 3;
    out[i * 3] = model[m]!;
    out[i * 3 + 1] = model[m + 1]!;
    out[i * 3 + 2] = model[m + 2]!;
  }
}

function isLabel(value: unknown): value is LocalizedLabel {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)['pt-BR'] === 'string'
  );
}

function readNotes(value: unknown, locale: string): string | null {
  if (typeof value === 'string') return value || null;
  if (isLabel(value)) return localizedLabel(value, locale);
  return null;
}

function findRange(ranges: readonly StructureRange[], face: number): StructureRange | null {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid]!;
    if (face < r.start) hi = mid - 1;
    else if (face >= r.start + r.count) lo = mid + 1;
    else return r;
  }
  return null;
}

/** Merges structure geometries (positions, normals, indices) into one, recording each structure's triangles. */
function mergeParts(parts: readonly { geometry: BufferGeometry; info: StructureInfo }[]): {
  geometry: BufferGeometry;
  ranges: StructureRange[];
} {
  let vertexCount = 0;
  let indexCount = 0;
  for (const { geometry } of parts) {
    vertexCount += geometry.getAttribute('position').count;
    indexCount += geometry.getIndex()?.count ?? geometry.getAttribute('position').count;
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  const ranges: StructureRange[] = [];
  let vOffset = 0;
  let iOffset = 0;
  for (const { geometry, info } of parts) {
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    for (let i = 0; i < position.count; i++) {
      positions[(vOffset + i) * 3] = position.getX(i);
      positions[(vOffset + i) * 3 + 1] = position.getY(i);
      positions[(vOffset + i) * 3 + 2] = position.getZ(i);
      normals[(vOffset + i) * 3] = normal.getX(i);
      normals[(vOffset + i) * 3 + 1] = normal.getY(i);
      normals[(vOffset + i) * 3 + 2] = normal.getZ(i);
    }
    const index = geometry.getIndex();
    const count = index?.count ?? position.count;
    for (let k = 0; k < count; k++) indices[iOffset + k] = (index ? index.getX(k) : k) + vOffset;
    ranges.push({ start: iOffset / 3, count: count / 3, info });
    vOffset += position.count;
    iOffset += count;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  return { geometry, ranges };
}

/** Disposes geometries, materials and textures under an object. */
function disposeObject(root: Object3D) {
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const mesh = object as Mesh<BufferGeometry, Material | Material[]>;
    mesh.geometry.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      for (const value of Object.values(material) as unknown[])
        if (value instanceof Texture) (value as Texture).dispose();
      material.dispose();
    }
  });
}
