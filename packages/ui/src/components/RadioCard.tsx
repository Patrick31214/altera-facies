'use client';

import * as RadioGroup from '@radix-ui/react-radio-group';
import { useId, type ReactNode } from 'react';
import { cx } from '../lib/cx';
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
  return (
    <RadioGroup.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => onValueChange?.(next as V)}
      name={name}
      required={required ?? field?.required}
      disabled={disabled ?? field?.disabled}
      aria-label={rest['aria-label']}
      aria-labelledby={rest['aria-label'] ? undefined : field?.labelId}
      aria-describedby={field?.describedBy}
      className={cx('af-radio-cards', `af-radio-cards--${columns}`, className)}
    >
      {options.map((option, index) => {
        const titleId = `${id}-${index}-t`;
        const descId = option.description ? `${id}-${index}-d` : undefined;
        return (
          <RadioGroup.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            aria-labelledby={titleId}
            aria-describedby={descId}
            className="af-radio-card"
          >
            <span className="af-radio-card__dot" aria-hidden="true">
              <RadioGroup.Indicator className="af-radio-card__dot-inner" />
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
          </RadioGroup.Item>
        );
      })}
    </RadioGroup.Root>
  );
}
