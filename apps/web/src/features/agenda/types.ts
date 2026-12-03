import type { paths } from '@af/sdk';

type Json<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {
  responses: { 200: { content: { 'application/json': infer T } } };
}
  ? T
  : never;

export type AppointmentPage = Json<'/agenda/clinics/{clinicId}/appointments', 'get'>;
export type Appointment = AppointmentPage['items'][number];
export type AppointmentDetail = Json<'/agenda/appointments/{appointmentId}', 'get'>;
export type Month = Json<'/agenda/clinics/{clinicId}/month', 'get'>;
export type Resources = Json<'/agenda/clinics/{clinicId}/resources', 'get'>;
export type Professional = Resources['professionals'][number];
export type Room = Resources['rooms'][number];
export type WaitlistPage = Json<'/agenda/clinics/{clinicId}/waitlist', 'get'>;
export type WaitlistEntry = WaitlistPage['items'][number];
export type WaitlistMatches = Json<'/agenda/clinics/{clinicId}/waitlist/matches', 'get'>;
export type ReminderRule = Json<'/agenda/clinics/{clinicId}/reminder-rules', 'get'>['items'][number];
export type Staff = Json<'/agenda/clinics/{clinicId}/staff', 'get'>['items'][number];
export type Procedure = Json<'/procedures', 'get'>['items'][number];
export type PatientHit = Json<'/patients', 'get'>['items'][number];

export type AgendaView = 'dia' | 'semana' | 'mes';
export type AgendaFilter = 'nao-confirmadas' | 'primeira-consulta' | null;

/** What the person may do in this unit's agenda (UI hints; the API enforces every one). */
export interface AgendaCaps {
  /** Whole unit (false: only the appointments they attend). */
  readonly wide: boolean;
  readonly read: boolean;
  readonly book: boolean;
  readonly cancel: boolean;
  readonly attendance: boolean;
  readonly confirm: boolean;
  readonly availability: boolean;
  readonly resources: boolean;
  readonly waitlistRead: boolean;
  readonly waitlistManage: boolean;
  readonly reminders: boolean;
  readonly patientsRead: boolean;
}

export interface AgendaScope {
  readonly orgId: string;
  readonly clinicId: string;
  readonly clinicName: string;
  readonly userId: string;
  readonly timeZone: string;
  readonly caps: AgendaCaps;
}

export interface Conflict {
  readonly kind: 'professional' | 'room' | 'patient' | 'unavailable' | 'outside_hours';
  readonly appointmentId: string | null;
  readonly startsAt: string;
  readonly endsAt: string;
}
