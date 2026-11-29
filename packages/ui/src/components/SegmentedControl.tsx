'use client';

import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { useState, type ReactNode } from 'react';
import { cx } from '../lib/cx';

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  /** Accessible name when the label is an icon only. */
  'aria-label'?: string;
}

export interface SegmentedControlProps<V extends string = string> {
  options: readonly SegmentedOption<V>[];
  value?: V;
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  /** Accessible name of the group ("Cobrança"). */
  'aria-label': string;
  size?: 'md' | 'sm';
  fullWidth?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * Segmented control (screen 15 "Mensal · Anual · Por datas"). One option is always selected: arrow keys move
 * between options, Enter/Space selects.
 */
export function SegmentedControl<V extends string = string>({
  options,
  value,
  defaultValue,
  onValueChange,
  size = 'md',
  fullWidth,
  disabled,
  className,
  ...rest
}: SegmentedControlProps<V>) {
  const [inner, setInner] = useState<V | undefined>(defaultValue ?? options[0]?.value);
  const current = value ?? inner;
  return (
    <ToggleGroup.Root
      type="single"
      value={current ?? ''}
      onValueChange={(next) => {
        // A segmented control never ends up with nothing selected.
        if (!next) return;
        const typed = next as V;
        if (value === undefined) setInner(typed);
        onValueChange?.(typed);
      }}
      aria-label={rest['aria-label']}
      disabled={disabled}
      rovingFocus
      loop
      className={cx('af-segmented', `af-segmented--${size}`, fullWidth && 'af-segmented--block', className)}
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          aria-label={option['aria-label']}
          className="af-segmented__item"
        >
          {option.icon && (
            <span className="af-segmented__icon" aria-hidden="true">
              {option.icon}
            </span>
          )}
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
