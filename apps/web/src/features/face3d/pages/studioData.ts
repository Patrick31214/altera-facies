import type { MessageKey } from '@/i18n';
import type { MirrorLayerInput } from '@/features/ar-mirror/layers';
import {
  FACE_SOURCES,
  LAYER_IDS,
  type FaceSourceId,
  type PlannedPointView,
  type ProductKind,
  type StudioHead,
} from '../model';
import type { StudioSource, StudioSourceStatus, StudioTimelineItem } from '../studio/types';
import type { ApiLayerPack, ApiPlannedPoint, ApiStudioHead, ApiStudioSession, ApiStudioSource } from './apiTypes';

/** Pure mapping of the API's 3D data to the Studio's props (unit-tested). */

const STUDIO_KINDS: readonly ProductKind[] = ['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other'];

/** The Studio knows five product families; the clinical catalogue's others (skinbooster, anesthetic) show as "other". */
export function studioKind(kind: string): ProductKind {
  return (STUDIO_KINDS as readonly string[]).includes(kind) ? (kind as ProductKind) : 'other';
}

export function isFaceSource(v: string | null | undefined): v is FaceSourceId {
  return !!v && (FACE_SOURCES as readonly string[]).includes(v);
}

export function headOf(head: ApiStudioHead): StudioHead {
  return {
    reconstructionId: head.reconstructionId,
    source: head.source,
    fidelity: head.fidelity,
    accuracyMm: head.accuracyMm,
    capturedAt: head.capturedAt,
    headUrl: head.headUrl,
    landmarksUrl: head.landmarksUrl,
    measurementsUrl: head.measurementsUrl,
    regionsUrl: head.regionsUrl,
    regionMapUrl: head.regionMapUrl,
    layers: head.layers.map((l) => ({ id: l.id, status: l.status, url: l.url })),
    anchorsUrl: head.anchorsUrl,
  };
}

/** API source status → the Studio's (a failed latest attempt shows as "no 3D from this source"). */
export function sourceStatus(status: ApiStudioSource['status'], hasHead: boolean): StudioSourceStatus {
  if (status === 'ready') return hasHead ? 'ready' : 'not_available';
  if (status === 'failed') return 'not_available';
  return status;
}

export interface SourceLabels {
  readonly label: (id: FaceSourceId) => string;
  readonly detail?: (source: ApiStudioSource) => string | undefined;
}

/**
 * The Studio's face sources. `focus` replaces one source's head (a specific reconstruction opened from a
 * notification or chosen for Beauty Evolution).
 */
export function studioSources(
  sources: readonly ApiStudioSource[],
  labels: SourceLabels,
  focus: { readonly source: FaceSourceId; readonly head: ApiStudioHead } | null = null,
): StudioSource[] {
  return sources.map((s) => {
    const head = focus && focus.source === s.id ? focus.head : s.head;
    const status = focus && focus.source === s.id ? 'ready' : sourceStatus(s.status, s.head !== null);
    const detail = labels.detail?.(s);
    return {
      id: s.id,
      status,
      ...(status === 'ready' && head ? { head: headOf(head) } : {}),
      label: labels.label(s.id),
      ...(detail ? { detail } : {}),
    };
  });
}

/** The source shown: the one asked for when it can be shown, else the patient's precise scan, photos, then models. */
export function activeSourceOf(sources: readonly StudioSource[], requested: string | null): FaceSourceId {
  const ready = (id: FaceSourceId) => sources.some((s) => s.id === id && s.status === 'ready');
  if (isFaceSource(requested) && sources.some((s) => s.id === requested)) return requested;
  for (const id of ['patient_scan', 'patient_photos', 'model_female', 'model_male'] as const) if (ready(id)) return id;
  if (sources.some((s) => s.id === 'patient_photos' && s.status === 'processing')) return 'patient_photos';
  return sources[0]?.id ?? 'patient_photos';
}

/** Sessions that can carry a map: not cancelled and not a no-show. */
export function mappableSessions(sessions: readonly ApiStudioSession[]): ApiStudioSession[] {
  return sessions.filter((s) => s.status !== 'cancelled' && s.status !== 'no_show');
}

/**
 * The session whose Smart Face Map is shown when the URL names none: the one in progress, else the next
 * scheduled one, else the most recent.
 */
export function defaultSessionId(sessions: readonly ApiStudioSession[], now: Date): string | null {
  const list = mappableSessions(sessions);
  const inProgress = list.find((s) => s.status === 'in_progress');
  if (inProgress) return inProgress.id;
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const upcoming = list
    .filter((s) => s.status === 'scheduled' && new Date(s.startsAt).getTime() >= startOfDay.getTime())
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];
  if (upcoming) return upcoming.id;
  const latest = [...list].sort((a, b) => b.startsAt.localeCompare(a.startsAt))[0];
  return latest?.id ?? null;
}

/** Points can be planned in a session that has not happened yet or is happening now. */
export function sessionEditable(session: Pick<ApiStudioSession, 'status'> | null | undefined): boolean {
  return session?.status === 'scheduled' || session?.status === 'in_progress';
}

