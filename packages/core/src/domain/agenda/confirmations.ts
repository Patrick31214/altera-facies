import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agendaBookings, agendaConfirmationRequests, agendaReminderRules, applyContext, clinics, newId, patients, procedures, treatmentSessions, users, withContext, type Tx } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext, Services } from '../../actions/types';
import { defineProposalEffects } from '../../ai/effects';
import { writeAudit } from '../../audit/writer';
import { AppError } from '../../errors';
import type { Locale } from '../../i18n/index';
import { patientMessenger } from '../../platform/patient-messenger';
import { notify } from '../../platform/notifications';
import { clinicChannel, userChannel } from '../../platform/realtime';
import { iso, isoOrNull, requireActor, S, zId, zIso, zReason } from '../shared';
import { hasConsent, patientDisplayName } from '../clinical/patients';
import { clinicOf, orgOf, ownScope, unitScope } from '../clinical/shared';
import { requireOnAppointment } from './access';
import { PATIENT_RESPONSE_CATEGORY } from './messages';
import { assertVersion } from './booking';
import { appointmentHref, appointmentView, clinicPeopleWith, ensureBooking, loadAppointment, zAppointment } from './model';
import { AGENDA_PERMISSIONS as P } from './permissions';
import { localParts } from './time';

/**
 * Confirmations and reminders. A message to a patient goes out only because a person asked for
 * it (the "pedir confirmação" action) or because a person configured a reminder rule for the
 * unit (law 15: nothing that spends money starts by itself). Messages go through the patient
 * messenger (purpose 'appointment'); the patient answers with a one-time link, in the portal or
 * by replying (the messaging module hands replies to `applyPatientReply`). A "não poderei ir" is
 * surfaced to named people; the appointment is never cancelled by itself.
 */
const TAGS = ['agenda'];
type MessageCtx = Pick<ActionContext, 'tx' | 'afterCommit'> & { services: Services };

const hashToken = (token: string) => createHash('sha256').update(token).digest();
export const confirmationUrl = (appUrl: string, token: string) => new URL(`/v1/agenda/confirmacao/${token}`, appUrl).toString();

// ── Reminder rules ────────────────────────────────────────────────────────────────────
export const zReminderRule = z.object({ id: zId(), kind: z.enum(['confirmation', 'reminder']), minutesBefore: z.number().int(), active: z.boolean(), removed: z.boolean(), createdBy: zId().nullable(), createdAt: zIso() });
type RuleRow = typeof agendaReminderRules.$inferSelect;
const ruleOut = (r: RuleRow) => ({ id: r.id, kind: r.kind, minutesBefore: r.minutesBefore, active: r.active, removed: r.deletedAt !== null, createdBy: r.createdBy, createdAt: iso(r.createdAt) });

export const listReminderRules = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.reminder_rules.list',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/reminder-rules',
  summary: S('Lembretes automáticos da unidade', 'Automatic reminders of the unit', 'Recordatorios automáticos de la unidad'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId() }),
  output: z.object({ items: z.array(zReminderRule) }),
  handler: async (ctx, input) => {
    if (input.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
    const rows = await ctx.tx.select().from(agendaReminderRules).where(eq(agendaReminderRules.clinicId, input.clinicId)).orderBy(asc(agendaReminderRules.kind), desc(agendaReminderRules.minutesBefore));
    return { items: rows.map(ruleOut) };
  },
});

const ruleBase = { auth: 'session', tenant: 'clinic', tags: TAGS, permission: P.REMINDERS, scope: unitScope, audit: 'mutation', ai: 'propose', successStatus: 200 } as const;

async function loadRule(ctx: ActionContext, ruleId: string) {
  const [r] = await ctx.tx.select().from(agendaReminderRules).where(and(eq(agendaReminderRules.id, ruleId), eq(agendaReminderRules.clinicId, clinicOf(ctx)))).for('update');
  if (!r) throw new AppError('not_found', { details: { resource: 'reminder_rule' } });
  return r;
}

