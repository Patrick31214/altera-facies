import type { FaceRegionId, PointSide, ProductKind } from '../model';

/**
 * Treatment regions of the clinical record (Build 2's records and the iPhone app's FacialRegion catalogue,
 * apps/ios/Packages/Core/.../Clinical.swift): planned points, record applications and Beauty Plan items use these
 * ids with a side, so a saved record marks the matching planned points as applied. Pure.
 */
export const TREATMENT_REGIONS = [
  { id: 'glabella', lateralised: false, defaultSide: 'midline' },
  { id: 'corrugator', lateralised: true, defaultSide: 'bilateral' },
  { id: 'procerus', lateralised: false, defaultSide: 'midline' },
  { id: 'forehead', lateralised: false, defaultSide: 'midline' },
  { id: 'crows_feet', lateralised: true, defaultSide: 'bilateral' },
  { id: 'brow_lift', lateralised: true, defaultSide: 'bilateral' },
  { id: 'bunny_lines', lateralised: true, defaultSide: 'bilateral' },
  { id: 'upper_lip', lateralised: false, defaultSide: 'midline' },
  { id: 'lower_lip', lateralised: false, defaultSide: 'midline' },
  { id: 'lips', lateralised: false, defaultSide: 'midline' },
  { id: 'philtrum', lateralised: false, defaultSide: 'midline' },
  { id: 'nasolabial', lateralised: true, defaultSide: 'bilateral' },
  { id: 'marionette', lateralised: true, defaultSide: 'bilateral' },
  { id: 'malar', lateralised: true, defaultSide: 'bilateral' },
  { id: 'tear_trough', lateralised: true, defaultSide: 'bilateral' },
  { id: 'temple', lateralised: true, defaultSide: 'bilateral' },
  { id: 'chin', lateralised: false, defaultSide: 'midline' },
  { id: 'mentalis', lateralised: false, defaultSide: 'midline' },
  { id: 'jawline', lateralised: true, defaultSide: 'bilateral' },
  { id: 'masseter', lateralised: true, defaultSide: 'bilateral' },
  { id: 'nose', lateralised: false, defaultSide: 'midline' },
  { id: 'dao', lateralised: true, defaultSide: 'bilateral' },
  { id: 'neck', lateralised: false, defaultSide: 'midline' },
  { id: 'gummy_smile', lateralised: false, defaultSide: 'midline' },
] as const satisfies readonly { id: string; lateralised: boolean; defaultSide: PointSide }[];

export type TreatmentRegionId = (typeof TREATMENT_REGIONS)[number]['id'];
export const TREATMENT_REGION_IDS: readonly TreatmentRegionId[] = TREATMENT_REGIONS.map((r) => r.id);
export const POINT_SIDES: readonly PointSide[] = ['left', 'right', 'bilateral', 'midline'];

export function isTreatmentRegion(id: string): id is TreatmentRegionId {
  return (TREATMENT_REGION_IDS as readonly string[]).includes(id);
}

export function isLateralised(id: string): boolean {
  return TREATMENT_REGIONS.some((r) => r.id === id && r.lateralised);
}

/** The surface regions of the head (engine `regions.json`) → the clinical region a point there usually treats. */
const BY_FACE_REGION: Record<FaceRegionId, ((kind: ProductKind) => TreatmentRegionId) | null> = {
  forehead: () => 'forehead',
  glabella: () => 'glabella',
  temple_left: () => 'temple',
  temple_right: () => 'temple',
  brow_left: () => 'brow_lift',
  brow_right: () => 'brow_lift',
  // Toxin around the eyes treats crow's feet; fillers there treat the tear trough.
  periorbital_left: (k) => (k === 'toxin' ? 'crows_feet' : 'tear_trough'),
  periorbital_right: (k) => (k === 'toxin' ? 'crows_feet' : 'tear_trough'),
  nose: () => 'nose',
  cheek_left: () => 'malar',
  cheek_right: () => 'malar',
  nasolabial_left: () => 'nasolabial',
  nasolabial_right: () => 'nasolabial',
  upper_lip: () => 'upper_lip',
  lower_lip: () => 'lower_lip',
  perioral: () => 'lips',
  chin: () => 'chin',
  jawline_left: () => 'jawline',
  jawline_right: () => 'jawline',
  submental: () => 'neck',
  neck: () => 'neck',
  scalp_ears: null,
};

/**
 * The suggested treatment region and side for a point picked on `faceRegion` (null when the head has no region
 * map there). The side follows the surface region ("_left" is the subject's own left); a region that is not
 * lateralised is on the midline. The professional can always change the suggestion.
 */
export function suggestTreatmentRegion(
  faceRegion: string | null | undefined,
  kind: ProductKind,
): { regionId: TreatmentRegionId; side: PointSide } | null {
  if (!faceRegion || !(faceRegion in BY_FACE_REGION)) return null;
  const map = BY_FACE_REGION[faceRegion as FaceRegionId];
  if (!map) return null;
  const regionId = map(kind);
  const side: PointSide = !isLateralised(regionId)
    ? 'midline'
    : faceRegion.endsWith('_left')
      ? 'left'
      : faceRegion.endsWith('_right')
        ? 'right'
        : 'bilateral';
  return { regionId, side };
}

/** The side a region accepts: lateralised regions keep left/right/bilateral, the others are always midline. */
export function normaliseSide(regionId: string, side: PointSide): PointSide {
  if (!isLateralised(regionId)) return 'midline';
  return side === 'midline' ? 'bilateral' : side;
}
