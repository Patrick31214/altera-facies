import { Card, EmptyState, Icon } from '@af/ui';
import { CalendarBlank, CaretRight, ChatCircleText, Heartbeat, Sparkle } from '@af/ui/icons';
import Link from 'next/link';
import { AppointmentResponse } from '@/components/appointments/AppointmentResponse';
import { SECTION_ICONS } from '@/components/shell/icons';
import type { MessageKey } from '@/i18n';
import { activePatient, getHome, load, serverApi } from '@/lib/api/server';
import { formatDayTime } from '@/lib/format';
import { getLocale, getT } from '@/lib/locale';
import { SECTIONS, homeTilesOf } from '@/lib/sections';

/** What each home tile counts (sections added later bring their own count or none). */
interface TileData {
  readonly sharedPhotos: number;
  readonly documentsAwaiting: number;
  readonly paymentsOpen: number;
}
const TILE_COUNTS: Record<string, { count: (h: TileData) => number; some: MessageKey; none: MessageKey }> = {
  photos: { count: (h) => h.sharedPhotos, some: 'home.photosCount', none: 'home.photosNone' },
  documents: { count: (h) => h.documentsAwaiting, some: 'home.documentsAwaiting', none: 'home.documentsNone' },
  payments: { count: (h) => h.paymentsOpen, some: 'home.paymentsOpen', none: 'home.paymentsNone' },
};

/** The portal's home (screen 11): the clinic, the next appointment, aftercare, messages, tiles. */
export default async function HomePage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  // Documents, payments and plans span every clinic the patient is linked to (counts only; each is optional).
  const [home, t, locale, docs, payments, plans] = await Promise.all([
    getHome(patient.patientId),
    getT(),
    getLocale(),
    load(api.GET('/portal/documents', { params: { query: { awaiting: 'true', limit: 1 } } })).catch(() => null),
    load(api.GET('/portal/payments', { params: { query: { limit: 1 } } })).catch(() => null),
    load(api.GET('/portal/beauty-plans', { params: { query: {} } })).catch(() => null),
  ]);
  if (!home) return <EmptyState title={t('errors.notFound')} />;
  const tiles: TileData = { sharedPhotos: home.sharedPhotos, documentsAwaiting: docs?.awaitingCount ?? 0, paymentsOpen: payments?.openCount ?? 0 };
  const awaitingPlan = plans?.items.find((p) => p.awaitingAcceptance) ?? null;
  const [next, ...more] = home.nextAppointments;
  const tz = home.clinic.timeZone;

  return (
    <div className="page">
      <h1 className="portal-hello">{t('home.hello', { name: patient.firstName })}</h1>

      <Card padding="md" className="home-appointment" aria-labelledby="home-next">
        <div className="home-appointment__head">
          <Icon icon={CalendarBlank} size={20} />
          <h2 id="home-next" className="portal-eyebrow">
            {t('home.nextAppointment')}
          </h2>
        </div>
        {next ? (
          <div className="home-appointment__body">
            <div>
              <p className="home-appointment__when">
                {next.procedureName ?? t('shell.nav.appointments')} · {formatDayTime(next.startsAt, locale, tz)}
              </p>
              {next.professionalName && <p className="muted small">{t('appointments.with', { name: next.professionalName })}</p>}
            </div>
            <AppointmentResponse appointmentId={next.id} confirmation={next.confirmation} compact />
          </div>
        ) : (
          <p className="muted">{t('home.noAppointments')}</p>
        )}
        {more.length > 0 && (
          <Link className="portal-link" href="/consultas">
            {t('home.moreAppointments', { count: more.length })}
            <Icon icon={CaretRight} size={14} />
          </Link>
        )}
      </Card>

      {home.care.length > 0 && (
        <section className="stack" aria-labelledby="home-care">
          <h2 id="home-care" className="portal-eyebrow">
            {t('home.care')}
          </h2>
          {home.care.map((c) => (
            <Link key={c.planId} href={`/cuidados/${c.planId}`} className={c.awaitingAnswer ? 'portal-tile portal-tile--attention' : 'portal-tile'}>
              <Icon icon={Heartbeat} size={22} />
              <span className="portal-tile__text">
                <span className="portal-tile__title">{c.protocolName}</span>
                <span className="portal-tile__meta">{c.awaitingAnswer ? t('home.careWaiting') : t('home.careDay', { day: c.day })}</span>
              </span>
              {c.awaitingAnswer && <span className="portal-tile__action">{t('home.careOpen')}</span>}
              <Icon icon={CaretRight} size={16} />
            </Link>
          ))}
        </section>
      )}

      {awaitingPlan && (
        <Link href={`/plano?plano=${awaitingPlan.planId}`} className="portal-tile portal-tile--attention">
          <Icon icon={Sparkle} size={22} />
          <span className="portal-tile__text">
            <span className="portal-tile__title">{t('home.planReady')}</span>
            <span className="portal-tile__meta">{awaitingPlan.title}</span>
          </span>
          <span className="portal-tile__action">{t('plan.review')}</span>
          <Icon icon={CaretRight} size={16} />
        </Link>
      )}

      <Link href="/mensagens" className={home.messages.unread > 0 ? 'portal-tile portal-tile--attention' : 'portal-tile'}>
        <Icon icon={ChatCircleText} size={22} />
        <span className="portal-tile__text">
          <span className="portal-tile__title">{t('home.messages')}</span>
          <span className="portal-tile__meta">{home.messages.unread > 0 ? t('home.messagesUnread', { count: home.messages.unread }) : t('home.messagesNone')}</span>
        </span>
        <Icon icon={CaretRight} size={16} />
      </Link>

      <div className="home-tiles">
        {homeTilesOf(SECTIONS).map((s) => {
          const c = TILE_COUNTS[s.id];
          const n = c ? c.count(tiles) : 0;
          return (
            <Link key={s.id} href={s.href} className="home-tile">
              <Icon icon={SECTION_ICONS[s.icon]} size={22} />
              <span className="home-tile__title">{t(s.label)}</span>
              {c && <span className="home-tile__meta">{n > 0 ? t(c.some, { count: n }) : t(c.none)}</span>}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
