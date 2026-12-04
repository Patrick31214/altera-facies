'use client';

import { CalendarCheck, ChatCircleText, CheckCircle, ClockCounterClockwise, Door, Prohibit, Stethoscope, UserCircle, XCircle } from '@af/ui/icons';
import { ApiError } from '@af/sdk';
import { Button, Checkbox, DatePicker, Field, Icon, NumberInput, Pill, SegmentedControl, Select, Textarea, TextInput, useToast } from '@af/ui';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useAgendaMutation } from './data';
import { agendaFieldErrors, ConflictList, conflictsOf, statusPill, useAgendaFormat } from './parts';
import { local, toInstant } from './time';
import type { AgendaScope, AppointmentDetail, Resources } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: AgendaScope;
  readonly resources: Resources;
  readonly detail: AppointmentDetail;
  readonly section: string | null;
}

/** One appointment: status, confirmation, arrival and no-show, reschedule, notes, cancel/restore. */
export function AppointmentOverlay({ mode, scope, resources, detail, section }: Props) {
  const { t } = useApp();
  const f = useAgendaFormat(scope.timeZone);
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/agenda?dia=${local(detail.startsAt, scope.timeZone).date}`}
      size="lg"
      eyebrow={t('agenda.appointment.eyebrow')}
      title={detail.patient.displayName}
      description={`${f.dateTime(detail.startsAt)} – ${f.time(detail.endsAt)}`}
    >
      <AppointmentBody scope={scope} resources={resources} initial={detail} section={section} />
    </RouteSheet>
  );
}

function AppointmentBody({ scope, resources, initial, section }: { scope: AgendaScope; resources: Resources; initial: AppointmentDetail; section: string | null }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const mutate = useAgendaMutation();
  const f = useAgendaFormat(scope.timeZone);
  const [a, setA] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const pill = statusPill(a);
  const scheduled = a.status === 'scheduled';
  const [openedAt] = useState(() => Date.now());
  const started = new Date(a.startsAt).getTime() <= openedAt;

  useEffect(() => {
    if (section) document.getElementById(`secao-${section}`)?.scrollIntoView({ block: 'start' });
  }, [section]);

  const refresh = async () => setA(await call((api) => api.GET('/agenda/appointments/{appointmentId}', { params: { path: { appointmentId: a.id } } })));

  /** Offline-capable small actions: they keep the sheet open and confirm the save. */
  const quick = async (key: string, path: string, body: Record<string, unknown>, label: string) => {
    setBusy(key);
    setError(null);
    try {
      const r = await mutate('POST', path, { ...body, expectedVersion: a.version }, label, `/agenda/consultas/${a.id}`);
      if (r.status === 'queued') toast.info(t('agenda.offline.queued'));
      else {
        toast.success(t('common.saved'));
        await refresh();
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack stack--lg agenda-sheet">
      <div className="row agenda-sheet__pills">
        <Pill tone={pill.tone}>{t(pill.key)}</Pill>
        {a.patient.firstVisit && scheduled && <Pill tone="toxin">{t('agenda.firstVisit')}</Pill>}
        {a.attendance.noShows > 0 && <Pill tone="warn">{t('agenda.appointment.noShows', { count: a.attendance.noShows })}</Pill>}
        {a.series && <Pill tone="line">{t('agenda.appointment.series')}</Pill>}
      </div>

      <dl className="agenda-facts">
        <div>
          <dt>
            <Icon icon={Stethoscope} /> {t('agenda.field.procedure')}
          </dt>
          <dd>{a.procedure?.name ?? a.procedureSummary ?? t('agenda.none')}</dd>
        </div>
        <div>
          <dt>
            <Icon icon={UserCircle} /> {t('agenda.field.professional')}
          </dt>
          <dd>{a.professional?.name ?? t('agenda.none')}</dd>
        </div>
        <div>
          <dt>
            <Icon icon={Door} /> {t('agenda.field.room')}
          </dt>
          <dd>{a.room?.name ?? t('agenda.none')}</dd>
        </div>
        <div>
          <dt>
            <Icon icon={ClockCounterClockwise} /> {t('agenda.field.duration')}
          </dt>
          <dd>{t('agenda.minutes', { count: a.durationMinutes })}</dd>
        </div>
      </dl>
      {a.cancelledAt && (
        <p className="agenda-note agenda-note--muted">
          {t('agenda.appointment.cancelledInfo', { when: f.dateTime(a.cancelledAt), reason: a.cancellationReason ?? '' })}
          {a.cancelledByPatient ? ` · ${t('agenda.appointment.byPatient')}` : ''}
        </p>
      )}

      <section className="agenda-section" aria-labelledby="ag-confirm" id="secao-confirmacao">
        <h3 id="ag-confirm" className="agenda-section__title">
          <Icon icon={CalendarCheck} /> {t('agenda.appointment.confirmation')}
        </h3>
        <p className="small">
          {t(`agenda.confirmation.${a.confirmation.status}`)}
          {a.confirmation.at && a.confirmation.via ? ` · ${t(`agenda.via.${a.confirmation.via}`)} · ${f.dateTime(a.confirmation.at)}` : ''}
        </p>
        {scheduled && a.can.confirm && (
          <div className="row agenda-actions">
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'request'}
              leadingIcon={<Icon icon={ChatCircleText} />}
              onClick={async () => {
                setBusy('request');
                setError(null);
                try {
                  setA({ ...a, ...(await call((api) => api.POST('/agenda/appointments/{appointmentId}/confirmation-request', { params: { path: { appointmentId: a.id } }, body: { kind: 'confirmation' } }))) });
                  toast.success(t('agenda.appointment.requestSent'));
                  await refresh();
                } catch (e) {
                  setError(e);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {t('agenda.appointment.request')}
            </Button>
            {a.confirmation.status !== 'confirmed' && (
              <Button size="sm" variant="ghost" loading={busy === 'confirmed'} onClick={() => void quick('confirmed', `/agenda/appointments/${a.id}/confirmation`, { status: 'confirmed', via: 'phone' }, t('agenda.outbox.confirm', { patient: a.patient.displayName }))}>
                {t('agenda.appointment.confirmedByPhone')}
              </Button>
            )}
            {a.confirmation.status !== 'declined' && (
              <Button size="sm" variant="quiet" loading={busy === 'declined'} onClick={() => void quick('declined', `/agenda/appointments/${a.id}/confirmation`, { status: 'declined', via: 'phone' }, t('agenda.outbox.decline', { patient: a.patient.displayName }))}>
                {t('agenda.appointment.declinedByPhone')}
              </Button>
            )}
          </div>
        )}
        {scheduled && a.can.confirm && <p className="small muted">{t('agenda.appointment.requestCost')}</p>}
        {a.messages.length > 0 && (
          <ul className="agenda-history">
            {a.messages.map((m) => (
              <li key={m.id}>
                {t(m.kind === 'confirmation' ? 'agenda.history.confirmation' : 'agenda.history.reminder')} · {f.dateTime(m.sentAt)}
                {m.automatic ? ` · ${t('agenda.history.automatic')}` : ''}
                {m.response ? ` · ${t(m.response === 'confirmed' ? 'agenda.confirmation.confirmed' : 'agenda.confirmation.declined')}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      {(a.can.attendance && (scheduled || a.status === 'no_show' || a.status === 'in_progress')) && (
        <section className="agenda-section" aria-labelledby="ag-attendance" id="secao-presenca">
          <h3 id="ag-attendance" className="agenda-section__title">
            <Icon icon={CheckCircle} /> {t('agenda.appointment.attendance')}
          </h3>
          {a.late && <p className="agenda-note agenda-note--warn">{t('agenda.appointment.lateInfo')}</p>}
          <div className="row agenda-actions">
            {scheduled &&
              (a.checkedInAt ? (
                <Button size="sm" variant="ghost" loading={busy === 'undo-in'} onClick={() => void quick('undo-in', `/agenda/appointments/${a.id}/check-in`, { arrived: false }, t('agenda.outbox.checkInUndo', { patient: a.patient.displayName }))}>
                  {t('agenda.appointment.undoArrival')}
                </Button>
              ) : (
                <Button size="sm" loading={busy === 'in'} onClick={() => void quick('in', `/agenda/appointments/${a.id}/check-in`, { arrived: true }, t('agenda.outbox.checkIn', { patient: a.patient.displayName }))}>
                  {t('agenda.appointment.arrived')}
                </Button>
              ))}
            {scheduled && started && !a.checkedInAt && (
              <Button size="sm" variant="danger" loading={busy === 'noshow'} leadingIcon={<Icon icon={XCircle} />} onClick={() => void quick('noshow', `/agenda/appointments/${a.id}/no-show`, {}, t('agenda.outbox.noShow', { patient: a.patient.displayName }))}>
                {t('agenda.appointment.noShow')}
              </Button>
            )}
            {a.status === 'no_show' && (
              <Button size="sm" variant="ghost" loading={busy === 'undo-ns'} onClick={() => void quick('undo-ns', `/agenda/appointments/${a.id}/no-show`, { undo: true }, t('agenda.outbox.noShowUndo', { patient: a.patient.displayName }))}>
                {t('agenda.appointment.undoNoShow')}
              </Button>
            )}
          </div>
          <p className="small muted">{t('agenda.appointment.attendanceHistory', { noShows: a.attendance.noShows, cancellations: a.attendance.cancellations, completed: a.attendance.completed })}</p>
        </section>
      )}

      {scheduled && a.can.book && <RescheduleForm scope={scope} resources={resources} a={a} onDone={(m) => overlay.closeAfterSave(m)} />}

      {a.can.book && <NotesForm a={a} onSaved={setA} />}

      {scheduled && a.can.cancel && <CancelForm scope={scope} a={a} onDone={() => overlay.closeAfterSave()} />}

      {a.status === 'cancelled' && (
        <section className="agenda-section">
          <div className="row agenda-actions">
            {a.can.cancel && (
              <Button
                size="sm"
                loading={busy === 'restore'}
                onClick={async () => {
                  setBusy('restore');
                  setError(null);
                  try {
                    await call((api) => api.POST('/agenda/appointments/{appointmentId}/restore', { params: { path: { appointmentId: a.id } }, body: { allowOutsideHours: false } }));
                    overlay.closeAfterSave();
                  } catch (e) {
                    setError(e);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {t('agenda.appointment.restore')}
              </Button>
            )}
            {scope.caps.waitlistRead && (
              <Button size="sm" variant="ghost" href={`/agenda/lista-de-espera?vaga=${a.id}`}>
                {t('agenda.appointment.fillFromWaitlist')}
              </Button>
            )}
          </div>
        </section>
      )}

      {(scope.caps.patientsRead || (can('clinical.session.read') && a.status !== 'cancelled')) && (
        <p className="small agenda-links">
          {can('clinical.session.read') && a.status !== 'cancelled' && (
            // The appointment is the treatment session: its screen (checklist, record, photos).
            <Link href={`/sessoes/${a.id}`} className="agenda-link">
              {t('sessions.open')}
            </Link>
          )}
          {scope.caps.patientsRead && (
            <Link href={`/pacientes/${a.patient.id}`} className="agenda-link">
              {t('agenda.appointment.openPatient')}
            </Link>
          )}
        </p>
      )}
      {conflictsOf(error) ? <ConflictList conflicts={conflictsOf(error)!} timeZone={scope.timeZone} /> : <ErrorText error={error instanceof ApiError && error.code === 'conflict' ? new ApiError(409, { error: { code: 'conflict', message: t('agenda.offline.changed'), details: {}, requestId: error.requestId } }) : error} />}
    </div>
  );
}

function RescheduleForm({ scope, resources, a, onDone }: { scope: AgendaScope; resources: Resources; a: AppointmentDetail; onDone: (message?: string) => void }) {
  const { t } = useApp();
  const toast = useToast();
  const mutate = useAgendaMutation();
  const f = useAgendaFormat(scope.timeZone);
  const start = local(a.startsAt, scope.timeZone);
  const [date, setDate] = useState<string>(start.date);
  const [time, setTime] = useState(start.time);
  const [duration, setDuration] = useState<number | null>(a.durationMinutes);
  const [pro, setPro] = useState(a.professional?.id ?? '');
  const [room, setRoom] = useState(a.room?.id ?? 'none');
  const [applyTo, setApplyTo] = useState<'this' | 'following' | 'all'>('this');
  const [outside, setOutside] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const conflicts = conflictsOf(error);
  const onlyHours = !!conflicts?.length && conflicts.every((c) => c.kind === 'outside_hours');
  const fields = agendaFieldErrors(error, t);
  const pros = useMemo(() => resources.professionals.filter((p) => p.active && !p.archived && (scope.caps.wide || p.userId === scope.userId)), [resources.professionals, scope.caps.wide, scope.userId]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const startsAt = toInstant(date, time, scope.timeZone).toISOString();
    try {
      const r = await mutate(
        'POST',
        `/agenda/appointments/${a.id}/reschedule`,
        {
          startsAt,
          durationMinutes: duration,
          ...(pro && pro !== a.professional?.id ? { professionalId: pro } : {}),
          ...(room !== (a.room?.id ?? 'none') ? { roomId: room === 'none' ? null : room } : {}),
          allowOutsideHours: outside,
          expectedVersion: a.version,
          applyTo,
        },
        t('agenda.outbox.reschedule', { patient: a.patient.displayName, when: f.dateTime(startsAt) }),
        `/agenda/consultas/${a.id}`,
      );
      if (r.status === 'queued') {
        toast.info(t('agenda.offline.queued'));
        onDone(t('agenda.offline.queued'));
      } else onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="agenda-section" aria-labelledby="ag-move" id="secao-remarcar">
      <h3 id="ag-move" className="agenda-section__title">
        <Icon icon={CalendarCheck} /> {t('agenda.appointment.reschedule')}
      </h3>
      <form
        className="agenda-form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('agenda.field.date')} error={fields.startsAt} required>
          <DatePicker value={date} onValueChange={(v) => v && setDate(v)} />
        </Field>
        <Field label={t('agenda.field.time')} required>
          <TextInput type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
        <Field label={t('agenda.field.duration')} error={fields.durationMinutes}>
          <NumberInput value={duration} onValueChange={setDuration} min={5} max={720} step={5} unit={t('agenda.min')} />
        </Field>
        {pros.length > 1 && (
          <Field label={t('agenda.field.professional')} error={fields.professionalId}>
            <Select value={pro} onValueChange={setPro} options={pros.map((p) => ({ value: p.userId, label: p.name }))} />
          </Field>
        )}
        <Field label={t('agenda.field.room')} error={fields.roomId}>
          <Select value={room} onValueChange={setRoom} options={[{ value: 'none', label: t('agenda.noRoom') }, ...resources.rooms.filter((r) => r.active && !r.archived).map((r) => ({ value: r.id, label: r.name }))]} />
        </Field>
        {a.series && (
          <Field label={t('agenda.series.applyTitle')}>
            <SegmentedControl
              aria-label={t('agenda.series.applyTitle')}
              value={applyTo}
              onValueChange={setApplyTo}
              options={[
                { value: 'this', label: t('agenda.series.thisShort') },
                { value: 'following', label: t('agenda.series.followingShort') },
                { value: 'all', label: t('agenda.series.allShort') },
              ]}
            />
          </Field>
        )}
        {conflicts && <ConflictList conflicts={conflicts} timeZone={scope.timeZone} />}
        {onlyHours && <Checkbox label={t('agenda.allowOutsideHours')} checked={outside} onCheckedChange={setOutside} />}
        {!conflicts && <ErrorText error={error && !Object.keys(fields).length ? error : null} />}
        <div className="row">
          <Button type="submit" loading={busy}>
            {t('agenda.appointment.saveReschedule')}
          </Button>
        </div>
      </form>
    </section>
  );
}

function NotesForm({ a, onSaved }: { a: AppointmentDetail; onSaved: (d: AppointmentDetail) => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [notes, setNotes] = useState(a.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <section className="agenda-section" aria-labelledby="ag-notes" id="secao-observacoes">
      <h3 id="ag-notes" className="agenda-section__title">
        {t('agenda.appointment.notes')}
      </h3>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            onSaved(await call((api) => api.PUT('/agenda/appointments/{appointmentId}/notes', { params: { path: { appointmentId: a.id } }, body: { notes: notes.trim() || null } })));
            toast.success(t('common.saved'));
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label={t('agenda.appointment.notes')} hideLabel hint={t('agenda.appointment.notesHint')}>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={2000} />
        </Field>
        <ErrorText error={error} />
        <div className="row">
          <Button size="sm" variant="ghost" type="submit" loading={busy} disabled={notes === (a.notes ?? '')}>
            {t('agenda.appointment.saveNotes')}
          </Button>
        </div>
      </form>
    </section>
  );
}

function CancelForm({ scope: _scope, a, onDone }: { scope: AgendaScope; a: AppointmentDetail; onDone: () => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [byPatient, setByPatient] = useState(true);
  const [applyTo, setApplyTo] = useState<'this' | 'following' | 'all'>('this');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!open) {
    return (
      <div className="row">
        <Button size="sm" variant="quiet" leadingIcon={<Icon icon={Prohibit} />} onClick={() => setOpen(true)}>
          {t('agenda.appointment.cancel')}
        </Button>
      </div>
    );
  }
  return (
    <section className="agenda-section agenda-section--danger" aria-labelledby="ag-cancel">
      <h3 id="ag-cancel" className="agenda-section__title">
        {t('agenda.appointment.cancel')}
      </h3>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await call((api) => api.POST('/agenda/appointments/{appointmentId}/cancel', { params: { path: { appointmentId: a.id } }, body: { reason: reason.trim(), byPatient, applyTo, expectedVersion: a.version } }));
            onDone();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label={t('agenda.appointment.cancelReason')} hint={t('agenda.appointment.cancelHint')} required>
          <TextInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
        <Checkbox label={t('agenda.appointment.byPatient')} checked={byPatient} onCheckedChange={setByPatient} />
        {a.series && (
          <SegmentedControl
            aria-label={t('agenda.series.applyTitle')}
            value={applyTo}
            onValueChange={setApplyTo}
            options={[
              { value: 'this', label: t('agenda.series.thisShort') },
              { value: 'following', label: t('agenda.series.followingShort') },
              { value: 'all', label: t('agenda.series.allShort') },
            ]}
          />
        )}
        <ErrorText error={error} />
        <div className="row">
          <Button variant="ghost" type="button" onClick={() => setOpen(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" type="submit" loading={busy} disabled={reason.trim().length < 3}>
            {t('agenda.appointment.confirmCancel')}
          </Button>
        </div>
      </form>
    </section>
  );
}
