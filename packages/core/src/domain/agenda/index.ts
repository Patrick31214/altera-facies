import type { AnyAction } from '../../actions/types';
import './messages';
import { appointmentActions } from './appointments';
import { briefingActions } from './briefing';
import { confirmationActions } from './confirmations';
import { resourceActions } from './resources';
import { seriesActions } from './series';
import { waitlistActions } from './waitlist';

/** Agenda (professionals, rooms, appointments, waitlist) and the Daily Briefing: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...appointmentActions, ...seriesActions, ...resourceActions, ...waitlistActions, ...confirmationActions, ...briefingActions] as AnyAction[];

export { dispatchAppointmentReminders, applyPatientReply, sendAppointmentMessage } from './confirmations';
export { AGENDA_PERMISSIONS } from './permissions';
export { agendaReach, canOnAppointment, requireOnAppointment, reachFilter, reachCovers, type AgendaReach } from './access';
export { zonedToUtc, dayRange, localParts, addDays } from './time';
export { occurrences, type RecurrenceRule } from './recurrence';
export { waitlistMatches } from './waitlist';
