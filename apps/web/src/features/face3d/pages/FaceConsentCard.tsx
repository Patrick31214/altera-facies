'use client';

import { Button, Card, Icon } from '@af/ui';
import { ShieldCheck } from '@af/ui/icons';
import { useId, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from './ActionError';
import { FACE_ANALYSIS_TEXT_VERSION, recordConsents } from './consents';

export interface FaceConsentCardProps {
  readonly patientId: string;
  readonly sessionId: string | null;
  /** The person may record consents (`patients.consent.record`); otherwise the card says who can. */
  readonly canRecord: boolean;
  /** Called once the consent is recorded (the paid action can then run). */
  readonly onRecorded: () => void;
  readonly className?: string;
}

/**
 * Consent before Face AI or Photo AI analyse the face (LGPD, biometric data): the patient reads the text on screen
 * and the professional's tap records it as a `face_capture` consent with this text's version. The server refuses
 * every analysis without it; this card is where that refusal is resolved, right where the person is.
 */
export function FaceConsentCard({
  patientId,
  sessionId,
  canRecord,
  onRecorded,
  className,
}: FaceConsentCardProps) {
  const { t } = useApp();
  const { call } = useApi();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await recordConsents(call, patientId, ['face_capture'], sessionId, {
        face_capture: FACE_ANALYSIS_TEXT_VERSION,
      });
      onRecorded();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={className ? `f3p-consent ${className}` : 'f3p-consent'} aria-labelledby={titleId}>
      <h3 id={titleId} className="f3p-step__title">
        {t('face3dPages.consent.faceAnalysis.title')}
      </h3>
      <p>{t('face3dPages.consent.faceAnalysis.body')}</p>
      <p className="f3p-muted">{t('face3dPages.consent.faceAnalysis.rights')}</p>
      {canRecord ? (
        <div className="f3p-aside__actions">
          <Button
            variant="nacre"
            loading={busy}
            leadingIcon={<Icon icon={ShieldCheck} />}
            onClick={() => void accept()}
          >
            {t('face3dPages.consent.faceAnalysis.accept')}
          </Button>
        </div>
      ) : (
        <p className="f3p-muted">{t('face3dPages.consent.faceAnalysis.cannotRecord')}</p>
      )}
      <ActionError error={error} />
    </Card>
  );
}
