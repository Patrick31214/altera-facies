'use client';

import { CaretDown } from '../icons';
import { useState, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { deferred, useDeferred } from '../lib/deferred';
import { useUiText } from '../provider/context';
import { useField } from './field-context';
import { Icon } from './Icon';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  /** Secondary line in the list (not shown in the trigger). */
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SelectGroup<V extends string = string> {
  label: string;
  options: readonly SelectOption<V>[];
}

export interface SelectProps<V extends string = string> {
  options?: readonly SelectOption<V>[];
  groups?: readonly SelectGroup<V>[];
  value?: V | '';
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  /** Defaults to the catalog "Selecionar…". */
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  size?: 'md' | 'sm';
  leadingIcon?: ReactNode;
  /** Required when not inside a Field. */
  'aria-label'?: string;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const impl = deferred(() => import('./SelectImpl'));

/**
 * Themed select: the list follows the current theme (never a plain white dropdown on theatre). The
 * trigger (with the chosen value) renders at once; the list (Radix) loads when the browser is idle or
 * at the first hover, focus or press, and a press made before it arrived opens the list when it does.
 */
export function Select<V extends string = string>(props: SelectProps<V>) {
  const loaded = useDeferred(impl);
  const { t } = useUiText();
  const field = useField();
  const [pending, setPending] = useState(false);
  const [focused, setFocused] = useState(false);
  if (loaded) {
    const Impl = loaded.default as unknown as (p: SelectProps<V> & { initialOpen?: boolean; focusTrigger?: boolean }) => ReactNode;
    return <Impl {...props} initialOpen={pending} focusTrigger={focused} />;
  }
  const { options, groups, value, defaultValue, placeholder, disabled, required, name, id, size = 'md', leadingIcon, className } = props;
  const current = value ?? defaultValue ?? '';
  const all = [...(options ?? []), ...(groups ?? []).flatMap((g) => g.options)];
  const chosen = all.find((o) => o.value === current);
  const isDisabled = disabled ?? field?.disabled;
  const openSoon = () => {
    if (isDisabled) return;
    setPending(true);
    void impl.load();
  };
  return (
    <>
      <button
        type="button"
        role="combobox"
        aria-controls={undefined}
        aria-expanded={false}
        aria-autocomplete="none"
        aria-required={(required ?? field?.required) || undefined}
        id={id ?? field?.id}
        aria-label={props['aria-label']}
        aria-describedby={field?.describedBy}
        aria-invalid={field?.invalid || undefined}
        disabled={isDisabled}
        data-state="closed"
        data-placeholder={chosen ? undefined : ''}
        className={cx('af-input', 'af-select', `af-input--${size}`, field?.invalid && 'af-input--invalid', className)}
        onPointerEnter={() => void impl.load().catch(() => undefined)}
        onFocus={() => {
          setFocused(true);
          void impl.load().catch(() => undefined);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        onPointerDown={(e) => {
          if (e.button === 0 && !e.ctrlKey) {
            e.preventDefault();
            openSoon();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            openSoon();
          }
        }}
      >
        {leadingIcon && (
          <span className="af-input__icon" aria-hidden="true">
            {leadingIcon}
          </span>
        )}
        <span className="af-select__value">
          <span style={{ pointerEvents: 'none' }}>{chosen?.label ?? placeholder ?? t.select.placeholder}</span>
        </span>
        <span aria-hidden="true" className="af-select__caret">
          <Icon icon={CaretDown} size={16} />
        </span>
      </button>
      {name && <input type="hidden" name={name} value={current} />}
    </>
  );
}