export const createReminderRule = defineAction({
  ...ruleBase,
  successStatus: 201,
  id: 'agenda.reminder_rules.create',
  method: 'POST',
  path: '/agenda/reminder-rules',
  summary: S('Criar lembrete automático', 'Create an automatic reminder', 'Crear recordatorio automático'),
  input: z.object({ kind: z.enum(['confirmation', 'reminder']), minutesBefore: z.number().int().min(30).max(20160) }),
  output: zReminderRule,
  handler: async (ctx, input) => {
    const [r] = await ctx.tx.insert(agendaReminderRules).values({ id: newId(), organizationId: orgOf(ctx), clinicId: clinicOf(ctx), kind: input.kind, minutesBefore: input.minutesBefore }).returning();
    await ctx.audit({ action: 'agenda.reminder_rules.create', targetType: 'reminder_rule', targetId: r!.id, clinicId: r!.clinicId, after: ruleOut(r!) });
    return ruleOut(r!);
  },
});

export const updateReminderRule = defineAction({
  ...ruleBase,
  id: 'agenda.reminder_rules.update',
  method: 'PATCH',
  path: '/agenda/reminder-rules/{ruleId}',
  summary: S('Ligar, desligar ou ajustar lembrete', 'Turn a reminder on, off or adjust it', 'Activar, desactivar o ajustar recordatorio'),
  input: z.object({ ruleId: zId(), active: z.boolean().optional(), minutesBefore: z.number().int().min(30).max(20160).optional() }),
  output: zReminderRule,
  handler: async (ctx, input) => {
    const before = await loadRule(ctx, input.ruleId);
    if (before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'removed' } });
    const { ruleId, ...patch } = input;
    const [r] = await ctx.tx.update(agendaReminderRules).set(patch).where(eq(agendaReminderRules.id, ruleId)).returning();
    await ctx.audit({ action: 'agenda.reminder_rules.update', targetType: 'reminder_rule', targetId: ruleId, clinicId: r!.clinicId, before: ruleOut(before), after: ruleOut(r!) });
    return ruleOut(r!);
  },
});

export const removeReminderRule = defineAction({
  ...ruleBase,
  id: 'agenda.reminder_rules.remove',
  method: 'POST',
  path: '/agenda/reminder-rules/{ruleId}/remove',
  summary: S('Remover lembrete automático', 'Remove an automatic reminder', 'Quitar recordatorio automático'),
  input: z.object({ ruleId: zId(), reason: zReason() }),
  output: zReminderRule,
  handler: async (ctx, input) => {
    const before = await loadRule(ctx, input.ruleId);
    if (before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'removed' } });
    const [r] = await ctx.tx.update(agendaReminderRules).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason, active: false }).where(eq(agendaReminderRules.id, input.ruleId)).returning();
    await ctx.audit({ action: 'agenda.reminder_rules.remove', targetType: 'reminder_rule', targetId: input.ruleId, clinicId: r!.clinicId, reason: input.reason });
    return ruleOut(r!);
  },
});

