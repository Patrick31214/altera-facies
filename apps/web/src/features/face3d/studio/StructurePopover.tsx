'use client';

import { EstimatedBadge, GlassPanel, Icon, IconButton, Pill } from '@af/ui';
import { X } from '@phosphor-icons/react';
import { useEffect, useRef, type CSSProperties } from 'react';
import { useApp } from '@/lib/app-context';
import { LAYER_COLORS, type LayerId } from '../model';
import { layerLabel } from './format';

export interface StructureDetail {
  readonly key: string;
  readonly layerId: LayerId;
  readonly label: string;
  readonly depthMm: number | null;
  readonly notes: string | null;
  readonly technique: string | null;
  readonly riskLevel: 'low' | 'medium' | 'high' | null;
  /** Where to place the popover, CSS px within the viewport (null: docked at the bottom). */
  readonly at: { readonly x: number; readonly y: number } | null;
}

export interface StructurePopoverProps {
  readonly detail: StructureDetail;
  readonly onClose: () => void;
}

/**
 * Details of a picked structure: name, layer, estimated depth, technique and cautions — always marked as an
 * educational estimate (law 18). Non-modal: the 3D stays usable; Escape or the close button dismisses it.
 */
export function StructurePopover({ detail, onClose }: StructurePopoverProps) {
  const { t, locale } = useApp();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnTo = useRef<Element | null>(null);
  useEffect(() => {
    returnTo.current = document.activeElement;
    headingRef.current?.focus();
    return () => {
      const target = returnTo.current;
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
    };
  }, [detail.key]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const style: CSSProperties | undefined = detail.at
    ? ({ '--studio-pop-x': `${detail.at.x}px`, '--studio-pop-y': `${detail.at.y}px` } as CSSProperties)
    : undefined;
  const depth =
    detail.depthMm !== null
      ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(detail.depthMm)
      : null;
  return (
    <div className={detail.at ? 'studio-pop studio-pop--anchored' : 'studio-pop'} style={style}>
      <GlassPanel
        intensity="strong"
        padding="sm"
        role="dialog"
        aria-modal="false"
        aria-labelledby="studio-pop-title"
        data-testid="studio-structure-popover"
      >
        <div className="studio-pop__head">
          <span
            className="studio-pop__swatch"
            style={{ background: LAYER_COLORS[detail.layerId] }}
            aria-hidden="true"
          />
          <h2 className="studio-pop__title" id="studio-pop-title" tabIndex={-1} ref={headingRef}>
            {detail.label}
          </h2>
          <IconButton
            size="sm"
            variant="plain"
            aria-label={t('studio.structure.close')}
            icon={<Icon icon={X} size={14} />}
            onClick={onClose}
          />
        </div>
        <p className="studio-muted-small">
          {t('studio.structure.layer', { layer: layerLabel(t, detail.layerId) })}
        </p>
        <div className="studio-pop__pills">
          {detail.riskLevel && (
            <Pill
              tone={detail.riskLevel === 'high' ? 'err' : detail.riskLevel === 'medium' ? 'warn' : 'line'}
              size="sm"
            >
              {t(`studio.risk.${detail.riskLevel}`)}
            </Pill>
          )}
          <EstimatedBadge label={t('studio.structure.educational')} />
        </div>
        {depth && <p className="studio-pop__line">{t('studio.structure.depth', { mm: depth })}</p>}
        {detail.technique && (
          <p className="studio-pop__line">
            {t('studio.structure.technique', { technique: detail.technique })}
          </p>
        )}
        {detail.notes && (
          <div className="studio-pop__notes">
            <p className="studio-eyebrow">{t('studio.structure.cautions')}</p>
            <p>{detail.notes}</p>
          </div>
        )}
      </GlassPanel>
    </div>
  );
}
