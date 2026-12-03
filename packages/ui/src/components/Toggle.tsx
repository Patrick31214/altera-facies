'use client';

import { useId, type ReactNode } from 'react';
import { useControllable } from '../lib/controllable';
import { cx } from '../lib/cx';
import { useField } from './field-context';

export interface ToggleProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  value?: string;
  id?: string;
  size?: 'md' | 'sm';
  /** Required when the toggle has no visible label elsewhere. */
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  className?: string;
}

/** On/off switch (role="switch"; Space/Enter toggles). */
export function Toggle({
  size = 'md',
  className,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  required,
  name,
  value,
  id,
  ...aria
}: ToggleProps) {
  const field = useField();
  const [on, setOn] = useControllable(checked, defaultChecked ?? false);
  const isDisabled = disabled ?? field?.disabled;
  const state = on ? 'checked' : 'unchecked';
  return (
    <>
      <button
        type="button"
        role="switch"
        id={id ?? field?.id}
        aria-checked={on}
        aria-required={(required ?? field?.required) || undefined}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        aria-describedby={cx(aria['aria-describedby'], field?.describedBy) || undefined}
        data-state={state}
        data-disabled={isDisabled ? '' : undefined}
        disabled={isDisabled}
        value={value ?? 'on'}
        className={cx('af-switch', `af-switch--${size}`, className)}
        onClick={() => {
          setOn(!on);
          onCheckedChange?.(!on);
        }}
      >
        <span className="af-switch__thumb" data-state={state} />
      </button>
      {name && (
        <input type="checkbox" hidden aria-hidden="true" tabIndex={-1} name={name} value={value ?? 'on'} checked={on} disabled={isDisabled} readOnly />
      )}
    </>
  );
}

export interface ToggleRowProps extends Omit<ToggleProps, 'aria-label' | 'aria-labelledby'> {
  label: ReactNode;
  description?: ReactNode;
  /** Extra content on the right (a pill, "Em breve", a price). */
  aside?: ReactNode;
  /** Switch on the left (modules grid in screen 15) or on the right (settings lists). */
  togglePosition?: 'start' | 'end';
}

/** A bordered row with a label and a switch — the whole row toggles. */
export function ToggleRow({
  label,
  description,
  aside,
  togglePosition = 'start',
  className,
  disabled,
  ...rest
}: ToggleRowProps) {
  const id = useId();
  const switchId = rest.id ?? `${id}-sw`;
  const descId = description ? `${id}-d` : undefined;
  const toggle = (
    <Toggle
      {...rest}
      id={switchId}
      disabled={disabled}
      size="sm"
      aria-labelledby={`${id}-l`}
      aria-describedby={cx(descId, rest['aria-describedby']) || undefined}
    />
  );
  return (
    <div
      className={cx(
        'af-toggle-row',
        `af-toggle-row--${togglePosition}`,
        disabled && 'af-toggle-row--disabled',
        className,
      )}
    >
      {togglePosition === 'start' && toggle}
      <span className="af-toggle-row__text">
        <label htmlFor={switchId} id={`${id}-l`} className="af-toggle-row__label">
          {label}
        </label>
        {description && (
          <span className="af-toggle-row__desc" id={descId}>
            {description}
          </span>
        )}
      </span>
      {aside && <span className="af-toggle-row__aside">{aside}</span>}
      {togglePosition === 'end' && toggle}
    </div>
  );
}

/** Responsive grid of ToggleRows (1 → 2 → 4 columns). */
export function ToggleGrid({
  children,
  className,
  columns = 4,
}: {
  children: ReactNode;
  className?: string;
  columns?: 2 | 3 | 4;
}) {
  return <div className={cx('af-toggle-grid', `af-toggle-grid--${columns}`, className)}>{children}</div>;
}
