'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, DatePicker, Field, NumberInput, SearchField, SegmentedControl, Select, Textarea, TextInput, ToggleRow } from '@af/ui';
import { useEffect, useMemo, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { agendaFieldErrors, ConflictList, conflictsOf, useAgendaFormat } from './parts';
import { local, today, toInstant, weekdayOf } from './time';
import type { AgendaScope, PatientHit, Procedure, Resources } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: AgendaScope;
  readonly resources: Resources;
  readonly procedures: readonly Procedure[];
  readonly defaults: { readonly startsAt: string | null; readonly date: string | null; readonly professionalId: string | null; readonly patientId: string | null };
}

const FORM = 'agenda-book-form';

/** Book an appointment (or a recurring series): patient, professional, procedure, room and time; the server checks every conflict. */
export function BookingOverlay(props: Props) {
  const { t } = useApp();
  return (
    <RouteSheet mode={props.mode} parentHref={`/agenda${props.defaults.date ? `?dia=${props.defaults.date}` : ''}`} size="lg" title={t('agenda.book.title')} description={t('agenda.book.description')}>
      <BookingForm {...props} />
    </RouteSheet>
  );
}

function BookingForm({ scope, resources, procedures, defaults }: Props) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const f = useAgendaFormat(scope.timeZone);
  const tz = scope.timeZone;
  const pros = useMemo(() => resources.professionals.filter((p) => p.active && !p.archived && (scope.caps.wide || p.userId === scope.userId)), [resources.professionals, scope.caps.wide, scope.userId]);
  const start = defaults.startsAt ? local(defaults.startsAt, tz) : null;
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PatientHit[] | null>(null);
  const [pro, setPro] = useState(defaults.professionalId && pros.some((p) => p.userId === defaults.professionalId) ? defaults.professionalId : (pros.find((p) => p.userId === scope.userId)?.userId ?? pros[0]?.userId ?? ''));
  const [procedure, setProcedure] = useState('none');
  const [date, setDate] = useState(start?.date ?? defaults.date ?? today(tz));
  const [time, setTime] = useState(start?.time ?? '');
  const [duration, setDuration] = useState<number | null>(30);
  const [room, setRoom] = useState('default');
  const [notes, setNotes] = useState('');
  const [repeat, setRepeat] = useState(false);
  const [frequency, setFrequency] = useState<'weekly' | 'daily' | 'monthly'>('weekly');
  const [interval, setInterval] = useState<number | null>(1);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [endBy, setEndBy] = useState<'count' | 'until'>('count');
  const [count, setCount] = useState<number | null>(4);
  const [until, setUntil] = useState<string | null>(null);
  const [outside, setOutside] = useState(false);
  const [slots, setSlots] = useState<{ startsAt: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = agendaFieldErrors(error, t);
  const conflicts = conflictsOf(error);
  const onlyHours = !!conflicts?.length && conflicts.every((c) => c.kind === 'outside_hours');

  useEffect(() => {
    if (!defaults.patientId) return;
    void call((api) => api.GET('/patients/{patientId}', { params: { path: { patientId: defaults.patientId! } } }))
      .then((p) => setPatient({ id: p.id, name: p.displayName }))
      .catch(() => undefined);
  }, [call, defaults.patientId]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2 || !scope.caps.patientsRead) {
      return;
    }
    const id = setTimeout(() => {
      void call((api) => api.GET('/patients', { params: { query: { q: term, limit: 8 } } }))
        .then((r) => setHits(r.items))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(id);
  }, [q, call, scope.caps.patientsRead]);

  useEffect(() => {
    if (!pro || !date) return;
    let live = true;
    void call((api) =>
      api.GET('/agenda/clinics/{clinicId}/slots', { params: { path: { clinicId: scope.clinicId }, query: { professionalId: pro, from: date, days: 1, durationMinutes: duration ?? 30, limit: 24, ...(procedure !== 'none' ? { procedureId: procedure } : {}) } } }),
    )
      .then((r) => live && setSlots(r.items))
      .catch(() => live && setSlots(null));
    return () => {
      live = false;
    };
  }, [call, scope.clinicId, pro, date, duration, procedure]);

  const valid = !!patient && !!pro && !!date && /^\d{2}:\d{2}$/.test(time) && (!repeat || (endBy === 'count' ? !!count : !!until));

  const submit = async () => {
    if (!patient) return;
    setBusy(true);
    setError(null);
    const common = {
      patientId: patient.id,
      professionalId: pro,
      procedureId: procedure === 'none' ? null : procedure,
      roomId: room === 'default' ? null : room === 'none' ? null : room,
      durationMinutes: duration,
      notes: notes.trim() || null,
      allowOutsideHours: outside,
    };
    try {
      if (repeat) {
        await call((api) =>
          api.POST('/agenda/series', {
            body: {
              ...common,
              startsOn: date,
              localTime: time,
              frequency,
              interval: interval ?? 1,
              weekdays: frequency === 'weekly' ? (weekdays.length ? weekdays : [weekdayOf(date)]) : [],
              ...(endBy === 'count' ? { count: count ?? 1 } : { until: until! }),
            },
          }),
        );
      } else {
        await call((api) => api.POST('/agenda/appointments', { body: { ...common, startsAt: toInstant(date, time, tz).toISOString() } }));
      }
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      id={FORM}
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void submit();
      }}
    >
      <Field label={t('agenda.field.patient')} error={fields.patientId} required>
        {patient ? (
          <div className="row agenda-chosen">
            <strong>{patient.name}</strong>
            <Button size="sm" variant="quiet" type="button" onClick={() => setPatient(null)}>
              {t('agenda.book.changePatient')}
            </Button>
          </div>
        ) : (
          <SearchField value={q} onValueChange={setQ} placeholder={t('agenda.book.searchPatient')} aria-label={t('agenda.book.searchPatient')} />
        )}
      </Field>
      {!patient && !scope.caps.patientsRead && <p className="small muted">{t('agenda.book.noPatientSearch')}</p>}
      {!patient && hits && q.trim().length >= 2 && (
        <ul className="agenda-hits" aria-label={t('agenda.book.results')}>
          {hits.length === 0 && <li className="small muted">{t('agenda.book.noResults')}</li>}
          {hits.map((h) => (
            <li key={h.id}>
              <button type="button" className="agenda-hit" onClick={() => setPatient({ id: h.id, name: h.displayName })}>
                {h.displayName}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="agenda-form-grid">
        <Field label={t('agenda.field.professional')} error={fields.professionalId} required>
          <Select value={pro} onValueChange={setPro} options={pros.map((p) => ({ value: p.userId, label: p.name }))} disabled={pros.length <= 1} />
        </Field>
        <Field label={t('agenda.field.procedure')} error={fields.procedureId} optional>
          <Select
            value={procedure}
            onValueChange={(v) => {
              setProcedure(v);
              const p = procedures.find((x) => x.id === v);
              if (p) setDuration(p.durationMinutes);
            }}
            options={[{ value: 'none', label: t('agenda.none') }, ...procedures.map((p) => ({ value: p.id, label: p.name, description: t('agenda.minutes', { count: p.durationMinutes }) }))]} />
        </Field>
        <Field label={t('agenda.field.date')} error={fields.startsAt ?? fields.startsOn} required>
          <DatePicker value={date} onValueChange={(v) => v && setDate(v)} />
        </Field>
        <Field label={t('agenda.field.time')} required>
          <TextInput type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
        <Field label={t('agenda.field.duration')} error={fields.durationMinutes}>
          <NumberInput value={duration} onValueChange={setDuration} min={5} max={720} step={5} unit={t('agenda.min')} />
        </Field>
        <Field label={t('agenda.field.room')} error={fields.roomId}>
          <Select
            value={room}
            onValueChange={setRoom}
            options={[{ value: 'default', label: t('agenda.book.defaultRoom') }, ...resources.rooms.filter((r) => r.active && !r.archived).map((r) => ({ value: r.id, label: r.name }))]}
          />
        </Field>
      </div>

      {slots && (
        <div className="stack">
          <p className="small muted">{slots.length ? t('agenda.book.freeSlots', { date: f.day(date) }) : t('agenda.book.noFreeSlots')}</p>
          {slots.length > 0 && (
            <div className="agenda-slots" role="group" aria-label={t('agenda.book.freeSlots', { date: f.day(date) })}>
              {slots.map((s) => {
                const l = local(s.startsAt, tz).time;
                return (
                  <button key={s.startsAt} type="button" className="agenda-slot" aria-pressed={l === time} onClick={() => setTime(l)}>
                    {l}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ToggleRow checked={repeat} onCheckedChange={setRepeat} label={t('agenda.book.repeat')} />
      {repeat && (
        <fieldset className="agenda-fieldset">
          <legend>{t('agenda.book.repeat')}</legend>
          <div className="agenda-form-grid">
            <Field label={t('agenda.book.frequency')}>
              <Select
                value={frequency}
                onValueChange={(v) => setFrequency(v)}
                options={[
                  { value: 'weekly', label: t('agenda.freq.weekly') },
                  { value: 'daily', label: t('agenda.freq.daily') },
                  { value: 'monthly', label: t('agenda.freq.monthly') },
                ]}
              />
            </Field>
            <Field label={t('agenda.book.interval')}>
              <NumberInput value={interval} onValueChange={setInterval} min={1} max={52} />
            </Field>
          </div>
          {frequency === 'weekly' && (
            <div className="agenda-weekdays" role="group" aria-label={t('agenda.book.weekdays')}>
              {[1, 2, 3, 4, 5, 6, 0].map((w) => (
                <Checkbox key={w} label={t(`agenda.weekday.${w as 0 | 1 | 2 | 3 | 4 | 5 | 6}`)} checked={weekdays.includes(w)} onCheckedChange={(c) => setWeekdays(c ? [...weekdays, w] : weekdays.filter((x) => x !== w))} />
              ))}
            </div>
          )}
          <SegmentedControl
            aria-label={t('agenda.book.endBy')}
            value={endBy}
            onValueChange={setEndBy}
            options={[
              { value: 'count', label: t('agenda.book.endCount') },
              { value: 'until', label: t('agenda.book.endUntil') },
            ]}
          />
          {endBy === 'count' ? (
            <Field label={t('agenda.book.count')} error={fields.count}>
              <NumberInput value={count} onValueChange={setCount} min={1} max={200} />
            </Field>
          ) : (
            <Field label={t('agenda.book.until')} error={fields.until}>
              <DatePicker value={until} onValueChange={setUntil} min={date} />
            </Field>
          )}
          <p className="small muted">{t('agenda.book.repeatHint')}</p>
        </fieldset>
      )}

      <Field label={t('agenda.appointment.notes')} optional>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} />
      </Field>

      {conflicts && <ConflictList conflicts={conflicts} timeZone={tz} />}
      {onlyHours && <Checkbox label={t('agenda.allowOutsideHours')} checked={outside} onCheckedChange={setOutside} />}
      {!conflicts && <ErrorText error={error && !(error instanceof ApiError && error.code === 'validation_failed' && Object.keys(fields).length) ? error : null} />}

      <div className="row agenda-footer">
        <Button variant="ghost" type="button" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          {repeat ? t('agenda.book.submitSeries') : t('agenda.book.submit')}
        </Button>
      </div>
    </form>
  );
}
