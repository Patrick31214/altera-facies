import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } }
  ? Json<R>
  : T extends { responses: { 201: infer R } }
    ? Json<R>
    : never;

/** Shapes of the patients and anamnesis API (generated from the action registry's OpenAPI). */
export type PatientList = Ok<paths['/patients']['get']>;
export type PatientItem = PatientList['items'][number];
export type Patient = Ok<paths['/patients/{patientId}']['get']>;
export type PatientAlert = Patient['alerts'][number];
export type PatientConsent = Patient['consents'][number];
export type AnamnesisOverview = Ok<paths['/patients/{patientId}/anamnesis']['get']>;
export type AnamnesisSummary = AnamnesisOverview['items'][number];
export type AnamnesisDetail = Ok<paths['/anamnesis/responses/{responseId}']['get']>;
export type AnamnesisSection = AnamnesisDetail['version']['sections'][number];
export type AnamnesisQuestion = AnamnesisSection['questions'][number];
export type Answers = AnamnesisDetail['answers'];
export type Answer = Answers[string];
export type PatientSessions = Ok<paths['/patients/{patientId}/sessions']['get']>;
export type PatientSession = PatientSessions['items'][number];
export type PatientPhotos = Ok<paths['/patients/{patientId}/photos']['get']>;
export type PatientPhoto = PatientPhotos['items'][number];

/** Tabs of the patient record (screen 4); the pt-BR slug lives in `?aba=`. */
export const PATIENT_TABS = ['resumo', 'anamnese', 'sessoes', 'fotos', 'documentos', 'financeiro', 'passaporte'] as const;
export type PatientTab = (typeof PATIENT_TABS)[number];
export const parsePatientTab = (v: string | null | undefined): PatientTab =>
  (PATIENT_TABS as readonly string[]).includes(v ?? '') ? (v as PatientTab) : 'resumo';

/** How the list search box reads what is typed. */
export const SEARCH_MODES = ['name', 'phone', 'document'] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];
export const parseSearchMode = (v: string | null): SearchMode =>
  (SEARCH_MODES as readonly string[]).includes(v ?? '') ? (v as SearchMode) : 'name';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const patientHref = (id: string, tab?: PatientTab) => `/pacientes/${id}${tab && tab !== 'resumo' ? `?aba=${tab}` : ''}`;