export const restoreReminderRule = defineAction({
  ...ruleBase,
  id: 'agenda.reminder_rules.restore',
  method: 'POST',
  path: '/agenda/reminder-rules/{ruleId}/restore',
  summary: S('Restaurar lembrete automático (desligado)', 'Restore an automatic reminder (off)', 'Restaurar recordatorio automático (desactivado)'),
  input: z.object({ ruleId: zId() }),
  output: zReminderRule,
  handler: async (ctx, input) => {
    const before = await loadRule(ctx, input.ruleId);
    if (!before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_removed' } });
    // Restored switched off: turning it on again is an explicit decision.
    const [r] = await ctx.tx.update(agendaReminderRules).set({ deletedAt: null, deletionReason: null, active: false }).where(eq(agendaReminderRules.id, input.ruleId)).returning();
    await ctx.audit({ action: 'agenda.reminder_rules.restore', targetType: 'reminder_rule', targetId: input.ruleId, clinicId: r!.clinicId });
    return ruleOut(r!);
  },
});

// ── Sending ───────────────────────────────────────────────────────────────────────────
const TEXTS: Record<'confirmation' | 'reminder', Record<Locale, string>> = {
  confirmation: {
    'pt-BR': 'Olá, {name}! Sua consulta na {clinic} está marcada para {date} às {time}{with}. Confirme sua presença ou avise se não puder vir: {link}',
    en: 'Hello, {name}! Your appointment at {clinic} is on {date} at {time}{with}. Please confirm or let us know if you cannot come: {link}',
    es: '¡Hola, {name}! Su cita en {clinic} es el {date} a las {time}{with}. Confirme su asistencia o avise si no puede venir: {link}',
  },
  reminder: {
    'pt-BR': 'Olá, {name}! Lembrete: sua consulta na {clinic} é em {date} às {time}{with}.',
    en: 'Hello, {name}! Reminder: your appointment at {clinic} is on {date} at {time}{with}.',
    es: '¡Hola, {name}! Recordatorio: su cita en {clinic} es el {date} a las {time}{with}.',
  },
};
const WITH: Record<Locale, string> = { 'pt-BR': ' com {pro}', en: ' with {pro}', es: ' con {pro}' };
const fill = (s: string, p: Record<string, string>) => s.replace(/\{(\w+)\}/g, (m, k: string) => p[k] ?? m);

export interface SendRequest {
  readonly orgId: string;
  readonly sessionId: string;
  readonly kind: 'confirmation' | 'reminder';
  readonly ruleId: string | null;
  readonly requestedBy: string | null;
}

/**
 * Sends one confirmation request or reminder (consent checked, link token stored hashed, the
 * message through the patient messenger) in the caller's transaction.
 */
export async function sendAppointmentMessage(ctx: MessageCtx, v: SendRequest): Promise<{ requestId: string; channel: string }> {
  const [session] = await ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, v.sessionId), eq(treatmentSessions.organizationId, v.orgId), isNull(treatmentSessions.deletedAt)));
  if (!session) throw new AppError('not_found', { details: { resource: 'appointment' } });
  if (session.status !== 'scheduled') throw new AppError('invalid_state', { details: { status: session.status } });
  const now = ctx.services.now();
  if (session.startsAt <= now) throw new AppError('invalid_state', { details: { reason: 'appointment_started' } });
  if (!(await hasConsent(ctx, v.orgId, session.patientId, 'messaging', now))) throw new AppError('consent_required', { details: { purpose: 'messaging' } });
  const [[patient], [clinic], pro] = await Promise.all([
    ctx.tx.select().from(patients).where(eq(patients.id, session.patientId)),
    ctx.tx.select({ name: clinics.name, tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, session.clinicId)),
    session.professionalId ? ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, session.professionalId)) : Promise.resolve([]),
  ]);
  const locale = (patient!.preferredLocale ?? 'pt-BR');
  const name = (await patientDisplayName(ctx as unknown as ActionContext, patient!)).split(' ')[0] ?? '';
  const local = localParts(session.startsAt, clinic!.tz);
  const date = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: clinic!.tz }).format(session.startsAt);
  const token = v.kind === 'confirmation' ? randomBytes(32).toString('base64url') : null;
  const link = token ? confirmationUrl(ctx.services.config.appUrl, token) : '';
  const params = { name, clinic: clinic!.name, date, time: local.time, with: pro[0]?.name ? fill(WITH[locale], { pro: pro[0].name }) : '', link };
  const requestId = newId();
  await ctx.tx.insert(agendaConfirmationRequests).values({
    id: requestId,
    organizationId: v.orgId,
    clinicId: session.clinicId,
    sessionId: session.id,
    patientId: session.patientId,
    kind: v.kind,
    ruleId: v.ruleId,
    requestedBy: v.requestedBy,
    tokenHash: token ? hashToken(token) : null,
    sentAt: now,
    expiresAt: session.startsAt,
  });
  const sent = await patientMessenger().send(ctx, {
    orgId: v.orgId,
    clinicId: session.clinicId,
    patientId: session.patientId,
    purpose: 'appointment',
    text: fill(TEXTS[v.kind][locale], params),
    template: { key: v.kind === 'confirmation' ? 'appointment_confirmation' : 'appointment_reminder', params: v.kind === 'confirmation' ? [params.name, params.clinic, params.date, params.time, params.link] : [params.name, params.clinic, params.date, params.time] },
    portalLink: null,
    source: { type: 'agenda_confirmation_request', id: requestId },
    actorUserId: v.requestedBy,
  });
  await ctx.tx.update(agendaConfirmationRequests).set({ channel: sent.channel, messageId: sent.messageId }).where(eq(agendaConfirmationRequests.id, requestId));
  if (v.kind === 'confirmation') {
    const booking = await ensureBooking(ctx, { session, booking: (await ctx.tx.select().from(agendaBookings).where(eq(agendaBookings.sessionId, session.id)))[0] ?? null });
    if (booking.confirmationStatus === 'unconfirmed') await ctx.tx.update(agendaBookings).set({ confirmationStatus: 'requested' }).where(eq(agendaBookings.id, booking.id));
  }
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(v.orgId, session.clinicId, 'agenda'), { type: 'appointment.changed', data: { appointmentId: session.id, kind: 'confirmation_requested' } }));
  return { requestId, channel: sent.channel };
}

