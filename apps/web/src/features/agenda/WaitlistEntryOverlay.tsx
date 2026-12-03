'use client';

import { Button, Checkbox, DatePicker, Field, NumberInput, SearchField, SegmentedControl, Select, Textarea, TextInput } from '@af/ui';
import { useEffect, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteModal, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { agendaFieldErrors } from './parts';
import type { AgendaScope, PatientHit, Procedure, Resources } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: AgendaScope;
  readonly resources: Resources;
  readonly procedures: readonly Procedure[];
}

/** Adds a patient to the waitlist with preferences (procedure, professional, days, time window, dates, priority). */
export function WaitlistEntryOverlay(props: Props) {
  const { t } = useApp();
  return (
    <RouteModal mode={props.mode} parentHref="/agenda/lista-de-espera" size="lg" title={t('agenda.waitlist.add')}>
      <EntryForm {...props} />
    </RouteModal>
  );
}

function EntryForm({ scope, resources, procedures }: Props) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PatientHit[] | null>(null);
  const [procedure, setProcedure] = useState('none');
  const [pro, setPro] = useState('any');
  const [duration, setDuration] = useState<number | null>(null);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [earliest, setEarliest] = useState<string | null>(null);
  const [latest, setLatest] = useState<string | null>(null);
  const [priority, setPriority] = useState<'0' | '1' | '2'>('0');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = agendaFieldErrors(error, t);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      return;
    }
    const id = setTimeout(() => {
      void call((api) => api.GET('/patients', { params: { query: { q: term, limit: 8 } } }))
        .then((r) => setHits(r.items))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(id);
  }, [q, call]);

  return (
    <form
      className="stack stack--lg"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!patient) return;
        setBusy(true);
        setError(null);
        try {
          await call((api) =>
            api.POST('/agenda/waitlist', {
              body: {
                patientId: patient.id,
                procedureId: procedure === 'none' ? null : procedure,
                professionalId: pro === 'any' ? null : pro,
                durationMinutes: duration,
                weekdays,
                windowStart: from || null,
                windowEnd: to || null,
                earliestOn: earliest,
                latestOn: latest,
                priority: Number(priority),
                notes: notes.trim() || null,
              },
            }),
          );
          overlay.closeAfterSave();
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={t('agenda.field.patient')} required>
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
        <Field label={t('agenda.field.procedure')} optional>
          <Select value={procedure} onValueChange={setProcedure} options={[{ value: 'none', label: t('agenda.none') }, ...procedures.map((p) => ({ value: p.id, label: p.name }))]} />
        </Field>
        <Field label={t('agenda.waitlist.preferredProfessional')} optional>
          <Select value={pro} onValueChange={setPro} options={[{ value: 'any', label: t('agenda.waitlist.anyProfessional') }, ...resources.professionals.filter((p) => !p.archived).map((p) => ({ value: p.userId, label: p.name }))]} />
        </Field>
        <Field label={t('agenda.field.duration')} hint={t('agenda.waitlist.durationHint')} optional>
          <NumberInput value={duration} onValueChange={setDuration} min={5} max={720} step={5} unit={t('agenda.min')} />
        </Field>
        <Field label={t('agenda.waitlist.windowFrom')} error={fields.windowEnd} optional>
          <TextInput type="time" step={900} value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={t('agenda.waitlist.windowTo')} optional>
          <TextInput type="time" step={900} value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label={t('agenda.waitlist.earliest')} optional>
          <DatePicker value={earliest} onValueChange={setEarliest} />
        </Field>
        <Field label={t('agenda.waitlist.latest')} error={fields.latestOn} optional>
          <DatePicker value={latest} onValueChange={setLatest} min={(earliest ?? undefined)} />
        </Field>
      </div>
      <div className="agenda-weekdays" role="group" aria-label={t('agenda.book.weekdays')}>
        {[1, 2, 3, 4, 5, 6, 0].map((w) => (
          <Checkbox key={w} label={t(`agenda.weekday.${w as 0 | 1 | 2 | 3 | 4 | 5 | 6}`)} checked={weekdays.includes(w)} onCheckedChange={(c) => setWeekdays(c ? [...weekdays, w] : weekdays.filter((x) => x !== w))} />
        ))}
      </div>
      <Field label={t('agenda.waitlist.priority')}>
        <SegmentedControl
          aria-label={t('agenda.waitlist.priority')}
          value={priority}
          onValueChange={setPriority}
          options={[
            { value: '0', label: t('agenda.waitlist.normal') },
            { value: '1', label: t('agenda.waitlist.high') },
            { value: '2', label: t('agenda.waitlist.urgent') },
          ]}
        />
      </Field>
      <Field label={t('agenda.appointment.notes')} optional>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={1000} />
      </Field>
      <ErrorText error={error && !Object.keys(fields).length ? error : null} />
      <div className="row agenda-footer">
        <Button variant="ghost" type="button" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!patient}>
          {t('agenda.waitlist.addSubmit')}
        </Button>
      </div>
      <p className="small muted">{scope.clinicName}</p>
    </form>
  );
}
