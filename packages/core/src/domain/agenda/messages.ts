import { L, registerMessages } from '../../i18n/index';
import { defineNotificationCategory } from '../../platform/notifications';

/** Server texts of the agenda and the Daily Briefing: validation messages, permission modules, notification categories. */
registerMessages({
  'permissions.module.agenda': L('Agenda', 'Schedule', 'Agenda'),
  'permissions.module.briefing': L('Resumo do dia', 'Daily briefing', 'Resumen del día'),
  'validation.agenda_professional': L('Este profissional não atende nesta unidade.', 'This professional does not attend at this unit.', 'Este profesional no atiende en esta unidad.'),
  'validation.agenda_room': L('Sala inexistente ou desativada nesta unidade.', 'Room not found or inactive at this unit.', 'Sala inexistente o desactivada en esta unidad.'),
  'validation.agenda_procedure': L('Procedimento inexistente ou desativado.', 'Procedure not found or inactive.', 'Procedimiento inexistente o desactivado.'),
  'validation.agenda_duration': L('Informe a duração (ou escolha um procedimento).', 'Enter the duration (or choose a procedure).', 'Indique la duración (o elija un procedimiento).'),
  'validation.agenda_date': L('Data inválida.', 'Invalid date.', 'Fecha inválida.'),
  'validation.agenda_series_end': L('Informe o número de consultas ou a data final (apenas um).', 'Enter the number of appointments or the end date (only one).', 'Indique el número de citas o la fecha final (solo uno).'),
  'validation.agenda_range': L('Período inválido.', 'Invalid period.', 'Período inválido.'),
  'validation.agenda_time_zone': L('Fuso horário inválido.', 'Invalid time zone.', 'Zona horaria inválida.'),
  'validation.agenda_member': L('Esta pessoa não faz parte da equipe desta unidade.', 'This person is not on this unit’s team.', 'Esta persona no forma parte del equipo de esta unidad.'),
  'validation.agenda_hours_overlap': L('Os intervalos de atendimento se sobrepõem.', 'The working intervals overlap.', 'Los intervalos de atención se superponen.'),
  'validation.agenda_series_empty': L('A regra não gera nenhuma data.', 'The rule produces no dates.', 'La regla no genera ninguna fecha.'),
  'validation.agenda_past': L('Não é possível agendar no passado.', 'Appointments cannot be booked in the past.', 'No es posible agendar en el pasado.'),
  'validation.agenda_not_started': L('A consulta ainda não começou.', 'The appointment has not started yet.', 'La cita aún no ha comenzado.'),
  'validation.agenda_slot_mismatch': L('O horário não atende às preferências da lista de espera.', 'The time does not match the waitlist preferences.', 'El horario no coincide con las preferencias de la lista de espera.'),
});

export const WAITLIST_MATCH_CATEGORY = defineNotificationCategory({
  key: 'agenda.waitlist_match',
  label: L('Horário liberado com lista de espera', 'Freed slot with waitlist matches', 'Horario liberado con lista de espera'),
  description: L('Quando uma consulta é cancelada e há pacientes na lista de espera para aquele horário.', 'When an appointment is cancelled and waitlisted patients fit that time.', 'Cuando se cancela una cita y hay pacientes en lista de espera para ese horario.'),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

export const PATIENT_RESPONSE_CATEGORY = defineNotificationCategory({
  key: 'agenda.patient_response',
  label: L('Paciente avisou que não poderá ir', 'Patient said they cannot come', 'El paciente avisó que no podrá ir'),
  description: L('Quando um paciente responde à confirmação dizendo que não poderá comparecer.', 'When a patient answers a confirmation saying they cannot come.', 'Cuando un paciente responde a la confirmación diciendo que no podrá asistir.'),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});
