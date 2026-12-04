import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } } ? Json<R> : T extends { responses: { 201: infer R } } ? Json<R> : never;
type Body<T> = T extends { requestBody?: { content: { 'application/json': infer R } } } ? R : never;

/** Shapes of the Beauty Plan API (generated from the action registry's OpenAPI). */
export type Plan = Ok<paths['/beauty-plans/{planId}']['get']>;
export type PlanStatus = Plan['status'];
export type PlanPaymentStatus = Plan['payment']['status'];
export type PlanMethod = Plan['payment']['methods'][number];
export type PayOption = NonNullable<Plan['payment']['option']>;
export type PlanInput = Body<paths['/beauty-plans']['post']>;
export type PlanUpdate = Body<paths['/beauty-plans/{planId}']['put']>;
export type PlanOverview = Ok<paths['/beauty-plans/{planId}/overview']['get']>;
export type PlanEvent = PlanOverview['events'][number];
export type PlanVersion = PlanOverview['versions'][number];
export type PlanCharge = PlanOverview['charges'][number];
export type PatientPlan = Ok<paths['/beauty-plans/{planId}/preview']['get']>;
export type PlanList = Ok<paths['/beauty-plans']['get']>;
export type PlanListRow = PlanList['items'][number];
export type PlanSettings = Ok<paths['/beauty-plans/settings']['get']>;
export type PlanSettingsInput = Body<paths['/beauty-plans/settings']['put']>;
export type Procedure = Ok<paths['/procedures']['get']>['items'][number];
export type PublicPlanStatus = Ok<paths['/public/beauty-plans/{token}']['get']>;
export type PublicPay = NonNullable<PublicPlanStatus['pay']>;

export const PLAN_STATUSES = ['draft', 'sent', 'viewed', 'accepted', 'in_progress', 'completed', 'declined', 'expired', 'cancelled'] as const satisfies readonly PlanStatus[];
export const PLAN_METHODS = ['pix', 'boleto', 'card'] as const satisfies readonly PlanMethod[];
export const SEND_CHANNELS = ['whatsapp', 'email', 'portal'] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];
