import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } } ? Json<R> : T extends { responses: { 201: infer R } } ? Json<R> : never;

/** Shapes of the photos API (generated from the action registry's OpenAPI). */
export type Photo = Ok<paths['/patients/{patientId}/photos/{photoId}']['get']>;
export type PhotoAngle = Photo['angle'];
export type PhotoExpression = Photo['expression'];
export type PhotoKind = Photo['kind'];
export type PhotoSessionGroup = Ok<paths['/photos/sessions']['get']>['items'][number];
export type ComparePair = Ok<paths['/patients/{patientId}/photos/comparison']['get']>['pairs'][number];
/** What the before/after uses of a Photo AI check: the verdict, the failed checks and the alignment. */
export interface PhotoCheck {
  readonly photoId: string;
  readonly passed: boolean;
  readonly checks: readonly { readonly ok: boolean; readonly message: string }[];
  readonly alignment: { readonly matrix: readonly number[]; readonly canonicalSize: readonly number[] } | null;
}

export const PHOTO_KINDS: readonly PhotoKind[] = ['standardized', 'clinical', 'incident', 'document'];
export const PHOTO_ANGLES: readonly PhotoAngle[] = ['front', 'left_45', 'right_45', 'left_profile', 'right_profile', 'top', 'bottom', 'other'];
