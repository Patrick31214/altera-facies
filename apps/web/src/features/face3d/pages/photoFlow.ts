import type { CaptureView, ServerGateResult } from '@/features/face-capture';
import type { ApiPhoto, ApiPhotoChecks } from './apiTypes';

/** Pure steps of the photo flows (3D from photos, standardized photos for Face AI). Unit-tested. */

export type PhotoAngle = 'front' | 'left_45' | 'right_45';
export type PhotoExpression = 'neutral' | 'frown' | 'raised_brows' | 'smile';

/** The API's angle and expression of each capture view. */
export const VIEW_PHOTO: Record<CaptureView, { readonly angle: PhotoAngle; readonly expression: PhotoExpression }> = {
  front: { angle: 'front', expression: 'neutral' },
  left_45: { angle: 'left_45', expression: 'neutral' },
  right_45: { angle: 'right_45', expression: 'neutral' },
  frown: { angle: 'front', expression: 'frown' },
  raise_brows: { angle: 'front', expression: 'raised_brows' },
  smile: { angle: 'front', expression: 'smile' },
};

/** The capture view of a stored photo (null for angles and expressions the guided capture does not take). */
export function viewOfPhoto(p: Pick<ApiPhoto, 'angle' | 'expression'>): CaptureView | null {
  for (const [view, spec] of Object.entries(VIEW_PHOTO) as [CaptureView, (typeof VIEW_PHOTO)[CaptureView]][])
    if (spec.angle === p.angle && spec.expression === p.expression) return view;
  return null;
}

/** The body of "Gerar 3D estimado": the front photo is required, 45° left and right improve the 3D. */
export function reconstructionPhotos(ids: Partial<Record<CaptureView, string>>): { front: string; left?: string; right?: string } | null {
  if (!ids.front) return null;
  return { front: ids.front, ...(ids.left_45 ? { left: ids.left_45 } : {}), ...(ids.right_45 ? { right: ids.right_45 } : {}) };
}

/** The Photo AI result per capture view, as the guided capture shows it (with a retake button when it failed). */
export function gateFromChecks(checks: ApiPhotoChecks['checks'], viewByPhotoId: ReadonlyMap<string, CaptureView>): ServerGateResult[] {
  const out: ServerGateResult[] = [];
  for (const c of checks) {
    const view = viewByPhotoId.get(c.photoId);
    if (!view) continue;
    out.push({ view, passed: c.passed, checks: c.checks.map((x) => ({ id: x.id, ok: x.ok, message: x.message })) });
  }
  return out;
}

/** Photo state on the server: every uploaded photo scanned and available, or the ones that were refused. */
export function photosReady(
  ids: readonly string[],
  listed: readonly Pick<ApiPhoto, 'id' | 'status'>[],
): { ready: boolean; refused: string[] } {
  const byId = new Map(listed.map((p) => [p.id, p.status]));
  const refused = ids.filter((id) => byId.get(id) === 'quarantined' || byId.get(id) === 'rejected');
  return { ready: ids.every((id) => byId.get(id) === 'available'), refused };
}

/**
 * The latest standardized photo of each kind Face AI analyses (front is required; frown, raised brows, smile and
 * squint feed the dynamic-wrinkle scale). `photos` are newest first, as the API lists them.
 */
export function faceAiPhotos(
  photos: readonly Pick<ApiPhoto, 'id' | 'angle' | 'expression' | 'status'>[],
): { front: string; frown?: string; raise_brows?: string; smile?: string; squint?: string } | null {
  const pick = (angle: string, expression: string) =>
    photos.find((p) => p.status === 'available' && p.angle === angle && p.expression === expression)?.id;
  const front = pick('front', 'neutral');
  if (!front) return null;
  const frown = pick('front', 'frown');
  const raise = pick('front', 'raised_brows');
  const smile = pick('front', 'smile');
  const squint = pick('front', 'squint');
  return {
    front,
    ...(frown ? { frown } : {}),
    ...(raise ? { raise_brows: raise } : {}),
    ...(smile ? { smile } : {}),
    ...(squint ? { squint } : {}),
  };
}
