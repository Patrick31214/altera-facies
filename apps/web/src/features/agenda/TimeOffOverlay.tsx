'use client';

import { Button, DatePicker, Field, SegmentedControl, Select, TextInput, useToast } from '@af/ui';
import { useEffect, useMemo, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteModal, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { agendaFieldErrors, useAgendaFormat } from './parts';
import { addDays, today, toInstant } from './time';
import type { AgendaScope, Resources } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: AgendaScope;
  readonly resources: Resources;
  readonly date: string | null;
}

/** Block time (time off) or open extra hours for a professional; lists the ones already set. */
export function TimeOffOverlay(props: Props) {
  const { t } = useApp();
  return (
    <RouteModal mode={props.mode} parentHref={`/agenda${props.date ? `?dia=${props.date}` : ''}`} size="lg" title={t('agenda.block.title')} description={t('agenda.block.description')}>
      <TimeOffForm {...props} />
    </RouteModal>
  );
}

type Exception = { id: string; userId: string; kind: 'unavailable' | 'available'; startsAt: string; endsAt: string; reason: string | null };

function TimeOffForm({ scope, resources, date }: Props) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const f = useAgendaFormat(scope.timeZone);
  const pros = useMemo(() => resources.professionals.filter((p) => !p.archived && (scope.caps.wide || p.userId === scope.userId)), [resources.professionals, scope.caps.wide, scope.userId]);
  const day = date ?? today(scope.timeZone);
  const [profileId, setProfileId] = useState(pros.find((p) => p.userId === scope.userId)?.id ?? pros[0]?.id ?? '');
  const [kind, setKind] = useState<'unavailable' | 'available'>('unavailable');
  const [fromDate, setFromDate] = useState(day);
  const [fromTime, setFromTime] = useState('12:00');
  const [toDate, setToDate] = useState(day);
  const [toTime, setToTime] = useState('13:00');
  const [reason, setReason] = useState('');
  const [list, setList] = useState<Exception[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const fields = agendaFieldErrors(error, t);

  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  useEffect(() => {
    let live = true;
    void call((api) => api.GET('/agenda/clinics/{clinicId}/exceptions', { params: { path: { clinicId: scope.clinicId }, query: { from: day, to: addDays(day, 30) } } }))
      .then((r) => {
        if (live) setList(r.items);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [call, scope.clinicId, day, version]);

  if (pros.length === 0) return <p className="small muted">{t('agenda.block.noProfile')}</p>;
  return (
    <div className="stack stack--lg">
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy('create');
          setError(null);
          try {
            await call((api) =>
              api.POST('/agenda/professionals/{profileId}/exceptions', {
                params: { path: { profileId } },
                body: { kind, startsAt: toInstant(fromDate, fromTime, scope.timeZone).toISOString(), endsAt: toInstant(toDate, toTime, scope.timeZone).toISOString(), reason: reason.trim() || null },
              }),
            );
            overlay.closeAfterSave();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(null);
          }
        }}
      >
        <div className="agenda-form-grid">
          {pros.length > 1 && (
            <Field label={t('agenda.field.professional')}>
              <Select value={profileId} onValueChange={setProfileId} options={pros.map((p) => ({ value: p.id, label: p.name }))} />
            </Field>
          )}
          <Field label={t('agenda.block.kind')}>
            <SegmentedControl
              aria-label={t('agenda.block.kind')}
              value={kind}
              onValueChange={setKind}
              options={[
                { value: 'unavailable', label: t('agenda.block.unavailable') },
                { value: 'available', label: t('agenda.block.available') },
              ]}
            />
          </Field>
          <Field label={t('agenda.block.fromDate')} required>
            <DatePicker value={fromDate} onValueChange={(v) => v && setFromDate(v)} />
          </Field>
          <Field label={t('agenda.block.fromTime')} required>
            <TextInput type="time" step={900} value={fromTime} onChange={(e) => setFromTime(e.target.value)} />
          </Field>
          <Field label={t('agenda.block.toDate')} error={fields.endsAt} required>
            <DatePicker value={toDate} onValueChange={(v) => v && setToDate(v)} min={fromDate} />
          </Field>
          <Field label={t('agenda.block.toTime')} required>
            <TextInput type="time" step={900} value={toTime} onChange={(e) => setToTime(e.target.value)} />
          </Field>
        </div>
        <Field label={t('agenda.block.reason')} optional>
          <TextInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
        </Field>
        <ErrorText error={error && !Object.keys(fields).length ? error : null} />
        <div className="row agenda-footer">
          <Button variant="ghost" type="button" onClick={() => overlay.close()}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={busy === 'create'} disabled={!profileId}>
            {t('agenda.block.submit')}
          </Button>
        </div>
      </form>
      {list.length > 0 && (
        <section className="agenda-section" aria-labelledby="tb-list">
          <h3 id="tb-list" className="agenda-section__title">
            {t('agenda.block.upcoming')}
          </h3>
          <ul className="agenda-waitlist">
            {list.map((x) => (
              <li key={x.id}>
                <span>
                  <strong>{resources.professionals.find((p) => p.userId === x.userId)?.name ?? ''}</strong>
                  <span className="small muted">
                    {t(x.kind === 'unavailable' ? 'agenda.block.unavailable' : 'agenda.block.available')} · {f.dateTime(x.startsAt)} – {f.dateTime(x.endsAt)}
                    {x.reason ? ` · ${x.reason}` : ''}
                  </span>
                </span>
                {(scope.caps.wide || x.userId === scope.userId) && (
                  <Button
                    size="sm"
                    variant="quiet"
                    loading={busy === x.id}
                    onClick={async () => {
                      setBusy(x.id);
                      try {
                        await call((api) => api.POST('/agenda/exceptions/{exceptionId}/remove', { params: { path: { exceptionId: x.id } }, body: { reason: t('agenda.block.removedReason') } }));
                        toast.success(t('common.saved'));
                        reload();
                      } catch (err) {
                        setError(err);
                      } finally {
                        setBusy(null);
                      }
                    }}
                  >
                    {t('agenda.block.remove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
