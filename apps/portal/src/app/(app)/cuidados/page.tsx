import { EmptyState, Icon, Pill } from '@af/ui';
import { CaretRight, Heartbeat } from '@af/ui/icons';
import type { Metadata } from 'next';
import Link from 'next/link';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { visiblePlans } from '@/lib/care';
import { formatDate } from '@/lib/format';
import { getLocale, getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('care.title') };
}

/** The aftercare follow-ups (Care AI), the ones in progress first. */
export default async function CarePage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const [care, t, locale] = await Promise.all([load(api.GET('/portal/patients/{patientId}/care', { params: { path: { patientId: patient.patientId } } })), getT(), getLocale()]);
  const plans = visiblePlans(care?.items ?? []);

  return (
    <div className="page">
      <div>
        <h1 className="portal-title">{t('care.title')}</h1>
        <p className="muted">{t('care.subtitle')}</p>
      </div>
      {plans.length === 0 ? (
        <EmptyState icon={<Icon icon={Heartbeat} />} description={t('care.none')} />
      ) : (
        <ul className="portal-list portal-list--cards">
          {plans.map((p) => (
            <li key={p.id}>
              <Link href={`/cuidados/${p.id}`} className={p.current ? 'portal-tile portal-tile--attention' : 'portal-tile'}>
                <Icon icon={Heartbeat} size={22} />
                <span className="portal-tile__text">
                  <span className="portal-tile__title">{p.protocolName}</span>
                  <span className="portal-tile__meta">
                    {t('care.from', { professional: p.professional, clinic: p.clinic.name })} · {formatDate(p.procedureAt, locale, patient.clinic.timeZone)}
                  </span>
                </span>
                {p.current ? <span className="portal-tile__action">{t('home.careOpen')}</span> : <Pill size="sm" tone={p.status === 'completed' ? 'ok' : 'line'}>{t(`care.status.${p.status}`)}</Pill>}
                <Icon icon={CaretRight} size={16} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
