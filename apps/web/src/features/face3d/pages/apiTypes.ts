import type { paths } from '@af/sdk';

/**
 * API shapes used by the 3D pages, straight from the OpenAPI document (packages/sdk), as the typed client returns
 * and accepts them (openapi-fetch reads tuples as arrays).
 */
type Plain<T> = T extends (infer E)[] ? Plain<E>[] : T extends object ? { [K in keyof T]: Plain<T[K]> } : T;
type Ok<P extends keyof paths, M extends 'get' | 'post' | 'patch' | 'put'> = paths[P][M] extends {
  responses: infer R;
}
  ? R extends { 200: { content: { 'application/json': infer B } } }
    ? Plain<B>
    : R extends { 201: { content: { 'application/json': infer B } } }
      ? Plain<B>
      : R extends { 202: { content: { 'application/json': infer B } } }
        ? Plain<B>
        : never
  : never;
type Body<P extends keyof paths, M extends 'post' | 'patch' | 'put'> = paths[P][M] extends {
  requestBody: { content: { 'application/json': infer B } };
}
  ? Plain<B>
  : paths[P][M] extends { requestBody?: { content: { 'application/json': infer B } } }
    ? Plain<B>
    : never;

export type ApiStudio = Ok<'/patients/{patientId}/studio', 'get'>;
export type ApiStudioSource = ApiStudio['sources'][number];
export type ApiStudioSession = ApiStudio['sessions'][number];
export type ApiStudioHead = NonNullable<ApiStudioSource['head']>;
export type ApiBuiltinList = Ok<'/face3d/builtin-models', 'get'>;
export type ApiReconstruction = Ok<'/face3d/reconstructions/{reconstructionId}', 'get'>;
export type ApiPatientReconstructions = Ok<'/patients/{patientId}/reconstructions', 'get'>;
export type ApiPatientReconstruction = ApiPatientReconstructions['items'][number];
export type ApiPlannedPoint = Ok<'/sessions/{sessionId}/planned-points', 'get'>[number];
export type ApiPlannedPointInput = Body<'/sessions/{sessionId}/planned-points', 'post'>;
export type ApiRecordDraft = Ok<'/sessions/{sessionId}/planned-points/record-draft', 'get'>;
export type ApiRecordInput = Body<'/records', 'post'>;
export type ApiProduct = Ok<'/products', 'get'>['items'][number];
export type ApiLot = Ok<'/clinics/{clinicId}/stock/lots', 'get'>['items'][number];
export type ApiEvolution = Ok<'/patients/{patientId}/face3d/evolution', 'get'>;
export type ApiFaceAi = Ok<'/patients/{patientId}/face-ai', 'get'>;
export type ApiFaceAiTier = ApiFaceAi['tiers'][number];
export type ApiPlanDraft = Ok<'/face-ai/analyses/{analysisId}/plan-draft', 'get'>;
export type ApiPlanInput = Body<'/beauty-plans', 'post'>;
export type ApiPhoto = Ok<'/patients/{patientId}/photos', 'get'>['items'][number];
export type ApiPhotoChecks = Ok<'/patients/{patientId}/photo-checks', 'get'>;
export type ApiConsent = Ok<'/patients/{patientId}/consents', 'get'>['items'][number];
export type ApiPatientListItem = Ok<'/patients', 'get'>['items'][number];
export type ApiLayerPack = Ok<'/anatomy/layer-packs', 'get'>[number];
export type ApiSession = Ok<'/sessions/{sessionId}', 'get'>;
export type ApiPatient = Ok<'/patients/{patientId}', 'get'>;
