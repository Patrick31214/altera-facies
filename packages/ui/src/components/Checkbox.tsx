'use client';

import { Check, Minus } from '@phosphor-icons/react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { useId, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useField } from './Field';
import { Icon } from './Icon';

export interface CheckboxProps {
  checked?: boolean | 'indeterminate';
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** Visible label (clickable). Use `aria-label` when there is none. */
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  value?: string;
  id?: string;
  'aria-label'?: string;
  className?: string;
}

/** Checkbox with optional label and description; supports the indeterminate state. */
export function Checkbox({
  checked,
  defaultChecked,
  onCheckedChange,
  label,
  description,
  disabled,
  required,
  name,
  value,
  id,
  className,
  ...rest
}: CheckboxProps) {
  const generated = useId();
  const field = useField();
  const controlId = id ?? (label ? `${generated}-cb` : field?.id);
  const descId = description ? `${generated}-desc` : undefined;
  return (
    <div className={cx('af-check', disabled && 'af-check--disabled', className)}>
      <CheckboxPrimitive.Root
        id={controlId}
        checked={checked}
        defaultChecked={defaultChecked}
        onCheckedChange={(next) => onCheckedChange?.(next === true)}
        disabled={disabled ?? field?.disabled}
        required={required ?? field?.required}
        name={name}
        value={value}
        aria-label={rest['aria-label']}
        aria-describedby={cx(descId, field?.describedBy) || undefined}
        aria-invalid={field?.invalid || undefined}
        className="af-check__box"
      >
        <CheckboxPrimitive.Indicator className="af-check__indicator">
          <Icon icon={checked === 'indeterminate' ? Minus : Check} size={14} weight="light" />
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      {(label || description) && (
        <div className="af-check__text">
          {label && (
            <label htmlFor={controlId} className="af-check__label">
              {label}
            </label>
          )}
          {description && (
            <p id={descId} className="af-check__desc">
              {description}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
