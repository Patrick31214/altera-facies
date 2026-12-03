'use client';

import { Button, EmptyState, Pill, useToast, type PillTone } from '@af/ui';
import { useState } from 'react';
import { formatDate } from '@/lib/format';
import { errorText, usePatient, usePortal } from '@/lib/portal';

interface Past {
  readonly id: string;
  readonly startsAt: string;
  readonly timeZone: string;
  readonly clinicName: string;
  readonly professionalName: string | null;
  readonly procedureName: string | null;
  readonly status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | 'no_show';
}

const TONES: Record<Past['status'], PillTone> = { completed: 'ok', cancelled: 'neutral', no_show: 'warn', in_progress: 'ink', scheduled: 'line' };

/** Past appointments, newest first, loaded page by page. */
export function AppointmentHistory({ first }: { first: { items: readonly Past[]; nextCursor: string | null } }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const [items, setItems] = useState(first.items);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [busy, setBusy] = useState(false);

  const more = async () => {
    if (!cursor) return;
    setBusy(true);
    try {
      const page = await call((api) => api.GET('/portal/patients/{patientId}/appointments/history', { params: { path: { patientId: patient.patientId }, query: { cursor } } }));
      setItems((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(false);
    }
  };

  if (items.length === 0) return <EmptyState size="compact" description={t('appointments.noneBefore')} />;
  return (
    <>
      <ul className="portal-list portal-list--cards">
        {items.map((a) => (
          <li key={a.id} className="portal-row">
            <span className="portal-row__text">
              <span className="portal-row__title">{a.procedureName ?? t('shell.nav.appointments')}</span>
              <span className="portal-row__meta">{[formatDate(a.startsAt, locale, a.timeZone), a.professionalName, a.clinicName].filter(Boolean).join(' · ')}</span>
            </span>
            <Pill size="sm" tone={TONES[a.status]}>
              {t(`appointments.status.${a.status}`)}
            </Pill>
          </li>
        ))}
      </ul>
      {cursor && (
        <Button variant="quiet" fullWidth loading={busy} onClick={() => void more()}>
          {t('common.loadMore')}
        </Button>
      )}
    </>
  );
}
