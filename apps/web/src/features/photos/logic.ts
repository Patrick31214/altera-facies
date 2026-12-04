import { PHOTO_ANGLES, PHOTO_KINDS, type Photo, type PhotoAngle, type PhotoExpression, type PhotoKind } from './types';

/** Pure steps of the standardized photos (capture sequence, links, /fotos filters, before/after). Unit-tested. */

export type SlotNeed = 'required' | 'recommended' | 'optional';

export interface CaptureSlot {
  readonly angle: PhotoAngle;
  readonly expression: PhotoExpression;
  readonly need: SlotNeed;
}

/**
 * The clinic's standard sequence (the same order as the API's): front and 45° left and right are the
 * clinical minimum, the profiles complete the set, the expressions document dynamic wrinkles.
 */
export const CAPTURE_SLOTS: readonly CaptureSlot[] = [
  { angle: 'front', expression: 'neutral', need: 'required' },
  { angle: 'left_45', expression: 'neutral', need: 'required' },
  { angle: 'right_45', expression: 'neutral', need: 'required' },
  { angle: 'left_profile', expression: 'neutral', need: 'recommended' },
  { angle: 'right_profile', expression: 'neutral', need: 'recommended' },
  { angle: 'front', expression: 'smile', need: 'optional' },
  { angle: 'front', expression: 'frown', need: 'optional' },
  { angle: 'front', expression: 'raised_brows', need: 'optional' },
  { angle: 'front', expression: 'eyes_closed', need: 'optional' },
  { angle: 'front', expression: 'pucker', need: 'optional' },
];

export const slotKey = (s: { readonly angle: string; readonly expression: string }) => `${s.angle}:${s.expression}`;

/** The newest usable photo of each slot among `photos` (archived and refused ones do not fill a slot). */
export function filledSlots(photos: readonly Pick<Photo, 'id' | 'angle' | 'expression' | 'status' | 'takenAt' | 'archivedAt'>[]): Map<string, string> {
  const out = new Map<string, { id: string; takenAt: string }>();
  for (const p of photos) {
    if (p.archivedAt || p.status === 'quarantined' || p.status === 'rejected') continue;
    const k = slotKey(p);
    const prev = out.get(k);
    if (!prev || prev.takenAt < p.takenAt) out.set(k, { id: p.id, takenAt: p.takenAt });
  }
  return new Map([...out].map(([k, v]) => [k, v.id]));
}

/** The required slots still without a photo. */
export function missingRequiredSlots(filled: ReadonlyMap<string, string>): CaptureSlot[] {
  return CAPTURE_SLOTS.filter((s) => s.need === 'required' && !filled.has(slotKey(s)));
}

/** The next slot to take: the first empty one in the standard order (null when all are filled). */
export function nextSlot(filled: ReadonlyMap<string, string>): CaptureSlot | null {
  return CAPTURE_SLOTS.find((s) => !filled.has(slotKey(s))) ?? null;
}

// ── Links (law 13: straight to the exact place) ─────────────────────────────────────────────────

export const photoCaptureHref = (patientId: string, sessionId?: string | null) =>
  `/pacientes/${patientId}/fotos/nova${sessionId ? `?sessao=${sessionId}` : ''}`;

export function photoCompareHref(patientId: string, before: string | null, after: string | null): string {
  const q = new URLSearchParams();
  if (before) q.set('antes', before);
  if (after) q.set('depois', after);
  const s = q.toString();
  return `/pacientes/${patientId}/fotos/comparar${s ? `?${s}` : ''}`;
}

export const photoViewerHref = (patientId: string, photoId: string) => `/pacientes/${patientId}/fotos/${photoId}`;

/** The Build 3B guided capture with live pose, light and sharpness checks and Photo AI (front, 45°, expressions). */
export const guidedCaptureHref = (patientId: string, sessionId?: string | null) =>
  `/face-ai/${patientId}/fotos${sessionId ? `?sessao=${sessionId}` : ''}`;

/** The 3D Studio's evolution view of the patient. */
export const evolutionHref = (patientId: string) => `/estudio-3d/${patientId}?aba=evolution`;

// ── /fotos filters (in the URL) ──────────────────────────────────────────────────────────────

export interface PhotoFilters {
  readonly from: string | null;
  readonly to: string | null;
  readonly kind: PhotoKind | null;
  readonly angle: PhotoAngle | null;
  readonly patientId: string | null;
}

