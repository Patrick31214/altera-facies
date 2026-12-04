import 'server-only';
import { ApiError, unwrap } from '@af/sdk';
import { requireSession, serverApi, tenantSelection } from '@/lib/api/server';
import { canHere } from '@/lib/permissions';
import type {
  ApiConsent,
  ApiFaceAi,
  ApiLayerPack,
  ApiLot,
  ApiPatient,
  ApiPatientReconstruction,
  ApiPlannedPoint,
  ApiProduct,
  ApiReconstruction,
  ApiSession,
  ApiStudio,
} from './apiTypes';
import type { ConsentRow } from './consents';
import { faceAiPhotos } from './photoFlow';
import { readyPrice, UNKNOWN_PRICE, type PriceState } from './price';
import { defaultSessionId } from './studioData';

/** Server loaders of the 3D pages (server components; reads only, mutations go through the browser client). */

export type Loaded<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly entitlement: boolean };

/** A read whose refusal the page shows as a state (not allowed, not found, not configured) instead of failing. */
export async function attempt<T>(promise: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await unwrap(promise) };
  } catch (error) {
    if (error instanceof ApiError && (error.status < 500 || error.code.startsWith('face_engine')))
      return { ok: false, status: error.status, code: error.code, entitlement: typeof error.details.entitlement === 'string' };
    throw error;
  }
}

const data = <T>(r: Loaded<T>): T | null => (r.ok ? r.data : null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string | null | undefined): v is string => !!v && UUID.test(v);

/** The first value of a search parameter. */
export function param(sp: Record<string, string | string[] | undefined>, key: string): string | null {
  const v = sp[key];
  return (Array.isArray(v) ? v[0] : v) ?? null;
}

/** The signed-in person, the tenant and what they may do on the 3D pages (UI hints; the server enforces). */
export async function face3dContext() {
  const [session, sel] = await Promise.all([requireSession(), tenantSelection()]);
  const can = (key: string) => canHere(session, key, sel);
  return {
    session,
    selection: sel,
    can: {
      builtinRead: can('face3d.builtin.read'),
      reconstructionRead: can('face3d.reconstruction.read'),
      reconstructionCreate: can('face3d.reconstruction.create'),
      reconstructionCancel: can('face3d.reconstruction.cancel'),
      reconstructionExport: can('face3d.reconstruction.export'),
      mapRead: can('face3d.map.read'),
      mapManage: can('face3d.map.manage'),
      evolutionRead: can('face3d.evolution.read'),
      arUse: can('face3d.ar_mirror.use'),
      arRecord: can('face3d.ar_mirror.record') && can('files.explanation_video.upload'),
      patientRead: can('patients.patient.read'),
      consentRecord: can('patients.consent.record'),
      consentRead: can('patients.consent.read'),
      photoCreate: can('patients.photo.create') && can('files.patient_photo.upload') && can('files.upload.start'),
      photoRead: can('patients.photo.read'),
      photoCheck: can('face_ai.photo.check'),
      faceAiRead: can('face_ai.analysis.read'),
      faceAiCreate: can('face_ai.analysis.create'),
      recordWrite: can('clinical.record.write'),
      planWrite: can('plans.plan.write'),
      productRead: can('stock.product.read'),
      lotRead: can('stock.lot.read'),
      sessionRead: can('clinical.session.read'),
    },
  };
}

export type Face3dCan = Awaited<ReturnType<typeof face3dContext>>['can'];

/** Every lot in stock of the unit (keyset pages of 200, at most 1 000 lots). */
async function allLots(clinicId: string): Promise<ApiLot[] | null> {
  const api = await serverApi();
  const items: ApiLot[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const r = await attempt(
      api.GET('/clinics/{clinicId}/stock/lots', {
        params: { path: { clinicId }, query: { inStock: true, limit: 200, ...(cursor ? { cursor } : {}) } },
      }),
    );
    if (!r.ok) return page === 0 ? null : items;
    items.push(...r.data.items);
    if (!r.data.nextCursor) break;
    cursor = r.data.nextCursor;
  }
  return items;
}

/** Products and lots of the unit (the point form and the record review choose from them). */
export async function loadCatalog(can: Face3dCan, clinicId: string | null): Promise<{ products: ApiProduct[]; lots: ApiLot[] }> {
  const api = await serverApi();
  const [products, lots] = await Promise.all([
    can.productRead ? attempt(api.GET('/products', { params: { query: {} } })) : null,
    can.lotRead && clinicId ? allLots(clinicId) : null,
  ]);
  return { products: products && products.ok ? products.data.items.filter((p) => p.active) : [], lots: lots ?? [] };
}

export interface PatientStudioData {
  readonly studio: ApiStudio;
  readonly sessionId: string | null;
  readonly session: ApiSession | null;
  readonly points: ApiPlannedPoint[];
  readonly pointsDenied: boolean;
  readonly reconstructions: ApiPatientReconstruction[];
  readonly focus: ApiReconstruction | null;
  readonly patient: ApiPatient | null;
  readonly consents: ApiConsent[] | null;
  readonly products: ApiProduct[];
  readonly lots: ApiLot[];
}

