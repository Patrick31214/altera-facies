'use client';

import * as SliderPrimitive from '@radix-ui/react-slider';
import { cx } from '../lib/cx';

export interface SliderProps {
  value?: number;
  defaultValue?: number;
  onValueChange?: (value: number) => void;
  /** Fires when the user releases the thumb (commit point for saves). */
  onValueCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  /** Required accessible name. */
  'aria-label': string;
  /** Spoken value ("70%"). */
  valueText?: (value: number) => string;
  /** Fill colour of the range. */
  tone?: 'ink' | 'pearl' | 'theatre';
  size?: 'md' | 'sm';
  className?: string;
  name?: string;
}

/** Single-thumb slider. Arrow keys step, PageUp/PageDown step ×10, Home/End jump to the ends. */
export function Slider({
  value,
  defaultValue,
  onValueChange,
  onValueCommit,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  valueText,
  tone = 'ink',
  size = 'md',
  className,
  name,
  ...rest
}: SliderProps) {
  const current = value ?? defaultValue ?? min;
  return (
    <SliderPrimitive.Root
      value={value === undefined ? undefined : [value]}
      defaultValue={defaultValue === undefined ? undefined : [defaultValue]}
      onValueChange={(next) => {
        if (next[0] !== undefined) onValueChange?.(next[0]);
      }}
      onValueCommit={(next) => {
        if (next[0] !== undefined) onValueCommit?.(next[0]);
      }}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      name={name}
      className={cx('af-slider', `af-slider--${tone}`, `af-slider--${size}`, className)}
    >
      <SliderPrimitive.Track className="af-slider__track">
        <SliderPrimitive.Range className="af-slider__range" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        className="af-slider__thumb"
        aria-label={rest['aria-label']}
        aria-valuetext={valueText ? valueText(current) : undefined}
      />
    </SliderPrimitive.Root>
  );
}
