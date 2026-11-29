'use client';

import { useId, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useUiText } from '../provider/context';
import { Slider } from './Slider';
import { Toggle } from './Toggle';

export interface LayerRowProps {
  /** Layer name ("Artérias"). */
  label: string;
  /** Swatch colour (use the anatomy legend: `anatomyPalette.artery`…). */
  color: string;
  /** Opacity 0–100. Omit to hide the slider (e.g. "Zonas de risco" has only a toggle). */
  opacity?: number;
  onOpacityChange?: (opacity: number) => void;
  onOpacityCommit?: (opacity: number) => void;
  visible: boolean;
  onVisibleChange: (visible: boolean) => void;
  /** Icon instead of a square swatch (e.g. hatched risk zones). */
  icon?: ReactNode;
  disabled?: boolean;
  className?: string;
}

/** A layer of the 3D face: swatch, name, opacity slider and visibility switch (screen 2 "Camadas"). */
export function LayerRow({
  label,
  color,
  opacity,
  onOpacityChange,
  onOpacityCommit,
  visible,
  onVisibleChange,
  icon,
  disabled,
  className,
}: LayerRowProps) {
  const { t, format } = useUiText();
  const id = useId();
  return (
    <div className={cx('af-layer', !visible && 'af-layer--hidden', className)}>
      {icon ? (
        <span className="af-layer__icon" aria-hidden="true" style={{ color }}>
          {icon}
        </span>
      ) : (
        <span className="af-layer__swatch" aria-hidden="true" style={{ background: color }} />
      )}
      <span className="af-layer__label" id={`${id}-l`}>
        {label}
      </span>
      {opacity !== undefined && (
        <Slider
          className="af-layer__slider"
          size="sm"
          tone="theatre"
          value={opacity}
          min={0}
          max={100}
          step={1}
          disabled={disabled || !visible}
          onValueChange={onOpacityChange}
          onValueCommit={onOpacityCommit}
          aria-label={format(t.layer.opacity, { layer: label })}
          valueText={(v) => `${v}%`}
        />
      )}
      <Toggle
        size="sm"
        checked={visible}
        onCheckedChange={onVisibleChange}
        disabled={disabled}
        aria-label={format(t.layer.visibility, { layer: label })}
      />
    </div>
  );
}
