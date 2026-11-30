import { ALL, ALL_OWN, at, L, OWN, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Agenda (professionals, rooms, appointments, waitlist) and the Daily Briefing: permissions
 * (merged into the catalog by catalog-build2.ts). Appointment keys accept an own scope: a
 * professional with an own grant sees and handles only the appointments they attend.
 */
const READ = 'agenda.appointment.read';
const BOOK = 'agenda.appointment.book';
const CANCEL = 'agenda.appointment.cancel';
const ATTENDANCE = 'agenda.attendance.manage';
const CONFIRM = 'agenda.confirmation.send';
const AVAILABILITY = 'agenda.availability.manage';
const RESOURCES = 'agenda.resource.manage';
const WAITLIST_READ = 'agenda.waitlist.read';
const WAITLIST_MANAGE = 'agenda.waitlist.manage';
const REMINDERS = 'agenda.reminder.manage';
const BRIEFING = 'briefing.daily.read';
const PORTAL_RESPOND = 'agenda.portal.respond';

export const AGENDA_PERMISSIONS = { READ, BOOK, CANCEL, ATTENDANCE, CONFIRM, AVAILABILITY, RESOURCES, WAITLIST_READ, WAITLIST_MANAGE, REMINDERS, BRIEFING, PORTAL_RESPOND } as const;

const CLINIC_TEAM = [READ, BOOK, CANCEL, ATTENDANCE, CONFIRM, AVAILABILITY, WAITLIST_READ, WAITLIST_MANAGE, BRIEFING];

export const permissions: ModulePermissions = {
  defs: [
    [READ, ALL_OWN, L('Ver a agenda', 'View the schedule', 'Ver la agenda')],
    [BOOK, ALL_OWN, L('Agendar e remarcar consultas', 'Book and reschedule appointments', 'Agendar y reprogramar citas')],
    [CANCEL, ALL_OWN, L('Cancelar e restaurar consultas', 'Cancel and restore appointments', 'Cancelar y restaurar citas')],
    [ATTENDANCE, ALL_OWN, L('Registrar chegada e faltas', 'Record arrivals and no-shows', 'Registrar llegadas y ausencias')],
    [CONFIRM, ALL_OWN, L('Pedir e registrar a confirmação do paciente', 'Request and record patient confirmations', 'Pedir y registrar la confirmación del paciente')],
    [AVAILABILITY, ALL_OWN, L('Bloquear horários e liberar horários extras', 'Block time and open extra hours', 'Bloquear horarios y abrir horarios extra')],
    [RESOURCES, ALL, L('Gerenciar salas, profissionais e horários de atendimento', 'Manage rooms, professionals and working hours', 'Gestionar salas, profesionales y horarios de atención')],
    [WAITLIST_READ, ALL, L('Ver a lista de espera', 'View the waitlist', 'Ver la lista de espera')],
    [WAITLIST_MANAGE, ALL, L('Gerenciar a lista de espera e encaixes', 'Manage the waitlist and fit-ins', 'Gestionar la lista de espera y los encajes')],
    [REMINDERS, ALL, L('Configurar lembretes e confirmações automáticas', 'Configure automatic reminders and confirmations', 'Configurar recordatorios y confirmaciones automáticas'), { sensitive: true }],
    [BRIEFING, ALL_OWN, L('Ver o resumo do dia (Início)', 'View the daily briefing (Home)', 'Ver el resumen del día (Inicio)')],
    [PORTAL_RESPOND, [OWN], L('Confirmar ou recusar as próprias consultas (paciente)', 'Confirm or decline one’s own appointments (patient)', 'Confirmar o rechazar las propias citas (paciente)'), { selfService: true }],
  ],
  roles: {
    unit_manager: at('clinic', [...CLINIC_TEAM, RESOURCES, REMINDERS]),
    professional: at('own', [READ, BOOK, CANCEL, ATTENDANCE, CONFIRM, AVAILABILITY, BRIEFING]),
    reception: at('clinic', CLINIC_TEAM),
    finance: at('organization', [BRIEFING]),
  },
};
