'use client';

import { Button, Card, EmptyState, Pill, useToast } from '@af/ui';
import Link from 'next/link';
import { useState } from 'react';
import { lazyView } from '@/lib/lazy';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey } from '@/i18n';
import { ReasonModal } from '../../founder/ReasonModal';
import { useFmt } from '../../founder/shared';
import type { PanelProps } from '../PatientRecord';

// Documents and e-signature (its own module and chunk).
const PatientDocuments = lazyView(() =>
  import('../../documents/PatientDocuments').then((m) => m.PatientDocuments),
);

/**
 * Documents tab: the documents issued for the patient (consent terms and others, with their
 * signatures), then the consents on record (purpose, text version, how it was given, the signed
 * document behind it) and their revocation. Revoking a consent keeps the signed document.
 */
export function DocumentsPanel({ patient, reload }: PanelProps) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const toast = useToast();
  const [revoking, setRevoking] = useState<string | null>(null);
  if (!can('patients.consent.read') && !can('documents.document.read'))
    return <EmptyState size="compact" title={t('patients.consents.noAccess')} />;
  return (
    <div className="patient-stack">
      <PatientDocuments patientId={patient.id} archivedPatient={patient.archived} />
      {can('patients.consent.read') && (
        <Card eyebrow={t('patients.consents.title')} count={patient.consents.length || undefined}>
          {patient.consents.length === 0 ? (
            <p className="muted small">{t('patients.consents.empty')}</p>
          ) : (
            <ul className="patient-list">
              {patient.consents.map((c) => (
                <li key={c.id} className="patient-list__row">
                  <span>{t(`patients.consent.purpose.${c.purpose}` as MessageKey)}</span>
                  <Pill size="sm" tone={c.revokedAt ? 'line' : 'ok'}>
                    {c.revokedAt
                      ? t('patients.consents.revokedOn', { date: fmt.date(c.revokedAt) })
                      : t('patients.consents.grantedOn', { date: fmt.date(c.grantedAt) })}
                  </Pill>
                  <span className="muted small">
                    {t(`patients.consents.method.${c.method}`)} ·{' '}
                    {t('patients.consents.version', { v: c.textVersion })}
                  </span>
                  {c.documentId && can('documents.document.read') && (
                    <Link
                      className="small"
                      href={`/pacientes/${patient.id}/documentos/${c.documentId}?aba=documentos`}
                      scroll={false}
                    >
                      {t('documents.consent.openDocument')}
                    </Link>
                  )}
                  {!c.revokedAt && can('patients.consent.revoke') && (
                    <Button size="sm" variant="ghost" onClick={() => setRevoking(c.id)}>
                      {t('patients.consents.revoke')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <ReasonModal
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('patients.consents.revokeTitle')}
        description={t('patients.consents.revokeBody')}
        confirmLabel={t('patients.consents.revoke')}
        danger
        onConfirm={async (reason) => {
          const consentId = revoking!;
          await call((api) =>
            api.POST('/patients/{patientId}/consents/{consentId}/revoke', {
              params: { path: { patientId: patient.id, consentId } },
              body: { reason },
            }),
          );
          toast.success(t('patients.consents.revoked'));
          setRevoking(null);
          await reload();
        }}
      />
    </div>
  );
}