export const requestConfirmation = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.confirmations.request',
  method: 'POST',
  path: '/agenda/appointments/{appointmentId}/confirmation-request',
  summary: S('Pedir confirmação ao paciente', 'Ask the patient to confirm', 'Pedir confirmación al paciente'),
  tags: TAGS,
  permission: P.CONFIRM,
  scope: ownScope,
  audit: 'mutation',
  // Sends a paid message: the AI may only propose it.
  ai: 'propose',
  input: z.object({ appointmentId: zId(), kind: z.enum(['confirmation', 'reminder']).default('confirmation') }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.CONFIRM, row.session);
    const sent = await sendAppointmentMessage(ctx, { orgId: orgOf(ctx), sessionId: row.session.id, kind: input.kind, ruleId: null, requestedBy: requireActor(ctx).userId });
    await ctx.audit({ action: 'agenda.confirmations.request', targetType: 'appointment', targetId: row.session.id, clinicId: row.session.clinicId, after: { kind: input.kind, channel: sent.channel, requestId: sent.requestId } });
    return appointmentView(ctx, await loadAppointment(ctx, row.session.id));
  },
});

defineProposalEffects('agenda.confirmations.request', (_input, locale) => [{ 'pt-BR': 'Mensagem enviada ao paciente (tarifada)', en: 'Message sent to the patient (charged)', es: 'Mensaje enviado al paciente (con costo)' }[locale]]);

export const recordConfirmation = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.confirmations.record',
  method: 'POST',
  path: '/agenda/appointments/{appointmentId}/confirmation',
  summary: S('Registrar confirmação (telefone ou presencial)', 'Record a confirmation (phone or in person)', 'Registrar confirmación (teléfono o en persona)'),
  tags: TAGS,
  permission: P.CONFIRM,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ appointmentId: zId(), status: z.enum(['confirmed', 'declined', 'unconfirmed']), via: z.enum(['phone', 'in_person']).default('phone'), expectedVersion: z.string().max(40).nullish() }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.CONFIRM, row.session);
    assertVersion(row, input.expectedVersion);
    if (row.session.status !== 'scheduled') throw new AppError('invalid_state', { details: { status: row.session.status } });
    const booking = await ensureBooking(ctx, row);
    const clear = input.status === 'unconfirmed';
    await ctx.tx
      .update(agendaBookings)
      .set({ confirmationStatus: input.status, confirmationAt: clear ? null : ctx.services.now(), confirmationVia: clear ? null : input.via })
      .where(eq(agendaBookings.id, booking.id));
    await ctx.audit({ action: 'agenda.confirmations.record', targetType: 'appointment', targetId: row.session.id, clinicId: row.session.clinicId, before: { status: booking.confirmationStatus }, after: { status: input.status, via: clear ? null : input.via } });
    ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(orgOf(ctx), row.session.clinicId, 'agenda'), { type: 'appointment.changed', data: { appointmentId: row.session.id, kind: 'confirmation' } }));
    return appointmentView(ctx, await loadAppointment(ctx, row.session.id));
  },
});

// ── Patient answers ───────────────────────────────────────────────────────────────────
type RequestRow = typeof agendaConfirmationRequests.$inferSelect;

/**
 * Applies a patient's answer: the booking's confirmation, the request's response; a decline is
 * surfaced to the professional and the people who handle confirmations (nobody unanswered).
 */
