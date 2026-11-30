'use client';

import { useId, useState } from 'react';
import { useT } from '@/lib/app-context';

export interface BeforeAfterProps {
  beforeUrl: string;
  afterUrl: string;
}

/**
 * "Antes / depois": two standardized photos with a divider. The range input under the divider makes it work by
 * touch, mouse and keyboard (arrow keys), and announces the split.
 */
export function BeforeAfter({ beforeUrl, afterUrl }: BeforeAfterProps) {
  const t = useT();
  const id = useId();
  const [split, setSplit] = useState(50);
  return (
    <div className="arm-ba" role="group" aria-labelledby={`${id}-label`}>
      <span id={`${id}-label`} className="cam-visually-hidden">
        {t('arMirror.beforeAfter.a11y')}
      </span>
      {/* Standardized photos come from the clinic's signed URLs; next/image would proxy them through the server. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="arm-ba__img" src={afterUrl} alt={t('arMirror.beforeAfter.after')} decoding="async" />
      <div className="arm-ba__before" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="arm-ba__img"
          src={beforeUrl}
          alt={t('arMirror.beforeAfter.before')}
          decoding="async"
        />
      </div>
      <span className="arm-ba__divider" style={{ left: `${split}%` }} aria-hidden="true" />
      <span className="arm-ba__tag arm-ba__tag--before" aria-hidden="true">
        {t('arMirror.beforeAfter.before')}
      </span>
      <span className="arm-ba__tag arm-ba__tag--after" aria-hidden="true">
        {t('arMirror.beforeAfter.after')}
      </span>
      <input
        className="arm-ba__range"
        type="range"
        min={5}
        max={95}
        step={1}
        value={split}
        onChange={(e) => setSplit(Number(e.target.value))}
        aria-label={t('arMirror.beforeAfter.split')}
        aria-valuetext={t('arMirror.beforeAfter.splitValue', { percent: split })}
      />
    </div>
  );
}
