import { EmptyState } from '@af/ui';
import type { Metadata } from 'next';
import { PassportHistory } from '@/components/passport/PassportHistory';
import { PassportScreen } from '@/components/passport/PassportScreen';
import '@/components/passport/passport.css';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { formatDate, formatDayTime } from '@/lib/format';
import { getLocale, getT } from '@/lib/locale';
import { formatCalendarDate } from '@/lib/passport';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('passport.title') };
}

/**
 * Beauty Passport (screen 11, tab "Passaporte"): the card with the patient's ID, the history with
 * products and lots (hyaluronidase included), alerts and the photos already shared in the portal,
 * and the links the patient (or the clinic, with consent) shared, with every opening.
 */
export default async function PassportPage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const path = { patientId: patient.patientId };
  const [data, links, t, locale] = await Promise.all([
    load(api.GET('/portal/patients/{patientId}/passport', { params: { path } })),
    load(api.GET('/portal/patients/{patientId}/passport/links', { params: { path, query: { status: 'all' } } })),
    getT(),
    getLocale(),
  ]);
  const tz = patient.clinic.timeZone;
  if (!data) {
    return (
      <div className="page">
        <h1 className="portal-title">{t('passport.title')}</h1>
        <EmptyState description={t('errors.notFound')} />
      </div>
    );
  }
  const { passport, settings } = data;
  const s = passport.summary;

  const card = (
    <section className="passport-card" aria-label={t('passport.title')}>
      <p className="portal-eyebrow">{passport.organization.name}</p>
      <h2 className="passport-card__name">{passport.patient.displayName}</h2>
      <span className="passport-card__id">{t('passport.id', { code: passport.patient.passportCode })}</span>
      <ul className="passport-card__facts">
        <li>{t('passport.sessions', { n: s.sessions })}</li>
        <li>{t('passport.lots', { n: s.lots })}</li>
        {s.lastSessionAt && <li>{t('passport.lastSession', { date: formatDate(s.lastSessionAt, locale, tz) })}</li>}
        {s.nextReturnOn && <li>{t('passport.nextReturn', { date: formatCalendarDate(s.nextReturnOn, locale) })}</li>}
      </ul>
    </section>
  );

  return (
    <div className="page">
      <div>
        <h1 className="portal-title">{t('passport.title')}</h1>
        <p className="muted">{t('passport.subtitle')}</p>
      </div>
      <PassportScreen card={card} links={links ?? { items: [], nextCursor: null }} settings={settings}>
        <PassportHistory passport={passport} t={t} locale={locale} timeZone={tz} />
        <p className="muted small">{t('passport.generatedAt', { date: formatDayTime(passport.generatedAt, locale, tz) })}</p>
      </PassportScreen>
    </div>
  );
}
