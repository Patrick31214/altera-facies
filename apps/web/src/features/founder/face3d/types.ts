import type { paths } from '@af/sdk';

/** Response bodies of the 3D engine and pack endpoints (generated from the OpenAPI document). */
type Get<P extends keyof paths> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': infer R } } } } } ? R : never;

export type EngineStatus = Get<'/founder/face-engine'>;
export type PackPage = Get<'/founder/face-packs'>;
export type FacePack = PackPage['items'][number];
export type BuiltinModels = Get<'/face3d/builtin-models'>;
export type BuiltinModel = BuiltinModels['items'][number];