/** Everything the patient's Studio shows, in parallel. */
export async function loadPatientStudio(
  patientId: string,
  sp: Record<string, string | string[] | undefined>,
  can: Face3dCan,
  clinicId: string | null,
): Promise<Loaded<PatientStudioData>> {
  const api = await serverApi();
  const studio = await attempt(api.GET('/patients/{patientId}/studio', { params: { path: { patientId } } }));
  if (!studio.ok) return studio;
  const requested = param(sp, 'sessao');
  const sessions = studio.data.sessions;
  const sessionId = requested && sessions.some((s) => s.id === requested) ? requested : defaultSessionId(sessions, new Date());
  const focusId = param(sp, 'reconstrucao');
  const [points, session, reconstructions, focus, patient, consents, catalog] = await Promise.all([
    sessionId && can.mapRead
      ? attempt(api.GET('/sessions/{sessionId}/planned-points', { params: { path: { sessionId }, query: { client: 'web' } } }))
      : null,
    sessionId && can.sessionRead ? attempt(api.GET('/sessions/{sessionId}', { params: { path: { sessionId } } })) : null,
    attempt(api.GET('/patients/{patientId}/reconstructions', { params: { path: { patientId } } })),
    isUuid(focusId)
      ? attempt(api.GET('/face3d/reconstructions/{reconstructionId}', { params: { path: { reconstructionId: focusId }, query: { include: 'head' } } }))
      : null,
    can.patientRead ? attempt(api.GET('/patients/{patientId}', { params: { path: { patientId } } })) : null,
    can.consentRead ? attempt(api.GET('/patients/{patientId}/consents', { params: { path: { patientId } } })) : null,
    can.mapManage || can.recordWrite ? loadCatalog(can, clinicId) : { products: [], lots: [] },
  ]);
  const focusData = focus ? data(focus) : null;
  return {
    ok: true,
    data: {
      studio: studio.data,
      sessionId,
      session: session ? data(session) : null,
      points: points ? (data(points) ?? []) : [],
      pointsDenied: !can.mapRead || (points !== null && !points.ok),
      reconstructions: data(reconstructions)?.items ?? [],
      // Only a head of this patient (or a built-in reference head) can be focused.
      focus: focusData && (focusData.organizationId === null || data(reconstructions)?.items.some((r) => r.id === focusData.id)) ? focusData : null,
      patient: patient ? data(patient) : null,
      consents: consents ? (data(consents)?.items ?? null) : null,
      products: catalog.products,
      lots: catalog.lots,
    },
  };
}

export interface PhotosContext {
  readonly patientName: string | null;
  readonly sessionId: string | null;
  readonly sessionNumber: number | null;
  readonly consents: ConsentRow[] | null;
}

/** What the photo flows need: who the patient is, the session the photos belong to, and the consents in force. */
export async function loadPhotosContext(patientId: string, requestedSession: string | null, can: Face3dCan): Promise<Loaded<PhotosContext>> {
  const api = await serverApi();
  const sessionId = isUuid(requestedSession) ? requestedSession : null;
  const [patient, consents, session] = await Promise.all([
    attempt(api.GET('/patients/{patientId}', { params: { path: { patientId } } })),
    can.consentRead ? attempt(api.GET('/patients/{patientId}/consents', { params: { path: { patientId } } })) : null,
    sessionId && can.sessionRead ? attempt(api.GET('/sessions/{sessionId}', { params: { path: { sessionId } } })) : null,
  ]);
  if (!patient.ok && patient.status === 404) return patient;
  const s = session ? data(session) : null;
  const validSession = s && s.patient.id === patientId ? s : null;
  return {
    ok: true,
    data: {
      patientName: patient.ok ? (patient.data.socialName ?? patient.data.displayName) : null,
      sessionId: validSession ? validSession.id : null,
      sessionNumber: validSession?.number ?? null,
      // The session's patient context carries the consents too (for people who cannot list them).
      consents: (consents ? data(consents)?.items : validSession?.patient.consents)?.map((c) => ({ purpose: c.purpose, grantedAt: c.grantedAt, revokedAt: c.revokedAt })) ?? null,
    },
  };
}

export interface MirrorData {
  readonly packs: ApiLayerPack[];
  readonly patient: { readonly id: string; readonly name: string } | null;
  readonly sessionId: string | null;
  readonly sessionNumber: number | null;
  readonly professionalName: string | null;
  readonly points: ApiPlannedPoint[];
  readonly consents: ConsentRow[] | null;
}

