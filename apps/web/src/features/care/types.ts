import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } }
  ? Json<R>
  : T extends { responses: { 201: infer R } }
    ? Json<R>
    : never;

/** Shapes of the Care AI API (generated from the action registry's OpenAPI). */
export type Dashboard = Ok<paths['/care/dashboard']['get']>;
export type AlertItem = Dashboard['openAlerts'][number];
export type PlanItem = Ok<paths['/care/plans']['get']>['items'][number];
export type PlanDetail = Ok<paths['/care/plans/{planId}']['get']>;
export type Protocol = Ok<paths['/care/protocols']['get']>['items'][number];

export const PLAN_FILTERS = ['active', 'alerts', 'pending', 'no_consent', 'finished', 'all'] as const;
export type PlanFilter = (typeof PLAN_FILTERS)[number];
export const parsePlanFilter = (v: string | null): PlanFilter =>
  (PLAN_FILTERS as readonly string[]).includes(v ?? '') ? (v as PlanFilter) : 'active';
