'use client';

import { Button, GlassPanel, Icon, ProgressBar } from '@af/ui';
import { Camera, ClipboardText, Cube, X } from '@phosphor-icons/react';
import { useState } from 'react';
import { useApp } from '@/lib/app-context';
import type { FaceSourceId } from '../model';
import { ActionError } from './ActionError';
import type { ApiPatientReconstruction } from './apiTypes';
import { stageKey } from './studioData';

export interface ActiveReconstruction {
  readonly id: string;
  readonly source: FaceSourceId;
  readonly state: string;
  readonly stage: string | null;
  /** 0–1. */
  readonly progress: number;
  readonly errorCode: string | null;
  readonly cancelRequested: boolean;
}

/** The Studio page's floating panels: heads being processed (live), the last failure, and the page's actions. */
export function StudioAside({
  active,
  failed,
  consentMissing,
  canCancel,
  canCreate,
  photosHref,
  canRecord,
  onRecord,
  onCancel,
  sourceLabel,
}: {
  readonly active: readonly ActiveReconstruction[];
  readonly failed: ApiPatientReconstruction | null;
  readonly consentMissing: boolean;
  readonly canCancel: boolean;
  readonly canCreate: boolean;
  readonly photosHref: string;
  readonly canRecord: boolean;
  readonly onRecord: () => void;
  readonly onCancel: (id: string) => Promise<void>;
  readonly sourceLabel: (id: FaceSourceId) => string;
}) {
  const { t } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const processingPhotos = active.some((a) => a.source === 'patient_photos');
  if (active.length === 0 && !failed && !canCreate && !canRecord) return null;

  const cancel = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await onCancel(id);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="f3p-aside" data-testid="studio-page-aside">
      {active.map((a) => {
        const percent = Math.round(Math.max(0, Math.min(1, a.progress)) * 100);
        return (
          <GlassPanel
            key={a.id}
            intensity="strong"
            padding="sm"
            eyebrow={
              <span className="studio-eyebrow">
                <Icon icon={Cube} size={14} />
                {t('face3dPages.progress.title', { source: sourceLabel(a.source) })}
              </span>
            }
          >
            <div className="f3p-progress" role="status" aria-live="polite">
              <div className="f3p-progress__row">
                <span>{a.cancelRequested ? t('face3dPages.progress.cancelling') : t(stageKey(a.state, a.stage))}</span>
                <strong>{t('face3dPages.progress.percent', { value: percent })}</strong>
              </div>
              <ProgressBar value={percent} size="sm" aria-label={t('face3dPages.progress.title', { source: sourceLabel(a.source) })} />
              <p className="f3p-muted">{t('face3dPages.progress.notify')}</p>
              {canCancel && !a.cancelRequested && (
                <div className="f3p-aside__actions">
                  <Button size="sm" variant="ghost" loading={busy === a.id} leadingIcon={<Icon icon={X} />} onClick={() => void cancel(a.id)}>
                    {t('face3dPages.progress.cancel')}
                  </Button>
                </div>
              )}
            </div>
          </GlassPanel>
        );
      })}
      {failed && !processingPhotos && (
        <GlassPanel intensity="strong" padding="sm">
          <p className="f3p-muted" role="note">
            {t('face3dPages.progress.lastFailed')}
            {failed.errorCode ? ` (${failed.errorCode})` : ''}
          </p>
        </GlassPanel>
      )}
      {(canCreate || canRecord) && (
        <GlassPanel intensity="strong" padding="sm">
          <div className="f3p-aside__actions">
            {canCreate && !processingPhotos && (
              <Button size="sm" variant="nacre" href={photosHref} leadingIcon={<Icon icon={Camera} />}>
                {t('face3dPages.studio.newFromPhotos')}
              </Button>
            )}
            {canRecord && (
              <Button size="sm" variant="ghost" leadingIcon={<Icon icon={ClipboardText} />} onClick={onRecord}>
                {t('face3dPages.studio.record')}
              </Button>
            )}
          </div>
          {canCreate && !processingPhotos && (
            <p className="f3p-cost">{consentMissing ? t('face3dPages.studio.newFromPhotosConsent') : t('face3dPages.studio.newFromPhotosCost')}</p>
          )}
        </GlassPanel>
      )}
      <ActionError error={error} />
    </div>
  );
}