/** The web AR mirror: the installed web layer packs and, for a patient, the session's planned points and consents. */
export async function loadMirror(patientId: string | null, requestedSession: string | null, can: Face3dCan): Promise<Loaded<MirrorData>> {
  const api = await serverApi();
  const packs = await attempt(api.GET('/anatomy/layer-packs', { params: { query: { platform: 'web_mediapipe_face' } } }));
  if (!packs.ok) return packs;
  if (!patientId) return { ok: true, data: { packs: packs.data, patient: null, sessionId: null, sessionNumber: null, professionalName: null, points: [], consents: null } };
  const [patient, sessions, consents] = await Promise.all([
    attempt(api.GET('/patients/{patientId}', { params: { path: { patientId } } })),
    can.sessionRead ? attempt(api.GET('/patients/{patientId}/sessions', { params: { path: { patientId }, query: { limit: 200 } } })) : null,
    can.consentRead ? attempt(api.GET('/patients/{patientId}/consents', { params: { path: { patientId } } })) : null,
  ]);
  if (!patient.ok) return patient;
  const list = sessions ? (data(sessions)?.items ?? []) : [];
  const sessionId = requestedSession && (list.some((s) => s.id === requestedSession) || (!sessions && isUuid(requestedSession)))
    ? requestedSession
    : defaultSessionId(list, new Date());
  const session = list.find((s) => s.id === sessionId) ?? null;
  const points = sessionId && can.mapRead
    ? await attempt(api.GET('/sessions/{sessionId}/planned-points', { params: { path: { sessionId }, query: { client: 'web' } } }))
    : null;
  const rows = consents ? data(consents)?.items : session?.patient.consents;
  return {
    ok: true,
    data: {
      packs: packs.data,
      patient: { id: patient.data.id, name: patient.data.socialName ?? patient.data.displayName },
      sessionId,
      sessionNumber: session?.number ?? null,
      professionalName: session?.professionalName ?? null,
      points: points ? (data(points) ?? []) : [],
      consents: rows?.map((c) => ({ purpose: c.purpose, grantedAt: c.grantedAt, revokedAt: c.revokedAt })) ?? null,
    },
  };
}

export interface FaceAiData {
  readonly faceAi: ApiFaceAi;
  readonly patientName: string;
  readonly inputs: { photos: NonNullable<ReturnType<typeof faceAiPhotos>>; reconstructionId: string | null } | null;
  readonly currency: string;
  /** Shown before the taps (law 15): one analysis, and the most the AI explanation of the analysis can cost. */
  readonly prices: { readonly analysis: PriceState; readonly explain: PriceState };
  /** The patient's consents (null when they cannot be read: the server checks and the page asks on refusal). */
  readonly consents: ConsentRow[] | null;
}

/** Face AI of one patient: the analysis, the inputs of a new one, the prices and the organisation's currency. */
export async function loadFaceAi(patientId: string, can: Face3dCan): Promise<Loaded<FaceAiData>> {
  const api = await serverApi();
  const faceAi = await attempt(api.GET('/patients/{patientId}/face-ai', { params: { path: { patientId } } }));
  if (!faceAi.ok) return faceAi;
  const analysisId = faceAi.data.analysis?.state === 'succeeded' ? faceAi.data.analysis.id : null;
  const [patient, photos, reconstructions, org, analysisPrice, explainPrice, consents] = await Promise.all([
    can.patientRead ? attempt(api.GET('/patients/{patientId}', { params: { path: { patientId } } })) : null,
    can.photoRead ? attempt(api.GET('/patients/{patientId}/photos', { params: { path: { patientId }, query: { kind: 'standardized', limit: 100 } } })) : null,
    can.reconstructionRead ? attempt(api.GET('/patients/{patientId}/reconstructions', { params: { path: { patientId } } })) : null,
    attempt(api.GET('/org')),
    can.faceAiCreate ? attempt(api.GET('/face-ai/analyses/price')) : null,
    analysisId && can.faceAiRead ? attempt(api.GET('/face-ai/analyses/{analysisId}/explain/price', { params: { path: { analysisId } } })) : null,
    can.consentRead ? attempt(api.GET('/patients/{patientId}/consents', { params: { path: { patientId } } })) : null,
  ]);
  const p = patient ? data(patient) : null;
  const chosen = faceAiPhotos(photos ? (data(photos)?.items ?? []) : []);
  // The analysis uses the latest 3D head (a TrueDepth scan measures; photos estimate) when there is one.
  const heads = (reconstructions ? (data(reconstructions)?.items ?? []) : []).filter((r) => r.state === 'succeeded' && (r.source === 'patient_scan' || r.source === 'patient_photos'));
  const head = heads.find((r) => r.source === 'patient_scan') ?? heads[0] ?? null;
  return {
    ok: true,
    data: {
      faceAi: faceAi.data,
      patientName: p ? (p.socialName ?? p.displayName) : '',
      inputs: chosen ? { photos: chosen, reconstructionId: head?.id ?? null } : null,
      currency: org.ok ? org.data.currency : 'BRL',
      prices: {
        analysis: analysisPrice?.ok ? readyPrice(analysisPrice.data.unitPrice) : UNKNOWN_PRICE,
        explain: explainPrice?.ok ? readyPrice(explainPrice.data.maxCost) : UNKNOWN_PRICE,
      },
      consents: consents ? (data(consents)?.items.map((c) => ({ purpose: c.purpose, grantedAt: c.grantedAt, revokedAt: c.revokedAt })) ?? null) : null,
    },
  };
}
