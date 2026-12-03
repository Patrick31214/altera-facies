import { Button, Card, Logo, Wordmark } from '@af/ui';
import type { MessageKey, TFunction } from '@/i18n';
import { UUID } from './types';
import './documents.css';

/**
 * /assinatura-icp/retorno — where the API callback sends the professional back from the PSC.
 * Public on purpose: the session cookie (SameSite=Strict) does not travel on a navigation that
 * started at the PSC; the link to the document is same-site, so the session applies again there.
 * The page only shows what the API decided (the signature was already added or refused).
 */
const REASONS = new Set([
  'psc_denied',
  'psc_error',
  'psc_unreachable',
  'psc_unauthorized',
  'psc_bad_response',
  'psc_no_certificate',
  'psc_not_configured',
  'psc_signature_invalid',
  'expired',
  'certificate_not_icp_brasil',
  'certificate_not_icp_person',
  'certificate_expired',
  'certificate_cannot_sign',
  'certificate_is_ca',
  'certificate_unreadable',
  'certificate_malformed',
  'unsupported_key',
  'chain_untrusted',
  'chain_broken',
  'chain_expired',
  'record_changed',
  'signature_invalid',
  'patient_signature_pending',
  'already_signed',
  'other_professional',
  'archived',
  'not_required',
]);

export function icpReason(t: TFunction, reason: string | null): string | null {
  if (!reason) return null;
  return REASONS.has(reason)
    ? t(`documents.icpReturn.reason.${reason}` as MessageKey)
    : t('documents.icpReturn.reason.other', { code: reason.slice(0, 60) });
}

export function IcpReturnPage({
  t,
  result,
  reason,
  patientId,
  documentId,
}: {
  t: TFunction;
  result: string;
  reason: string | null;
  patientId: string | null;
  documentId: string | null;
}) {
  const signed = result === 'signed';
  const message = signed
    ? t('documents.icpReturn.signed')
    : result === 'failed'
      ? t('documents.icpReturn.failed')
      : t('documents.icpReturn.invalid');
  const detail = !signed && result === 'failed' ? icpReason(t, reason) : null;
  const target =
    patientId && UUID.test(patientId) && documentId && UUID.test(documentId)
      ? `/pacientes/${patientId}/documentos/${documentId}?aba=documentos`
      : null;
  return (
    <main className="sign-page">
      <Card variant="raised">
        <div className="sign-card">
          <span className="brand-link">
            <Logo size={24} decorative />
            <Wordmark size="sm" />
          </span>
          <h1 className="af-title sign-title">{t('documents.icpReturn.meta')}</h1>
          <p className={signed ? 'doc-ok' : 'doc-alert'} role="status">
            {message}
          </p>
          {detail && <p>{detail}</p>}
          {target ? (
            <Button href={target} variant="nacre" fullWidth>
              {t('documents.icpReturn.open')}
            </Button>
          ) : (
            <Button href="/inicio" variant="ghost" fullWidth>
              {t('documents.icpReturn.home')}
            </Button>
          )}
        </div>
      </Card>
    </main>
  );
}
