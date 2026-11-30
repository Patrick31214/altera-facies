'use client';

import { Info } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useUiText } from '../provider/context';
import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

export interface SimulationWatermarkProps {
  /** Overrides the catalog "simulação ilustrativa" (law 18 — never remove it). */
  label?: string;
  /** band = strip along the bottom (thumbnails); corner = small tag; tiled = repeated diagonal marks (full-size images). */
  placement?: 'band' | 'corner' | 'tiled';
  /** When given, wraps the simulated image and overlays the watermark on it. */
  children?: ReactNode;
  className?: string;
}

/**
 * The mandatory "simulação ilustrativa" mark on every simulation (law 18). It is real text (read by screen
 * readers), cannot be selected or clicked through, and sits above the image.
 */
export function SimulationWatermark({
  label,
  placement = 'band',
  children,
  className,
}: SimulationWatermarkProps) {
  const { t } = useUiText();
  const text = label ?? t.simulation.watermark;
  const mark =
    placement === 'tiled' ? (
      <span className={cx('af-watermark', 'af-watermark--tiled', !children && className)}>
        <span className="af-visually-hidden">{text}</span>
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className="af-watermark__tile" aria-hidden="true">
            {text}
          </span>
        ))}
      </span>
    ) : (
      <span className={cx('af-watermark', `af-watermark--${placement}`, !children && className)}>{text}</span>
    );
  if (!children) return mark;
  return (
    <div className={cx('af-watermark-frame', className)}>
      {children}
      {mark}
    </div>
  );
}

export interface EstimatedBadgeProps {
  /** Overrides the catalog "projeção estimada · educacional" (law 18). */
  label?: string;
  /** Tooltip explanation (defaults to the catalog text). Pass `null` for none. */
  description?: string | null;
  className?: string;
}

/** Labels anatomy projections as estimated and educational (law 18). */
export function EstimatedBadge({ label, description, className }: EstimatedBadgeProps) {
  const { t } = useUiText();
  const text = label ?? t.estimated.label;
  const help = description === null ? null : (description ?? t.estimated.description);
  const badge = (
    <span className={cx('af-pill', 'af-pill--toxin', 'af-pill--sm', 'af-estimated', className)}>
      <Icon icon={Info} size={12} />
      {text}
    </span>
  );
  if (!help) return badge;
  return (
    <Tooltip content={help}>
      <button type="button" className="af-estimated__trigger" aria-label={`${text}. ${help}`}>
        {badge}
      </button>
    </Tooltip>
  );
}