/** The timeline under the Studio: one stop per session, the selected one marked current. */
export function timelineOf(
  sessions: readonly ApiStudioSession[],
  selectedId: string | null,
  now: Date,
  label: (s: ApiStudioSession) => string,
  href: (s: ApiStudioSession) => string,
): StudioTimelineItem[] {
  return [...mappableSessions(sessions)]
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .map((s) => ({
      id: s.id,
      label: label(s),
      state:
        s.id === selectedId
          ? 'current'
          : s.status === 'completed' || new Date(s.startsAt).getTime() < now.getTime()
            ? 'done'
            : 'upcoming',
      href: href(s),
    }));
}

/** An API planned point as the Studio and the AR mirror draw it. */
export function pointView(p: ApiPlannedPoint): PlannedPointView {
  const unit = p.quantity.unit;
  return {
    id: p.id,
    label: p.label,
    regionId: p.regionId,
    productKind: studioKind(p.productKind),
    productName: p.productName,
    quantity: { value: p.quantity.value, unit },
    depth: p.depth,
    technique: p.technique,
    lotCode: p.lotCode,
    anchor: {
      vertices: [p.anchor.vertices[0] ?? 0, p.anchor.vertices[1] ?? 0, p.anchor.vertices[2] ?? 0],
      barycentric: [p.anchor.barycentric[0] ?? 0, p.anchor.barycentric[1] ?? 0, p.anchor.barycentric[2] ?? 0],
      depthMm: p.anchor.depthMm,
    },
    targetMuscleId: p.targetMuscleId,
    status: p.status,
    side: p.side,
  };
}

/** Signed displacement per model vertex: base64 of little-endian float32 values (NaN where unknown). */
export function decodeDisplacement(base64: string): Float32Array {
  const binary = atob(base64);
  const count = Math.floor(binary.length / 4);
  const view = new DataView(new ArrayBuffer(count * 4));
  for (let i = 0; i < count * 4; i++) view.setUint8(i, binary.charCodeAt(i));
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** A new query string with `changes` applied (null removes a key); keeps every other parameter. */
export function withQuery(search: string, changes: Readonly<Record<string, string | null>>): string {
  const params = new URLSearchParams(search);
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) params.delete(k);
    else params.set(k, v);
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Whether a reconstruction state is still being worked on. */
export function reconstructionActive(state: string): boolean {
  return state === 'queued' || state === 'submitted' || state === 'running' || state === 'storing';
}

/**
 * The two heads Beauty Evolution compares: the ones the URL names (both the patient's, different), else the
 * oldest and the newest of the patient's heads. Null with fewer than two heads.
 */
export function evolutionPair<T extends { readonly id: string; readonly createdAt: string }>(
  heads: readonly T[],
  baseId: string | null,
  compareId: string | null,
): { base: T; compare: T } | null {
  const base = heads.find((h) => h.id === baseId);
  const compare = heads.find((h) => h.id === compareId);
  if (base && compare && base.id !== compare.id) return { base, compare };
  if (heads.length < 2) return null;
  const sorted = [...heads].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { base: sorted[0]!, compare: sorted[sorted.length - 1]! };
}

/** States of the record and stages the face engine reports (services/face-engine pipeline). */
const KNOWN_STAGES = [
  'queued',
  'submitted',
  'running',
  'storing',
  'starting',
  'quality_gate',
  'fitting',
  'texture',
  'measurements',
  'export',
  'anatomy',
  'reading_package',
  'fusion',
  'registration',
  'non_rigid',
  'detail',
  'accuracy',
  'builtin',
  'done',
];

/** "Na fila", "Ajustando o modelo"…: known engine stages have a label; others fall back to the state's. */
export function stageKey(state: string, stage: string | null): MessageKey {
  if (stage && KNOWN_STAGES.includes(stage)) return `face3dPages.stage.${stage}` as MessageKey;
  return KNOWN_STAGES.includes(state) ? (`face3dPages.stage.${state}` as MessageKey) : 'face3dPages.stage.running';
}

/** The mirror's layer inputs from the installed web packs (layers without one show "Em breve"). */
export function mirrorLayers(packs: readonly ApiLayerPack[]): MirrorLayerInput[] {
  return LAYER_IDS.filter((id) => id !== 'skin' && id !== 'planned_points').map((id) => {
    const pack = packs.find((p) => p.layerId === id);
    return pack?.status === 'installed' && pack.downloadURL
      ? { id, status: 'installed' as const, packUrl: pack.downloadURL }
      : { id, status: 'not_installed' as const };
  });
}

/** Signed head URLs still valid for at least this long are kept across page refreshes. */
const KEEP_HEAD_MS = 2 * 60 * 1000;

/**
 * The same head object across server refreshes while its signed URLs stay valid: every API read signs new URLs,
 * and the Studio reloads a head whose URL changed, so a refresh (a saved record, a finished head) would download
 * the head again for nothing.
 */
export function stableHead<H extends { readonly reconstructionId: string; readonly urlsExpireAt: string }>(
  cache: Map<string, H>,
  head: H | null,
  nowMs: number,
): H | null {
  if (!head) return null;
  const kept = cache.get(head.reconstructionId);
  if (kept && Date.parse(kept.urlsExpireAt) - nowMs > KEEP_HEAD_MS) return kept;
  cache.set(head.reconstructionId, head);
  return head;
}
