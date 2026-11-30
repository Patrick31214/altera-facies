'use client';

import { CalendarPlus, Sparkle } from '@phosphor-icons/react';
import { Button, EmptyState, Field, Icon, Pill, TextInput, useToast } from '@af/ui';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ConflictList, conflictsOf, useAgendaFormat } from './parts';
import type { AgendaScope, Resources, WaitlistEntry, WaitlistMatches, WaitlistPage } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: AgendaScope;
  readonly resources: Resources;
  readonly initial: WaitlistPage;
  /** When opened for a freed slot (`?vaga=`): who fits it. */
  readonly matches: WaitlistMatches | null;
}

/** The waitlist; for a freed slot, the patients who fit it — a person chooses whom to book. */
export function WaitlistOverlay(props: Props) {
  const { t } = useApp();
  return (
    <RouteSheet mode={props.mode} parentHref="/agenda" size="lg" title={t('agenda.waitlist')} description={t('agenda.waitlist.description')}>
      <WaitlistBody {...props} />
    </RouteSheet>
  );
}

function prefs(e: WaitlistEntry, t: ReturnType<typeof useApp>['t']) {
  const days = e.weekdays.length ? e.weekdays.map((w) => t(`agenda.weekdayShort.${w as 0 | 1 | 2 | 3 | 4 | 5 | 6}`)).join(', ') : t('agenda.waitlist.anyDay');
  const window = e.windowStart && e.windowEnd ? `${e.windowStart}–${e.windowEnd}` : t('agenda.waitlist.anyTime');
  return [e.procedure?.name, e.professional?.name ?? t('agenda.waitlist.anyProfessional'), days, window, t('agenda.minutes', { count: e.durationMinutes })].filter(Boolean).join(' · ');
}

function WaitlistBody({ scope, resources, initial, matches }: Props) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const f = useAgendaFormat(scope.timeZone);
  const [items, setItems] = useState(initial.items);
  const [cursor, setCursor] = useState(initial.nextCursor);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const slotPro = matches?.slot.professionalId ? resources.professionals.find((p) => p.userId === matches.slot.professionalId)?.name : null;

  const book = async (e: WaitlistEntry) => {
    if (!matches?.slot.professionalId) return;
    setBusy(e.id);
    setError(null);
    try {
      await call((api) => api.POST('/agenda/waitlist/{entryId}/book', { params: { path: { entryId: e.id } }, body: { professionalId: matches.slot.professionalId!, startsAt: matches.slot.startsAt, durationMinutes: e.durationMinutes, allowOutsideHours: false } }));
      overlay.closeAfterSave();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack stack--lg">
      {matches && (
        <section className="agenda-section agenda-section--accent" aria-labelledby="wl-slot">
          <h3 id="wl-slot" className="agenda-section__title">
            <Icon icon={Sparkle} /> {t('agenda.waitlist.freedSlot', { when: f.dateTime(matches.slot.startsAt), professional: slotPro ?? '' })}
          </h3>
          {matches.items.length === 0 ? (
            <p className="small muted">{t('agenda.waitlist.noMatches')}</p>
          ) : (
            <ul className="agenda-waitlist">
              {matches.items.map((e) => (
                <li key={e.id}>
                  <span>
                    <strong>{e.patient.displayName}</strong>
                    {e.priority > 0 && (
                      <Pill size="sm" tone={e.priority === 2 ? 'err' : 'warn'}>
                        {t(e.priority === 2 ? 'agenda.waitlist.urgent' : 'agenda.waitlist.high')}
                      </Pill>
                    )}
                    <span className="small muted">{prefs(e, t)}</span>
                    {e.notes && <span className="small">{e.notes}</span>}
                  </span>
                  {scope.caps.waitlistManage && scope.caps.book && (
                    <Button size="sm" loading={busy === e.id} onClick={() => void book(e)} disabled={!matches.slot.professionalId}>
                      {t('agenda.waitlist.book')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="small muted">{t('agenda.waitlist.humanDecides')}</p>
        </section>
      )}

      <div className="row agenda-section__head">
        <h3 className="agenda-section__title">{t('agenda.waitlist.waiting', { count: items.length })}</h3>
        {scope.caps.waitlistManage && (
          <Button size="sm" href="/agenda/lista-de-espera/nova" leadingIcon={<Icon icon={CalendarPlus} />}>
            {t('agenda.waitlist.add')}
          </Button>
        )}
      </div>
      {items.length === 0 ? (
        <EmptyState title={t('agenda.waitlist.empty')} description={t('agenda.waitlist.emptyBody')} />
      ) : (
        <ul className="agenda-waitlist">
          {items.map((e) => (
            <li key={e.id}>
              <span>
                <strong>{e.patient.displayName}</strong>
                <span className="small muted">{prefs(e, t)}</span>
                {e.notes && <span className="small">{e.notes}</span>}
              </span>
              {scope.caps.waitlistManage &&
                (removing === e.id ? (
                  <form
                    className="row"
                    onSubmit={async (ev) => {
                      ev.preventDefault();
                      setBusy(e.id);
                      setError(null);
                      try {
                        await call((api) => api.POST('/agenda/waitlist/{entryId}/remove', { params: { path: { entryId: e.id } }, body: { reason: reason.trim() } }));
                        setItems(items.filter((x) => x.id !== e.id));
                        setRemoving(null);
                        setReason('');
                        toast.success(t('common.saved'));
                      } catch (err) {
                        setError(err);
                      } finally {
                        setBusy(null);
                      }
                    }}
                  >
                    <Field label={t('agenda.waitlist.removeReason')} hideLabel>
                      <TextInput size="sm" value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder={t('agenda.waitlist.removeReason')} maxLength={300} />
                    </Field>
                    <Button size="sm" variant="danger" type="submit" loading={busy === e.id} disabled={reason.trim().length < 3}>
                      {t('agenda.waitlist.remove')}
                    </Button>
                  </form>
                ) : (
                  <Button size="sm" variant="quiet" onClick={() => setRemoving(e.id)}>
                    {t('agenda.waitlist.remove')}
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            const next = await call((api) => api.GET('/agenda/clinics/{clinicId}/waitlist', { params: { path: { clinicId: scope.clinicId }, query: { status: 'waiting', cursor } } }));
            setItems([...items, ...next.items]);
            setCursor(next.nextCursor);
          }}
        >
          {t('agenda.loadMore')}
        </Button>
      )}
      {conflictsOf(error) ? <ConflictList conflicts={conflictsOf(error)!} timeZone={scope.timeZone} /> : <ErrorText error={error} />}
    </div>
  );
}
