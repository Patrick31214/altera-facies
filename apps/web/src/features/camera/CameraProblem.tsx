'use client';

import { Button, Icon } from '@af/ui';
import { CameraSlash } from '@phosphor-icons/react';
import { type ReactNode } from 'react';
import { useT } from '@/lib/app-context';
import { cameraGuidance, type CameraErrorKind, type PlatformInfo } from './stream';
import './camera.css';

export interface CameraProblemProps {
  kind: CameraErrorKind;
  platform: PlatformInfo;
  onRetry?: () => void;
  /** Extra way forward (e.g. "Escolher fotos" when there is no camera). */
  alternative?: ReactNode;
}

/** A camera error with pt-BR guidance specific to this device (permission steps, install hint on iOS Safari). */
export function CameraProblem({ kind, platform, onRetry, alternative }: CameraProblemProps) {
  const t = useT();
  const guidance = cameraGuidance(kind, platform);
  return (
    <div className="cam-problem" role="alert">
      <Icon icon={CameraSlash} size={28} className="cam-problem__icon" />
      <p className="cam-problem__title">{t(guidance.title)}</p>
      {guidance.steps.length > 0 && (
        <ol className="cam-problem__steps">
          {guidance.steps.map((step) => (
            <li key={step}>{t(step)}</li>
          ))}
        </ol>
      )}
      <div className="cam-problem__actions">
        {guidance.retryable && onRetry && (
          <Button variant="nacre" onClick={onRetry}>
            {t('camera.retry')}
          </Button>
        )}
        {alternative}
      </div>
    </div>
  );
}
