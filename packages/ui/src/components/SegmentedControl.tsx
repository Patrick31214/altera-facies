'use client';

import type { ReactNode } from 'react';
import { useControllable } from '../lib/controllable';
import { cx } from '../lib/cx';
import { ROVING_ATTR, ROVING_GROUP_ATTR, rovingKeyDown } from '../lib/roving';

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
  const [current, setCurrent] = useControllable<V | undefined>(value, defaultValue ?? options[0]?.value, (next) => {
    if (next !== undefined) onValueChange?.(next);
  });
  const enabled = options.filter((o) => !o.disabled && !disabled);
  const tabStop = enabled.some((o) => o.value === current) ? current : enabled[0]?.value;
  return (
    <div
      role="radiogroup"
      aria-label={rest['aria-label']}
      aria-disabled={disabled || undefined}
      data-disabled={disabled ? '' : undefined}
      className={cx('af-segmented', `af-segmented--${size}`, fullWidth && 'af-segmented--block', className)}
      {...{ [ROVING_GROUP_ATTR]: '' }}
    >
      {options.map((option) => {
        const on = option.value === current;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={option['aria-label']}
            data-state={on ? 'on' : 'off'}
            data-disabled={option.disabled || disabled ? '' : undefined}
            {...{ [ROVING_ATTR]: '' }}
            disabled={option.disabled || disabled}
            tabIndex={option.value === tabStop ? 0 : -1}
            className="af-segmented__item"
            // Arrow keys move the focus; Enter/Space select (toggle group pattern).
            onKeyDown={(event) => void rovingKeyDown(event)}
            onClick={() => {
              // A segmented control never ends up with nothing selected.
              if (on) return;
              setCurrent(option.value);
            }}
          >
            {option.icon && (
              <span className="af-segmented__icon" aria-hidden="true">
                {option.icon}
              </span>
            )}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
