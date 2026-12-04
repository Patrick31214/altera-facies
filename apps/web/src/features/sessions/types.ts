import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } } ? Json<R> : T extends { responses: { 201: infer R } } ? Json<R> : never;

/** Shapes of the sessions and records API (generated from the action registry's OpenAPI). */
export type Session = Ok<paths['/sessions/{sessionId}']['get']>;
export type SessionStatus = Session['status'];
export type SessionSafety = Ok<paths['/sessions/{sessionId}/safety']['get']>;
export type SafetyLot = SessionSafety['hyaluronidase']['lots'][number];
export type ChecklistTemplate = Ok<paths['/checklist-template']['get']>;
export type TemplateItem = ChecklistTemplate['items'][number];
export type ClinicalRecord = Ok<paths['/records/{recordId}']['get']>;
export type RecordApplication = ClinicalRecord['applications'][number];
export type StockLot = Ok<paths['/stock/lots']['get']>['items'][number];
export type ProductKind = RecordApplication['productKind'];
export type StockUnit = RecordApplication['unit'];
export type Side = RecordApplication['side'];
export type ChecklistPhase = TemplateItem['phase'];

export const PHASES: readonly ChecklistPhase[] = ['before', 'during', 'after'];
export const PRODUCT_KINDS: readonly ProductKind[] = ['toxin', 'filler', 'biostimulator', 'skinbooster', 'hyaluronidase', 'anesthetic', 'other'];
/** Products that must name a lot (traceability; hyaluronidase always). The server enforces the same rule. */
export const TRACKED_KINDS: ReadonlySet<ProductKind> = new Set(['toxin', 'filler', 'biostimulator', 'skinbooster', 'hyaluronidase']);
export const UNITS: readonly StockUnit[] = ['U', 'ml', 'vial'];
export const SIDES: readonly Side[] = ['midline', 'bilateral', 'left', 'right'];

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The session screen (an overlay with its own URL). */
export const sessionHref = (id: string) => `/sessoes/${id}`;