async function applyResponse(
  ctx: MessageCtx,
  req: RequestRow,
  response: 'confirmed' | 'declined',
  via: 'link' | 'portal' | 'reply',
  audit: (r: { action: string; organizationId: string; clinicId: string; targetType: string; targetId: string; before: unknown; after: unknown }) => Promise<void>,
): Promise<{ status: 'confirmed' | 'declined' }> {
  const [session] = await ctx.tx.select().from(treatmentSessions).where(eq(treatmentSessions.id, req.sessionId)).for('update');
  if (!session || session.deletedAt || session.status !== 'scheduled') throw new AppError('invalid_state', { details: { reason: 'appointment_not_scheduled' } });
  const now = ctx.services.now();
  if (session.startsAt <= now) throw new AppError('link_expired');
  const booking = await ensureBooking(ctx, { session, booking: (await ctx.tx.select().from(agendaBookings).where(eq(agendaBookings.sessionId, session.id)).for('update'))[0] ?? null });
  await ctx.tx.update(agendaConfirmationRequests).set({ response, respondedAt: now, responseVia: via }).where(eq(agendaConfirmationRequests.id, req.id));
  await ctx.tx.update(agendaBookings).set({ confirmationStatus: response, confirmationAt: now, confirmationVia: via }).where(eq(agendaBookings.id, booking.id));
  await audit({ action: 'agenda.confirmations.respond', organizationId: session.organizationId, clinicId: session.clinicId, targetType: 'appointment', targetId: session.id, before: { status: booking.confirmationStatus }, after: { status: response, via } });
  const orgId = session.organizationId;
  if (response === 'declined') {
    const recipients = new Set(await clinicPeopleWith(ctx, orgId, session.clinicId, P.CONFIRM));
    if (session.professionalId) recipients.add(session.professionalId);
    const tz = (await ctx.tx.select({ tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, session.clinicId)))[0]?.tz ?? 'America/Sao_Paulo';
    const local = localParts(session.startsAt, tz);
    await notify(ctx, {
      userIds: [...recipients],
      category: PATIENT_RESPONSE_CATEGORY.key,
      orgId,
      clinicId: session.clinicId,
      title: { 'pt-BR': 'Paciente não poderá comparecer', en: 'Patient cannot come', es: 'El paciente no podrá asistir' },
      body: { 'pt-BR': '{date} às {time} — remarque ou libere o horário.', en: '{date} at {time} — reschedule or free the slot.', es: '{date} a las {time} — reprograme o libere el horario.' },
      params: { date: local.date.split('-').reverse().join('/'), time: local.time },
      link: appointmentHref(session.id),
      priority: 'high',
      source: { type: 'agenda_confirmation_response', id: `${req.id}:${response}` },
    });
  }
  ctx.afterCommit(async () => {
    await ctx.services.realtime.publish(clinicChannel(orgId, session.clinicId, 'agenda'), { type: 'appointment.changed', data: { appointmentId: session.id, kind: `patient_${response}` } });
    if (session.professionalId) await ctx.services.realtime.publish(userChannel(session.professionalId), { type: 'appointment.changed', data: { appointmentId: session.id, kind: `patient_${response}` } });
  });
  return { status: response };
}

async function requestByToken(ctx: ActionContext, token: string): Promise<RequestRow> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError('not_found', { details: { resource: 'confirmation' } });
  const [req] = await ctx.tx.select().from(agendaConfirmationRequests).where(and(eq(agendaConfirmationRequests.tokenHash, hashToken(token)), isNull(agendaConfirmationRequests.deletedAt)));
  if (!req) throw new AppError('not_found', { details: { resource: 'confirmation' } });
  // From here on, row-level security shows only this organization.
  await applyContext(ctx.tx, { scope: 'tenant', userId: null, orgId: req.organizationId });
  return req;
}

const zLinkView = z.object({
  clinicName: z.string(),
  startsAt: zIso(),
  timeZone: z.string(),
  professionalName: z.string().nullable(),
  procedureName: z.string().nullable(),
  /** First name only: the link may be forwarded. */
  patientFirstName: z.string(),
  locale: z.enum(['pt-BR', 'en', 'es']),
  status: z.enum(['open', 'confirmed', 'declined', 'cancelled', 'expired']),
});

