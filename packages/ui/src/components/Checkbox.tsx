'use client';

import { Check, Minus } from '../icons';
import { useId, type ReactNode } from 'react';
import { useControllable } from '../lib/controllable';
import { cx } from '../lib/cx';
import { useField } from './field-context';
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
  const [state, setState] = useControllable<boolean | 'indeterminate'>(checked, defaultChecked ?? false);
  const isDisabled = disabled ?? field?.disabled;
  const isRequired = required ?? field?.required;
  const dataState = state === 'indeterminate' ? 'indeterminate' : state ? 'checked' : 'unchecked';
  return (
    <div className={cx('af-check', disabled && 'af-check--disabled', className)}>
      <button
        type="button"
        role="checkbox"
        id={controlId}
        aria-checked={state === 'indeterminate' ? 'mixed' : state}
        aria-required={isRequired || undefined}
        data-state={dataState}
        data-disabled={isDisabled ? '' : undefined}
        disabled={isDisabled}
        value={value ?? 'on'}
        aria-label={rest['aria-label']}
        aria-describedby={cx(descId, field?.describedBy) || undefined}
        aria-invalid={field?.invalid || undefined}
        className="af-check__box"
        onKeyDown={(event) => {
          // WAI-ARIA checkboxes toggle with Space only; Enter submits the form.
          if (event.key === 'Enter') event.preventDefault();
        }}
        onClick={() => {
          const next = state === 'indeterminate' ? true : !state;
          setState(next);
          onCheckedChange?.(next);
        }}
      >
        {state !== false && (
          <span className="af-check__indicator" data-state={dataState}>
            <Icon icon={state === 'indeterminate' ? Minus : Check} size={14} weight="light" />
          </span>
        )}
      </button>
      {name && (
        <input
          type="checkbox"
          hidden
          aria-hidden="true"
          tabIndex={-1}
          name={name}
          value={value ?? 'on'}
          checked={state === true}
          disabled={isDisabled}
          readOnly
        />
      )}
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
