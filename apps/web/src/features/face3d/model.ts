/**
 * Shared vocabulary of the 3D features (Studio, Smart Face Map, Face AI, Beauty Evolution, AR mirror, capture).
 * Ids follow docs/brief/contracts.md §6 (layers) and §7 (face sources); they are also used by the API, the face
 * engine and the iOS app, so never rename them.
 */

export const FACE_SOURCES = ['patient_scan', 'patient_photos', 'model_female', 'model_male'] as const;
export type FaceSourceId = (typeof FACE_SOURCES)[number];

export const LAYER_IDS = [
  'skin',
  'fat',
  'smas_ligaments',
  'muscles',
  'arteries',
  'veins',
  'nerves',
  'bone',
  'risk_zones',
  'planned_points',
] as const;
export type LayerId = (typeof LAYER_IDS)[number];

/** Layers that come from a licensed anatomy pack (everything except the reconstructed skin and clinic data). */
export type PackLayerId = Exclude<LayerId, 'skin' | 'planned_points'>;
export const PACK_LAYER_IDS: readonly PackLayerId[] = LAYER_IDS.filter((l): l is PackLayerId => l !== 'skin' && l !== 'planned_points');

/**
 * `available`: always there (skin, planned points). `installed`: a licensed pack provides it.
 * `not_installed`: shown as "Em breve" and never faked. `incompatible`: the installed pack targets another head model.
 */
export type LayerStatus = 'available' | 'installed' | 'not_installed' | 'incompatible';

/** Anatomy legend colours of the Nacre design system (docs/brief/design.md). */
export const LAYER_COLORS: Record<LayerId, string> = {
  skin: '#E9C8B4',
  fat: '#EFB25E',
  smas_ligaments: '#C9C0EA',
  muscles: '#C65A5C',
  arteries: '#E0414C',
  veins: '#3F6FF0',
  nerves: '#E8B730',
  bone: '#E9DFCD',
  risk_zones: '#D9444E',
  planned_points: '#F6C9D6',
};

/** How a head was produced: TrueDepth scan (measured accuracy), photos (estimated) or a licensed built-in model. */
export type Fidelity = 'precise' | 'estimated' | 'reference';

export type Locale = 'pt-BR' | 'en' | 'es';
export type LocalizedLabel = Partial<Record<Locale, string>> & { 'pt-BR': string };

/** One renderable head with its warped anatomy, as served by the API (short-lived signed URLs). */
export interface StudioHead {
  readonly reconstructionId: string;
  readonly source: FaceSourceId;
  readonly fidelity: Fidelity;
  /** Precise scans only: RMS distance between the depth samples and the delivered surface. */
  readonly accuracyMm: number | null;
  readonly capturedAt: string | null;
  /** glTF 2.0 binary (EXT_meshopt_compression, EXT_texture_webp, MSFT_lod). Metres, +Y up, +Z out of the face. */
  readonly headUrl: string;
  /** Named anatomical points and the 468 MediaPipe points (engine `landmarks.json`). */
  readonly landmarksUrl: string | null;
  /** Engine `measurements.json`. */
  readonly measurementsUrl: string | null;
  /** Engine `regions.json` + `regions.u8` (one region index per model vertex). */
  readonly regionsUrl: string | null;
  readonly regionMapUrl: string | null;
  /** Per-layer status and, when installed, the warped layer GLB (one node per structure). */
  readonly layers: readonly { readonly id: LayerId; readonly status: LayerStatus; readonly url: string | null }[];
  /** Warped injection anchors and structure callouts (engine `anatomy/anchors.json`), when a pack is installed. */
  readonly anchorsUrl: string | null;
}

/** Product families of planned points (same ids as the iOS app's ProductKind). */
export type ProductKind = 'toxin' | 'filler' | 'biostimulator' | 'hyaluronidase' | 'other';
export type QuantityUnit = 'U' | 'ml' | 'vial';

/**
 * A point on the head surface, valid for every head of the same model topology (FLAME 2023 Open, 5023 vertices):
 * the three model vertices of the picked triangle (glTF LOD0 carries `_MODEL_VERTEX`, the model vertex index of
 * every glTF vertex), barycentric weights, and a depth below the skin along the interpolated normal.
 */
export interface SurfaceAnchor {
  readonly vertices: readonly [number, number, number];
  readonly barycentric: readonly [number, number, number];
  readonly depthMm: number;
}

/** Side of a treatment region (the subject's own left and right), as in the clinical record. */
export type PointSide = 'left' | 'right' | 'bilateral' | 'midline';

export interface PlannedPointView {
  readonly id: string;
  /** "T1", "F2"… (toxin points T, fillers F, biostimulator B, hyaluronidase H, other O). */
  readonly label: string;
  readonly regionId: string;
  readonly productKind: ProductKind;
  readonly productName: string | null;
  readonly quantity: { readonly value: number; readonly unit: QuantityUnit };
  readonly depth: string | null;
  readonly technique: string | null;
  readonly lotCode: string | null;
  readonly anchor: SurfaceAnchor;
  /** Muscle this point treats (for "Por que aqui?"). */
  readonly targetMuscleId: string | null;
  readonly status: 'planned' | 'applied';
  /** Side of the treatment region, when the point carries one (clinical records). */
  readonly side?: PointSide;
}

/** Point colour per product family (clinical palette of the design system). */
export const PRODUCT_COLORS: Record<ProductKind, string> = {
  toxin: '#7F6BE6',
  filler: '#2FAE98',
  biostimulator: '#C98A22',
  hyaluronidase: '#3F6FF0',
  other: '#9C99AA',
};

export const PRODUCT_LABEL_PREFIX: Record<ProductKind, string> = {
  toxin: 'T',
  filler: 'F',
  biostimulator: 'B',
  hyaluronidase: 'H',
  other: 'O',
};

/** Camera presets of the Studio's right rail. */
export type CameraPreset = 'front' | 'three_quarter' | 'profile' | 'orbit';

/** Face regions of the engine's `regions.json` (Beauty Evolution volumes, heat maps, point regions). */
export const FACE_REGIONS = [
  'forehead',
  'glabella',
  'temple_left',
  'temple_right',
  'brow_left',
  'brow_right',
  'periorbital_left',
  'periorbital_right',
  'nose',
  'cheek_left',
  'cheek_right',
  'nasolabial_left',
  'nasolabial_right',
  'upper_lip',
  'lower_lip',
  'perioral',
  'chin',
  'jawline_left',
  'jawline_right',
  'submental',
  'neck',
  'scalp_ears',
] as const;
export type FaceRegionId = (typeof FACE_REGIONS)[number];
