'use client';

import { Button, Card, EmptyState, Pill, Timeline } from '@af/ui';
import { useApp } from '@/lib/app-context';
import { lazyView } from '@/lib/lazy';
import { useFmt } from '../../founder/shared';
// Build 2: the patient portal (invite, revoke)
import { PortalAccessCard } from '../../portal/PortalAccessCard';
// Build 2: the patient's Beauty Plans
import { BeautyPlansCard } from '../../beautyplan/BeautyPlansCard';
import type { PanelProps } from '../PatientRecord';
import { patientHref } from '../types';
import { sessionItems } from './sessionItems';

// Build 2: privacy requests (LGPD) on the record, in the LGPD module's own chunk.
const PatientPrivacyCard = lazyView(() => import('../../lgpd/PatientPrivacyCard').then((m) => m.PatientPrivacyCard));

const SEVERITY_TONE = { low: 'line', moderate: 'warn', high: 'err', critical: 'err' } as const;

/** Summary tab: alerts first, the anamnesis state, the latest sessions and the contacts. */
export function SummaryPanel({ patient, anamnesis, sessions }: PanelProps) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const alerts = patient.alerts.filter((a) => a.active);
  const recent = (sessions ?? []).slice(0, 5);
  const current = anamnesis?.current ?? null;
  return (
    <div className="patient-grid">
      {can('patients.alert.read') && (
        <Card eyebrow={t('patients.summary.alerts')} count={alerts.length || undefined}>
          {alerts.length === 0 ? (
            <p className="muted small">{t('patients.summary.noAlerts')}</p>
          ) : (
            <ul className="patient-list">
              {alerts.map((a) => (
                <li key={a.id} className="patient-list__row">
                  <Pill size="sm" tone={SEVERITY_TONE[a.severity]} dot>
                    {t(`patients.alert.kind.${a.kind}`)}
                  </Pill>
                  <span>{a.description}</span>
                  {a.blocks.length > 0 && <span className="muted small">{t('patients.alert.blocks', { list: a.blocks.join(', ') })}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {anamnesis && (
        <Card
          eyebrow={t('patients.tab.anamnese')}
          actions={
            <Button size="sm" variant="ghost" href={patientHref(patient.id, 'anamnese')}>
              {t('patients.summary.open')}
            </Button>
          }
        >
          {current ? (
            <p className="small">
              {t('patients.anamnesis.completedOn', { date: fmt.date(current.completedAt ?? current.updatedAt), version: current.versionNumber })}
            </p>
          ) : (
            <p className="small">{anamnesis.draft ? t('patients.anamnesis.draftOpen') : t('patients.anamnesis.none')}</p>
          )}
        </Card>
      )}
      {sessions && (
        <Card
          eyebrow={t('patients.summary.sessions')}
          actions={
            sessions.length > 5 ? (
              <Button size="sm" variant="ghost" href={patientHref(patient.id, 'sessoes')}>
                {t('patients.summary.all')}
              </Button>
            ) : undefined
          }
        >
          {recent.length === 0 ? (
            <EmptyState size="compact" title={t('patients.sessions.empty')} />
          ) : (
            <Timeline density="compact" aria-label={t('patients.summary.sessions')} items={sessionItems(t, fmt, recent)} />
          )}
        </Card>
      )}
      <Card
        eyebrow={t('patients.summary.contacts')}
        actions={
          can('marketing.preference.read') ? (
            <Button size="sm" variant="ghost" href={`/marketing/preferencias/${patient.id}`}>
              {t('patients.summary.marketingPrefs')}
            </Button>
          ) : undefined
        }
      >
        {patient.contacts.length === 0 ? (
          <p className="muted small">{t('patients.summary.noContacts')}</p>
        ) : (
          <ul className="patient-list">
            {patient.contacts.map((c) => (
              <li key={c.id} className="patient-list__row">
                <span>{c.display ?? c.hint ?? '—'}</span>
                <span className="muted small">
                  {[t(`patients.contact.${c.kind}`), c.whatsapp ? 'WhatsApp' : null, c.isPrimary ? t('patients.contact.primary') : null].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        )}
        {patient.documents.length > 0 && (
          <ul className="patient-list">
            {patient.documents.map((d) => (
              <li key={d.id} className="patient-list__row">
                <span>{d.value ?? d.hint ?? '—'}</span>
                <span className="muted small">{d.type.includes('.') ? d.type.split('.')[1]!.toUpperCase() : d.type}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {can('plans.plan.read') && <BeautyPlansCard patientId={patient.id} archivedPatient={patient.archived} />}
      <PortalAccessCard patientId={patient.id} archived={patient.archived} />
      {can('lgpd.request.read') && <PatientPrivacyCard patientId={patient.id} archived={patient.archived} />}
    </div>
  );
}