export const EMPTY_FILTERS: PhotoFilters = { from: null, to: null, kind: null, angle: null, patientId: null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validDay(v: string | null): string | null {
  if (!v || !DAY.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** Reads the filters from the page's query (`de`, `ate`, `tipo`, `angulo`, `paciente`); invalid values are ignored. */
export function parsePhotoFilters(q: { get(name: string): string | null }): PhotoFilters {
  const kind = q.get('tipo');
  const angle = q.get('angulo');
  const patient = q.get('paciente');
  let from = validDay(q.get('de'));
  let to = validDay(q.get('ate'));
  if (from && to && from > to) [from, to] = [to, from];
  return {
    from,
    to,
    kind: kind && (PHOTO_KINDS as readonly string[]).includes(kind) ? (kind as PhotoKind) : null,
    angle: angle && (PHOTO_ANGLES as readonly string[]).includes(angle) ? (angle as PhotoAngle) : null,
    patientId: patient && UUID.test(patient) ? patient : null,
  };
}

/** The query string of the filters (empty ones left out), for `router.replace`. */
export function photoFiltersQuery(f: PhotoFilters): string {
  const q = new URLSearchParams();
  if (f.from) q.set('de', f.from);
  if (f.to) q.set('ate', f.to);
  if (f.kind) q.set('tipo', f.kind);
  if (f.angle) q.set('angulo', f.angle);
  if (f.patientId) q.set('paciente', f.patientId);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The API query of the filters. */
export function photoFiltersApi(f: PhotoFilters): { from?: string; to?: string; kind?: PhotoKind; angle?: PhotoAngle; patientId?: string } {
  return {
    ...(f.from ? { from: f.from } : {}),
    ...(f.to ? { to: f.to } : {}),
    ...(f.kind ? { kind: f.kind } : {}),
    ...(f.angle ? { angle: f.angle } : {}),
    ...(f.patientId ? { patientId: f.patientId } : {}),
  };
}

export const filtersActive = (f: PhotoFilters) => !!(f.from || f.to || f.kind || f.angle || f.patientId);

// ── Before / after ──────────────────────────────────────────────────────────────────────────

export interface PhotoSessionChoice {
  readonly sessionId: string;
  readonly firstTakenAt: string;
  readonly lastTakenAt: string;
  readonly count: number;
}

/** The patient's sessions that have photos (newest first): the choices of the before/after comparison. */
export function sessionsWithPhotos(photos: readonly Pick<Photo, 'sessionId' | 'takenAt' | 'archivedAt' | 'status'>[]): PhotoSessionChoice[] {
  const by = new Map<string, { first: string; last: string; count: number }>();
  for (const p of photos) {
    if (!p.sessionId || p.archivedAt || p.status !== 'available') continue;
    const g = by.get(p.sessionId);
    if (!g) by.set(p.sessionId, { first: p.takenAt, last: p.takenAt, count: 1 });
    else {
      g.count += 1;
      if (p.takenAt < g.first) g.first = p.takenAt;
      if (p.takenAt > g.last) g.last = p.takenAt;
    }
  }
  return [...by]
    .map(([sessionId, g]) => ({ sessionId, firstTakenAt: g.first, lastTakenAt: g.last, count: g.count }))
    .sort((a, b) => (a.lastTakenAt < b.lastTakenAt ? 1 : a.lastTakenAt > b.lastTakenAt ? -1 : a.sessionId.localeCompare(b.sessionId)));
}

/**
 * The sessions compared when the link names none or only one: "after" is the named one (or the newest),
 * "before" the oldest other session. Null when fewer than two sessions have photos.
 */
export function defaultComparison(choices: readonly PhotoSessionChoice[], before: string | null, after: string | null): { before: string; after: string } | null {
  const ids = new Set(choices.map((c) => c.sessionId));
  const a = after && ids.has(after) ? after : before && ids.has(before) ? (choices.find((c) => c.sessionId !== before)?.sessionId ?? null) : (choices[0]?.sessionId ?? null);
  if (!a) return null;
  const b = before && ids.has(before) && before !== a ? before : ([...choices].reverse().find((c) => c.sessionId !== a)?.sessionId ?? null);
  return b ? { before: b, after: a } : null;
}

/** The pairs to show first: the standard sequence's order, then any other angle or expression. */
export function orderPairs<T extends { readonly angle: string; readonly expression: string }>(pairs: readonly T[]): T[] {
  const rank = new Map(CAPTURE_SLOTS.map((s, i) => [slotKey(s), i]));
  return [...pairs].sort((x, y) => (rank.get(slotKey(x)) ?? 99) - (rank.get(slotKey(y)) ?? 99));
}

/** Photo AI's canonical frame: eye centres at (352, 540) and (672, 540) in 1024 × 1280. */
export const CANONICAL_SIZE: readonly [number, number] = [1024, 1280];

/**
 * The CSS transform that draws a photo in Photo AI's canonical frame, scaled to a box `boxWidth` pixels
 * wide (`transform-origin: 0 0`). The engine's matrix is the 2×3 similarity [a, b, c, d, e, f]
 * (x' = a·x + b·y + c, y' = d·x + e·y + f), CSS's is matrix(a, d, b, e, c, f).
 */
export function alignTransform(matrix: readonly number[], canonicalSize: readonly number[], boxWidth: number): string | null {
  const cw = canonicalSize[0] ?? 0;
  if (matrix.length !== 6 || !matrix.every(Number.isFinite) || !(cw > 0) || boxWidth <= 0) return null;
  const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
  const s = boxWidth / cw;
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  return `matrix(${r(a * s)}, ${r(d * s)}, ${r(b * s)}, ${r(e * s)}, ${r(c * s)}, ${r(f * s)})`;
}

/** Where the camera guide sits for an angle (viewBox 0 0 100 125): the face oval and the midline. */
export function guideFor(angle: PhotoAngle): { cx: number; rx: number; ry: number; midline: number | null } {
  switch (angle) {
    case 'left_45':
      return { cx: 50, rx: 26, ry: 36, midline: 40 };
    case 'right_45':
      return { cx: 50, rx: 26, ry: 36, midline: 60 };
    case 'left_profile':
      return { cx: 52, rx: 24, ry: 36, midline: 30 };
    case 'right_profile':
      return { cx: 48, rx: 24, ry: 36, midline: 70 };
    case 'front':
      return { cx: 50, rx: 28, ry: 37, midline: 50 };
    default:
      return { cx: 50, rx: 28, ry: 37, midline: null };
  }
}
