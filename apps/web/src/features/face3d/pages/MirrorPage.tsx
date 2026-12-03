'use client';

import dynamic from 'next/dynamic';
import { EngineLoading } from '@/components/EngineLoading';
import type { ArMirrorPlan, ArMirrorRecordingMeta } from '@/features/ar-mirror';
import { Button, GlassPanel, Icon, Modal, ProgressBar, useToast } from '@af/ui';
import { ArrowCounterClockwise, CaretLeft } from '@af/ui/icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { apiUploadTransport, uploadBlob, type UploadSession } from '../upload';
import { ActionError } from './ActionError';
import type { ApiLayerPack, ApiPlannedPoint } from './apiTypes';
import { treatmentRegionLabel } from './choices';
import { hasValidConsent, recordConsents, type ConsentRow } from './consents';
import { mirrorLayers, pointView } from './studioData';
import './pages.css';

// The ArMirror engine is client-only (camera, WebGL) and loads after the page is interactive (first-load budget).
const ArMirror = dynamic(() => import('@/features/ar-mirror').then((m) => m.ArMirror), {
  ssr: false,
  loading: () => <EngineLoading height="100%" />,
});

export interface MirrorPageProps {
  readonly packs: readonly ApiLayerPack[];
  /** null: /espelho-ar with the installed packs only (no patient, no plan, no recording). */
  readonly patient: { readonly id: string; readonly name: string } | null;
  readonly sessionId: string | null;
  readonly sessionNumber: number | null;
  readonly professionalName: string | null;
  readonly points: readonly ApiPlannedPoint[];
  readonly consents: readonly ConsentRow[] | null;
  readonly can: { readonly record: boolean; readonly consentRecord: boolean };
  readonly backHref: string;
}

type Upload =
  | { kind: 'uploading'; fraction: number }
  | { kind: 'done' }
  | { kind: 'failed'; error: unknown };

/**
 * The web AR Live Muscle Mirror (screen 7) for a patient: the licensed web layer packs, the session's planned
 * points, and the explanation recording — only after the patient's consent, uploaded to the record as an
 * `explanation_video` through the resumable uploads. Every overlay is an estimated, educational projection.
 */