async function linkView(ctx: ActionContext, req: RequestRow) {
  const [[session], [clinic]] = await Promise.all([
    ctx.tx.select().from(treatmentSessions).where(eq(treatmentSessions.id, req.sessionId)),
    ctx.tx.select({ name: clinics.name, tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, req.clinicId)),
  ]);
  const [[patient], pro, proc, [booking]] = await Promise.all([
    ctx.tx.select().from(patients).where(eq(patients.id, session!.patientId)),
    session!.professionalId ? ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, session!.professionalId)) : Promise.resolve([]),
    session!.procedureId ? ctx.tx.select({ name: procedures.name }).from(procedures).where(eq(procedures.id, session!.procedureId)) : Promise.resolve([]),
    ctx.tx.select().from(agendaBookings).where(eq(agendaBookings.sessionId, session!.id)),
  ]);
  const now = ctx.services.now();
  const status: z.infer<typeof zLinkView>['status'] =
    session!.status === 'cancelled' || session!.deletedAt ? 'cancelled' : session!.status !== 'scheduled' || session!.startsAt <= now ? 'expired' : booking?.confirmationStatus === 'confirmed' ? 'confirmed' : booking?.confirmationStatus === 'declined' ? 'declined' : 'open';
  return {
    clinicName: clinic!.name,
    startsAt: iso(session!.startsAt),
    timeZone: clinic!.tz,
    professionalName: pro[0]?.name ?? null,
    procedureName: proc[0]?.name ?? null,
    patientFirstName: (await patientDisplayName(ctx, patient!)).split(' ')[0] ?? '',
    locale: patient!.preferredLocale,
    status,
  };
}

export const viewConfirmationLink = defineAction({
  auth: 'public',
  tenant: 'none',
  id: 'agenda.confirmation_link.view',
  method: 'GET',
  path: '/agenda/confirmation-links/{token}',
  summary: S('Ver o pedido de confirmação (link do paciente)', 'View a confirmation request (patient link)', 'Ver la solicitud de confirmación (enlace del paciente)'),
  tags: TAGS,
  permission: null,
  dbScope: 'system',
  audit: 'none',
  ai: 'never',
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().max(64) }),
  output: zLinkView,
  handler: async (ctx, input) => linkView(ctx, await requestByToken(ctx, input.token)),
});

export const respondConfirmationLink = defineAction({
  auth: 'public',
  tenant: 'none',
  id: 'agenda.confirmation_link.respond',
  method: 'POST',
  path: '/agenda/confirmation-links/{token}',
  summary: S('Responder ao pedido de confirmação (link do paciente)', 'Answer a confirmation request (patient link)', 'Responder la solicitud de confirmación (enlace del paciente)'),
  tags: TAGS,
  permission: null,
  dbScope: 'system',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().max(64), response: z.enum(['confirmed', 'declined']) }),
  output: zLinkView,
  handler: async (ctx, input) => {
    const req = await requestByToken(ctx, input.token);
    await applyResponse(ctx, req, input.response, 'link', (r) => ctx.audit({ ...r, metadata: { via: 'patient_link', requestId: req.id } }));
    return linkView(ctx, req);
  },
});

// Patient portal (auth: 'patient'): upcoming appointments and the answer.
const zPortalAppointment = z.object({
  id: zId(),
  startsAt: zIso(),
  endsAt: zIso().nullable(),
  timeZone: z.string(),
  clinic: z.object({ id: zId(), name: z.string() }),
  professionalName: z.string().nullable(),
  procedureName: z.string().nullable(),
  roomName: z.string().nullable(),
  confirmation: z.enum(['unconfirmed', 'requested', 'confirmed', 'declined']),
});

async function portalAppointments(ctx: ActionContext, patientId: string, onlyId?: string) {
  const rows = await ctx.tx
    .select({ s: treatmentSessions, b: agendaBookings, clinicName: clinics.name, tz: clinics.timeZone, pro: users.displayName, proc: procedures.name })
    .from(treatmentSessions)
    .innerJoin(clinics, eq(clinics.id, treatmentSessions.clinicId))
    .leftJoin(agendaBookings, eq(agendaBookings.sessionId, treatmentSessions.id))
    .leftJoin(users, eq(users.id, treatmentSessions.professionalId))
    .leftJoin(procedures, eq(procedures.id, treatmentSessions.procedureId))
    .where(and(eq(treatmentSessions.patientId, patientId), isNull(treatmentSessions.deletedAt), eq(treatmentSessions.status, 'scheduled'), gt(treatmentSessions.startsAt, ctx.services.now()), onlyId ? eq(treatmentSessions.id, onlyId) : undefined))
    .orderBy(asc(treatmentSessions.startsAt))
    .limit(20);
  const roomIds = rows.map((r) => r.b?.roomId).filter((x): x is string => !!x);
  const rooms = roomIds.length ? await ctx.tx.execute<{ id: string; name: string }>(sql`select id, name from agenda_rooms where id in (${sql.join(roomIds.map((id) => sql`${id}::uuid`), sql`, `)})`) : { rows: [] };
  return rows.map((r) => ({
    id: r.s.id,
    startsAt: iso(r.s.startsAt),
    endsAt: isoOrNull(r.s.endsAt),
    timeZone: r.tz,
    clinic: { id: r.s.clinicId, name: r.clinicName },
    professionalName: r.pro,
    procedureName: r.proc,
    roomName: rooms.rows.find((x) => x.id === r.b?.roomId)?.name ?? null,
    confirmation: r.b?.confirmationStatus ?? 'unconfirmed',
  }));
}

