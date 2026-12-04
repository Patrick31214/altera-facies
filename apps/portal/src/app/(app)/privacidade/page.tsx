import { Card, EmptyState, Icon } from '@af/ui';
import { ArrowSquareOut, EnvelopeSimple, Phone, UserCircle } from '@af/ui/icons';
import type { Metadata } from 'next';
import { PrivacyScreen } from '@/components/privacy/PrivacyScreen';
import '@/components/privacy/privacy.css';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('privacy.title') };
}

/**
 * "Privacidade e seus dados" (reached from the profile): who is responsible for the patient's
 * data and the data protection officer, the consents with withdrawal, and the LGPD rights (a copy
 * of the data, corrections, deletion) with the clinic's answers.
 */
export default async function PrivacyPage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const [data, t] = await Promise.all([load(api.GET('/portal/patients/{patientId}/privacy', { params: { path: { patientId: patient.patientId } } })), getT()]);
  if (!data) {
    return (
      <div className="page">
        <h1 className="portal-title">{t('privacy.title')}</h1>
        <EmptyState description={t('errors.notFound')} />
      </div>
    );
  }
  const { dpo } = data;
  const hasDpo = !!(dpo.name || dpo.email || dpo.phone);

  return (
    <div className="page">
      <div>
        <h1 className="portal-title">{t('privacy.title')}</h1>
        <p className="muted">{t('privacy.subtitle')}</p>
      </div>

      <Card padding="md" title={t('privacy.dpo')} icon={<Icon icon={UserCircle} />}>
        {data.controller && <p className="small">{t('privacy.controller', { name: data.controller })}</p>}
        {hasDpo ? (
          <ul className="portal-list">
            {dpo.name && (
              <li className="portal-row">
                <Icon icon={UserCircle} size={20} />
                <span className="portal-row__title">{dpo.name}</span>
              </li>
            )}
            {dpo.email && (
              <li>
                <a className="portal-row" href={`mailto:${dpo.email}`}>
                  <Icon icon={EnvelopeSimple} size={20} />
                  <span className="portal-row__title">{dpo.email}</span>
                </a>
              </li>
            )}
            {dpo.phone && (
              <li>
                <a className="portal-row" href={`tel:${dpo.phone.replace(/[^\d+]/g, '')}`}>
                  <Icon icon={Phone} size={20} />
                  <span className="portal-row__title">{dpo.phone}</span>
                </a>
              </li>
            )}
          </ul>
        ) : (
          <p className="muted small">{t('privacy.dpoMissing')}</p>
        )}
        {dpo.notes && <p className="muted small privacy-text">{dpo.notes}</p>}
        <p className="muted small">{t('privacy.responseDays', { n: data.responseDays })}</p>
        {data.privacyPolicyUrl && (
          <a className="portal-link" href={data.privacyPolicyUrl} target="_blank" rel="noopener noreferrer">
            {t('privacy.policy')} <Icon icon={ArrowSquareOut} size={14} />
          </a>
        )}
      </Card>

      <PrivacyScreen consents={data.consents} requests={data.requests} exportTtlDays={data.exportTtlDays} />
    </div>
  );
}
