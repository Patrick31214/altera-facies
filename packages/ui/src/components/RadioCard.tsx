'use client';

import { useId, type ReactNode } from 'react';
import { useControllable } from '../lib/controllable';
import { cx } from '../lib/cx';
import { ROVING_ATTR, ROVING_GROUP_ATTR, rovingKeyDown } from '../lib/roving';
import { useField } from './field-context';

export interface RadioCardOption<V extends string = string> {
  value: V;
  title: ReactNode;
  description?: ReactNode;
  /** Extra content on the right (price, pill). */
  aside?: ReactNode;
  disabled?: boolean;
}

export interface RadioCardGroupProps<V extends string = string> {
  options: readonly RadioCardOption<V>[];
  value?: V;
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  /** Accessible name of the group (or place the group inside a Field). */
  'aria-label'?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  /** Number of columns from tablet width up (always one column on phones). */
  columns?: 1 | 2 | 3;
  className?: string;
}

/** Radio cards (screen 15 WhatsApp choice: "Incluído pela plataforma" vs "Clínica conecta o próprio número"). */
export function RadioCardGroup<V extends string = string>({
  options,
  value,
  defaultValue,
  onValueChange,
  name,
  required,
  disabled,
  columns = 2,
  className,
  ...rest
}: RadioCardGroupProps<V>) {
  const id = useId();
  const field = useField();
  const [current, setCurrent] = useControllable<V | ''>(value, defaultValue ?? '');
  const groupDisabled = disabled ?? field?.disabled;
  const enabled = options.filter((o) => !o.disabled && !groupDisabled);
  // One tab stop: the checked option, else the first enabled one.
  const tabStop = enabled.some((o) => o.value === current) ? current : enabled[0]?.value;
  const choose = (next: V) => {
    if (next === current) return;
    setCurrent(next);
    onValueChange?.(next);
  };
  return (
    <div
      role="radiogroup"
      aria-required={(required ?? field?.required) || undefined}
      aria-disabled={groupDisabled || undefined}
      aria-label={rest['aria-label']}
      aria-labelledby={rest['aria-label'] ? undefined : field?.labelId}
      aria-describedby={field?.describedBy}
      data-disabled={groupDisabled ? '' : undefined}
      className={cx('af-radio-cards', `af-radio-cards--${columns}`, className)}
      {...{ [ROVING_GROUP_ATTR]: '' }}
    >
      {options.map((option, index) => {
        const titleId = `${id}-${index}-t`;
        const descId = option.description ? `${id}-${index}-d` : undefined;
        const checked = option.value === current;
        const itemDisabled = option.disabled || groupDisabled;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-labelledby={titleId}
            aria-describedby={descId}
            data-state={checked ? 'checked' : 'unchecked'}
            data-disabled={itemDisabled ? '' : undefined}
            data-value={option.value}
            {...{ [ROVING_ATTR]: '' }}
            disabled={itemDisabled}
            tabIndex={option.value === tabStop ? 0 : -1}
            value={option.value}
            className="af-radio-card"
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
              // Arrow keys move and select (radio group pattern).
              const next = rovingKeyDown(event)?.dataset.value as V | undefined;
              if (next !== undefined) choose(next);
            }}
            onClick={() => choose(option.value)}
          >
            <span className="af-radio-card__dot" aria-hidden="true">
              {checked && <span className="af-radio-card__dot-inner" data-state="checked" />}
            </span>
            <span className="af-radio-card__body">
              <span className="af-radio-card__title" id={titleId}>
                {option.title}
              </span>
              {option.description && (
                <span className="af-radio-card__desc" id={descId}>
                  {option.description}
                </span>
              )}
            </span>
            {option.aside && <span className="af-radio-card__aside">{option.aside}</span>}
          </button>
        );
      })}
      {name && <input type="hidden" name={name} value={current} disabled={groupDisabled} />}
    </div>
  );
}