export const portalListAppointments = defineAction({
  auth: 'patient',
  tenant: 'none',
  id: 'agenda.portal.appointments',
  method: 'GET',
  path: '/portal/agenda/appointments',
  summary: S('Minhas próximas consultas', 'My upcoming appointments', 'Mis próximas citas'),
  tags: ['portal'],
  permission: P.PORTAL_RESPOND,
  audit: 'none',
  ai: 'never',
  input: z.object({ patientId: zId() }),
  output: z.object({ items: z.array(zPortalAppointment) }),
  handler: async (ctx, input) => {
    await enterPatientTenant(ctx, input.patientId);
    return { items: await portalAppointments(ctx, input.patientId) };
  },
});

export const portalRespond = defineAction({
  auth: 'patient',
  tenant: 'none',
  id: 'agenda.portal.respond',
  method: 'POST',
  path: '/portal/agenda/appointments/{appointmentId}/respond',
  summary: S('Confirmar ou avisar que não poderei ir', 'Confirm or say I cannot come', 'Confirmar o avisar que no podré ir'),
  tags: ['portal'],
  permission: P.PORTAL_RESPOND,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ appointmentId: zId(), patientId: zId(), response: z.enum(['confirmed', 'declined']) }),
  output: zPortalAppointment,
  handler: async (ctx, input) => {
    const link = await enterPatientTenant(ctx, input.patientId);
    const [session] = await ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, input.appointmentId), eq(treatmentSessions.patientId, input.patientId), isNull(treatmentSessions.deletedAt)));
    if (!session) throw new AppError('not_found', { details: { resource: 'appointment' } });
    // The answer is recorded on the latest request, or on a portal-only request when none was sent.
    let [req] = await ctx.tx.select().from(agendaConfirmationRequests).where(and(eq(agendaConfirmationRequests.sessionId, session.id), eq(agendaConfirmationRequests.kind, 'confirmation'), isNull(agendaConfirmationRequests.deletedAt))).orderBy(desc(agendaConfirmationRequests.sentAt)).limit(1);
    if (!req) {
      [req] = await ctx.tx
        .insert(agendaConfirmationRequests)
        .values({ id: newId(), organizationId: link.orgId, clinicId: session.clinicId, sessionId: session.id, patientId: session.patientId, kind: 'confirmation', tokenHash: hashToken(randomBytes(32).toString('base64url')), channel: 'portal', sentAt: ctx.services.now(), expiresAt: session.startsAt })
        .returning();
    }
    await applyResponse(ctx, req!, input.response, 'portal', (r) => ctx.audit({ ...r }));
    const [out] = await portalAppointments(ctx, input.patientId, session.id);
    if (!out) throw new AppError('invalid_state', { details: { reason: 'appointment_not_scheduled' } });
    return out;
  },
});

/**
 * For the messaging module: a patient's reply ("sim", "confirmo", "não posso") to the latest
 * open confirmation request, in the caller's transaction (tenant already entered). Returns the
 * appointment answered, or null when there is no open request (the reply then goes to a person).
 */
export async function applyPatientReply(ctx: MessageCtx & { audit: ActionContext['audit'] }, v: { orgId: string; patientId: string; response: 'confirmed' | 'declined' }): Promise<{ appointmentId: string } | null> {
  const [req] = await ctx.tx
    .select({ r: agendaConfirmationRequests })
    .from(agendaConfirmationRequests)
    .innerJoin(treatmentSessions, eq(treatmentSessions.id, agendaConfirmationRequests.sessionId))
    .where(
      and(
        eq(agendaConfirmationRequests.organizationId, v.orgId),
        eq(agendaConfirmationRequests.patientId, v.patientId),
        eq(agendaConfirmationRequests.kind, 'confirmation'),
        isNull(agendaConfirmationRequests.deletedAt),
        isNull(agendaConfirmationRequests.respondedAt),
        eq(treatmentSessions.status, 'scheduled'),
        gt(treatmentSessions.startsAt, ctx.services.now()),
      ),
    )
    .orderBy(desc(agendaConfirmationRequests.sentAt))
    .limit(1);
  if (!req) return null;
  await applyResponse(ctx, req.r, v.response, 'reply', (r) => ctx.audit({ ...r }));
  return { appointmentId: req.r.sessionId };
}