export function MirrorPage({ packs, patient, sessionId, sessionNumber, professionalName, points, consents, can, backHref }: MirrorPageProps) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const transport = useMemo(() => apiUploadTransport(call), [call]);
  const layers = useMemo(() => mirrorLayers(packs), [packs]);
  const [granted, setGranted] = useState(() => hasValidConsent(consents, 'explanation_video'));
  const [asking, setAsking] = useState<((ok: boolean) => void) | null>(null);
  const [recording, setRecording] = useState<{ blob: Blob; meta: ArMirrorRecordingMeta } | null>(null);
  const [upload, setUpload] = useState<Upload | null>(null);
  const resume = useRef<UploadSession | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const plan = useMemo<ArMirrorPlan | null>(() => {
    if (!patient) return null;
    return {
      title: professionalName
        ? t('face3dPages.mirror.planBy', { name: professionalName })
        : sessionNumber
          ? t('face3dPages.mirror.planSession', { number: sessionNumber })
          : t('face3dPages.mirror.plan'),
      points: points.map(pointView),
      regionLabel: (id) => treatmentRegionLabel(t, id),
    };
  }, [patient, professionalName, sessionNumber, points, t]);

  const send = async (blob: Blob, meta: ArMirrorRecordingMeta) => {
    if (!patient) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setUpload({ kind: 'uploading', fraction: 0 });
    try {
      await uploadBlob(
        blob,
        {
          kind: 'explanation_video',
          patientId: patient.id,
          sessionId,
          contentType: meta.mimeType,
          metadata: { durationMs: String(Math.round(meta.durationMs)), width: String(meta.width), height: String(meta.height), source: 'web_ar_mirror' },
          signal: controller.signal,
          resume: resume.current,
          onSession: (s) => (resume.current = s),
          onProgress: (p) => setUpload({ kind: 'uploading', fraction: p.fraction }),
        },
        transport,
      );
      resume.current = null;
      setUpload({ kind: 'done' });
      toast.success(t('face3dPages.mirror.saved'));
    } catch (error) {
      if ((error as { name?: unknown }).name === 'AbortError') return;
      setUpload({ kind: 'failed', error });
    }
  };

  const consent = {
    granted,
    request: () =>
      new Promise<boolean>((resolve) => {
        setAsking(() => resolve);
      }),
  };

  return (
    <div className="f3p-theatre">
      <div className="f3p-mirror">
        <ArMirror
          layers={layers}
          plannedPoints={plan}
          canRecord={Boolean(patient) && can.record}
          consent={consent}
          onRecorded={(blob, meta) => {
            resume.current = null;
            setRecording({ blob, meta });
            void send(blob, meta);
          }}
          beforeAfter={null}
        />
        <div className="f3p-aside f3p-aside--mirror">
          <GlassPanel intensity="strong" padding="sm">
            <div className="f3p-aside__actions">
              <Button size="sm" variant="ghost" href={backHref} leadingIcon={<Icon icon={CaretLeft} />}>
                {patient ? t('face3dPages.mirror.back', { name: patient.name }) : t('face3dPages.mirror.backStudio')}
              </Button>
            </div>
            {!patient && <p className="f3p-muted">{t('face3dPages.mirror.noPatient')}</p>}
            {upload?.kind === 'uploading' && (
              <div className="f3p-progress" role="status" aria-live="polite">
                <span>{t('face3dPages.mirror.uploading', { percent: Math.round(upload.fraction * 100) })}</span>
                <ProgressBar value={Math.round(upload.fraction * 100)} size="sm" aria-label={t('face3dPages.mirror.uploadingLabel')} />
              </div>
            )}
            {upload?.kind === 'done' && (
              <p className="f3p-muted" role="status">
                {t('face3dPages.mirror.saved')}
              </p>
            )}
            {upload?.kind === 'failed' && recording && (
              <>
                <ActionError error={upload.error} />
                <Button size="sm" variant="ghost" leadingIcon={<Icon icon={ArrowCounterClockwise} />} onClick={() => void send(recording.blob, recording.meta)}>
                  {t('face3dPages.mirror.retry')}
                </Button>
              </>
            )}
          </GlassPanel>
        </div>
      </div>
      <ConsentModal
        open={asking !== null}
        canRecord={can.consentRecord}
        onAnswer={async (agreed) => {
          const resolve = asking;
          if (!resolve) return;
          if (agreed && patient) {
            await recordConsents(call, patient.id, ['explanation_video'], sessionId);
            setGranted(true);
          }
          setAsking(null);
          resolve(agreed);
        }}
      />
    </div>
  );
}

/** "Vídeo de explicação": the patient agrees on screen before anything is recorded (LGPD: face and voice). */
function ConsentModal({ open, canRecord, onAnswer }: { open: boolean; canRecord: boolean; onAnswer: (agreed: boolean) => Promise<void> }) {
  const { t } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const answer = async (agreed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(agreed);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && void answer(false)}
      title={t('face3dPages.mirror.consentTitle')}
      description={t('face3dPages.mirror.consentBody')}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => void answer(false)}>
            {t('face3dPages.mirror.consentDecline')}
          </Button>
          <Button variant="nacre" loading={busy} disabled={!canRecord} onClick={() => void answer(true)}>
            {t('face3dPages.mirror.consentAccept')}
          </Button>
        </>
      }
    >
      <p className="f3p-muted">{t('face3dPages.mirror.consentRights')}</p>
      {!canRecord && <ActionError error={{ code: 'consent_required' }} />}
      <ActionError error={error} />
    </Modal>
  );
}
