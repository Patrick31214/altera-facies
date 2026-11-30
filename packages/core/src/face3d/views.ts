import { and, eq, isNull } from 'drizzle-orm';
import { faceResultFiles, type Tx, type faceReconstructions } from '@af/db';
import { AppError } from '../errors';
import type { Services } from '../actions/types';
import { PlatformObjectStore } from './platform-store';
import type { Face3dObjectStore, Face3dServices } from './ports';

/** Layer ids of contracts.md §6, in display order. */
export const LAYER_IDS = ['skin', 'fat', 'smas_ligaments', 'muscles', 'arteries', 'veins', 'nerves', 'bone', 'risk_zones', 'planned_points'] as const;
export type LayerId = (typeof LAYER_IDS)[number];
export type LayerStatus = 'available' | 'installed' | 'not_installed' | 'incompatible';
export const FACE_SOURCES = ['patient_scan', 'patient_photos', 'model_female', 'model_male'] as const;
export const BUILTIN_IDS = ['model_female', 'model_male'] as const;
export type BuiltinId = (typeof BUILTIN_IDS)[number];

/** The engine's organisation id for platform-owned jobs (the built-in reference heads). */
export const PLATFORM_ENGINE_ORG = '00000000-0000-0000-0000-000000000000';

/** File names the engine produces (README "Outputs"); anything else is refused. */
const FILE_NAME = /^(?:anatomy\/)?[a-z0-9_]+\.(?:glb|json|f32|u8|png)$/;
export function isEngineFileName(name: string): boolean {
  return FILE_NAME.test(name) && !name.includes('..');
}

export function contentTypeOf(name: string): string {
  if (name.endsWith('.glb')) return 'model/gltf-binary';
  if (name.endsWith('.json')) return 'application/json';
  if (name.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

/** Layer statuses for a head: skin and planned points always exist; the others only from an installed pack. */
export function layerStatuses(stored: Record<string, string> | null | undefined): { id: LayerId; status: LayerStatus }[] {
  return LAYER_IDS.map((id) => {
    if (id === 'skin' || id === 'planned_points') return { id, status: 'available' as const };
    const s = stored?.[id];
    return { id, status: s === 'installed' || s === 'incompatible' ? s : ('not_installed' as const) };
  });
}

export interface StudioHeadView {
  reconstructionId: string;
  source: (typeof FACE_SOURCES)[number];
  fidelity: 'precise' | 'estimated' | 'reference';
  accuracyMm: number | null;
  capturedAt: string | null;
  headUrl: string;
  landmarksUrl: string | null;
  measurementsUrl: string | null;
  regionsUrl: string | null;
  regionMapUrl: string | null;
  anchorsUrl: string | null;
  layers: { id: LayerId; status: LayerStatus; url: string | null }[];
  urlsExpireAt: string;
}

export function requireFace3d(services: { face3d?: Face3dServices }): Face3dServices {
  if (!services.face3d) throw new AppError('face_engine_not_configured');
  return services.face3d;
}

/** The 3D modules' file store: the injected one (tests) or the platform's encrypted object storage. */
export function storageOf(services: Services): Face3dObjectStore {
  const injected = services.face3d?.storage;
  if (injected === null) throw new AppError('face_storage_unavailable');
  return injected ?? new PlatformObjectStore(services);
}

/**
 * The renderable head of a finished reconstruction with short-lived signed URLs (one query for the files).
 * Layer files exist only when the engine warped an installed pack; otherwise the layer stays not_installed.
 */
export async function studioHeadView(
  tx: Tx,
  services: Services,
  recon: typeof faceReconstructions.$inferSelect,
): Promise<StudioHeadView> {
  const storage = storageOf(services);
  const ttl = services.face3d?.urlTtlSeconds ?? 600;
  const files = await tx
    .select()
    .from(faceResultFiles)
    .where(and(eq(faceResultFiles.reconstructionId, recon.id), isNull(faceResultFiles.deletedAt)));
  const byName = new Map(files.map((f) => [f.name, f]));
  const head = byName.get('head.glb');
  if (!head) throw new AppError('reconstruction_state', { details: { state: recon.state, missing: 'head.glb' } });
  let expiresAt = new Date(Date.now() + ttl * 1000);
  const url = async (name: string): Promise<string | null> => {
    const f = byName.get(name);
    if (!f) return null;
    const signed = await storage.signedUrl(f.storageRef, { ttlSeconds: ttl, contentType: f.contentType });
    if (signed.expiresAt < expiresAt) expiresAt = signed.expiresAt;
    return signed.url;
  };
  const layers = await Promise.all(
    layerStatuses(recon.layerStatus).map(async (l) => ({
      ...l,
      url: l.status === 'installed' ? await url(`anatomy/${l.id}.glb`) : null,
    })),
  );
  const [headUrl, landmarksUrl, measurementsUrl, regionsUrl, regionMapUrl, anchorsUrl] = await Promise.all([
    url('head.glb'),
    url('landmarks.json'),
    url('measurements.json'),
    url('regions.json'),
    url('regions.u8'),
    url('anatomy/anchors.json'),
  ]);
  return {
    reconstructionId: recon.id,
    source: recon.source,
    fidelity: recon.fidelity ?? (recon.source === 'patient_scan' ? 'precise' : recon.source === 'patient_photos' ? 'estimated' : 'reference'),
    accuracyMm: recon.accuracyMm ?? null,
    capturedAt: recon.finishedAt ? recon.finishedAt.toISOString() : null,
    headUrl: headUrl as string,
    landmarksUrl,
    measurementsUrl,
    regionsUrl,
    regionMapUrl,
    anchorsUrl,
    layers,
    urlsExpireAt: expiresAt.toISOString(),
  };
}