// ── The reminder dispatcher (worker) ──────────────────────────────────────────────────
interface DueRow extends Record<string, unknown> {
  rule_id: string;
  kind: 'confirmation' | 'reminder';
  session_id: string;
  organization_id: string;
  clinic_id: string;
}

/**
 * Sends what the units' reminder rules ask for: appointments starting within each rule's lead
 * time (and at least 15 minutes ahead), not yet messaged for that rule, with the patient's
 * messaging consent; confirmations only while unconfirmed; never to a declined appointment.
 * Each message commits on its own; the unique index (session, rule) makes reruns idempotent.
 */
export async function dispatchAppointmentReminders(services: Services, opts: { limit?: number } = {}): Promise<{ sent: number; failed: number; due: number; stopped: string | null }> {
  const now = services.now();
  const due = await withContext(services.db, { scope: 'system' }, (tx: Tx) =>
    tx.execute<DueRow>(sql`
      select r.id as rule_id, r.kind, s.id as session_id, s.organization_id, s.clinic_id
      from agenda_reminder_rules r
      join treatment_sessions s on s.clinic_id = r.clinic_id and s.deleted_at is null and s.status = 'scheduled'
        and s.starts_at > ${new Date(now.getTime() + 15 * 60_000)}
        and s.starts_at <= ${now}::timestamptz + make_interval(mins => r.minutes_before)
      left join agenda_bookings b on b.session_id = s.id
      where r.active and r.deleted_at is null
        and coalesce(b.confirmation_status, 'unconfirmed') <> 'declined'
        and (r.kind = 'reminder' or coalesce(b.confirmation_status, 'unconfirmed') = 'unconfirmed')
        and not exists (select 1 from agenda_confirmation_requests q where q.session_id = s.id and q.rule_id = r.id and q.deleted_at is null)
        and exists (select 1 from patient_consents c where c.patient_id = s.patient_id and c.purpose = 'messaging' and c.deleted_at is null
                    and c.granted_at <= ${now} and (c.revoked_at is null or c.revoked_at > ${now}))
      order by s.starts_at
      limit ${opts.limit ?? 500}`),
  );
  let sent = 0;
  let failed = 0;
  for (const d of due.rows) {
    const after: (() => Promise<void>)[] = [];
    try {
      await withContext(services.db, { scope: 'tenant', userId: null, orgId: d.organization_id }, async (tx) => {
        const ctx: MessageCtx = { tx, services, afterCommit: (fn) => after.push(fn) };
        const r = await sendAppointmentMessage(ctx, { orgId: d.organization_id, sessionId: d.session_id, kind: d.kind, ruleId: d.rule_id, requestedBy: null });
        await writeAudit(tx, { action: 'agenda.reminders.send', outcome: 'success', actorType: 'system', organizationId: d.organization_id, clinicId: d.clinic_id, targetType: 'appointment', targetId: d.session_id, metadata: { ruleId: d.rule_id, kind: d.kind, channel: r.channel, requestId: r.requestId } });
      });
      sent++;
      for (const fn of after) await fn().catch(() => undefined);
    } catch (error) {
      // Without a connected channel nothing can be sent: stop instead of retrying each row.
      if (error instanceof AppError && (error.code === 'channel_not_connected' || error.code === 'spend_limit_reached' || error.code === 'spend_paused')) return { sent, failed, due: due.rows.length, stopped: error.code };
      failed++;
    }
  }
  return { sent, failed, due: due.rows.length, stopped: null };
}

export const confirmationActions = [listReminderRules, createReminderRule, updateReminderRule, removeReminderRule, restoreReminderRule, requestConfirmation, recordConfirmation, viewConfirmationLink, respondConfirmationLink, portalListAppointments, portalRespond];

