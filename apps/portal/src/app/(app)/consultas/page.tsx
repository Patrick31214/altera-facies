import { Card, EmptyState, Icon } from '@af/ui';
import { CalendarBlank } from '@af/ui/icons';
import type { Metadata } from 'next';
import { AppointmentResponse } from '@/components/appointments/AppointmentResponse';
import { AppointmentHistory } from '@/components/appointments/AppointmentHistory';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { formatTime, formatWeekdayDate } from '@/lib/format';
import { getLocale, getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('appointments.title') };
}

/** Upcoming appointments (confirm or decline) and the past ones. */
export default async function AppointmentsPage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const [upcoming, history, t, locale] = await Promise.all([
    load(api.GET('/portal/agenda/appointments', { params: { query: { patientId: patient.patientId } } })),
    load(api.GET('/portal/patients/{patientId}/appointments/history', { params: { path: { patientId: patient.patientId }, query: {} } })),
    getT(),
    getLocale(),
  ]);
  const items = upcoming?.items ?? [];

  return (
    <div className="page">
      <h1 className="portal-title">{t('appointments.title')}</h1>
      <section className="stack" aria-labelledby="upcoming">
        <h2 id="upcoming" className="portal-eyebrow">
          {t('appointments.upcoming')}
        </h2>
        {items.length === 0 ? (
          <EmptyState size="compact" icon={<Icon icon={CalendarBlank} />} description={t('appointments.none')} />
        ) : (
          items.map((a) => (
            <Card key={a.id} padding="md" as="article" className="appointment">
              <div className="appointment__date">
                <span className="appointment__day">{formatWeekdayDate(a.startsAt, locale, a.timeZone)}</span>
                <span className="appointment__time">
                  {formatTime(a.startsAt, locale, a.timeZone)}
                  {a.endsAt ? `–${formatTime(a.endsAt, locale, a.timeZone)}` : ''}
                </span>
              </div>
              <div className="appointment__body">
                <p className="appointment__title">{a.procedureName ?? t('shell.nav.appointments')}</p>
                <p className="muted small">
                  {[a.professionalName ? t('appointments.with', { name: a.professionalName }) : null, a.clinic.name, a.roomName ? t('appointments.room', { room: a.roomName }) : null].filter(Boolean).join(' · ')}
                </p>
                {a.confirmation === 'requested' && <p className="small appointment__ask">{t('appointments.requested')}</p>}
                <AppointmentResponse appointmentId={a.id} confirmation={a.confirmation} />
              </div>
            </Card>
          ))
        )}
      </section>
      <section className="stack" aria-labelledby="past">
        <h2 id="past" className="portal-eyebrow">
          {t('appointments.past')}
        </h2>
        <AppointmentHistory first={history ?? { items: [], nextCursor: null }} />
      </section>
    </div>
  );
}
