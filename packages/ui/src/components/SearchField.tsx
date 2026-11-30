'use client';

import { MagnifyingGlass, X } from '@phosphor-icons/react';
import { useRef, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useUiText } from '../provider/context';
import { Icon } from './Icon';

export interface SearchFieldProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'size' | 'type'
> {
  value: string;
  onValueChange: (value: string) => void;
  /** Enter pressed. */
  onSearch?: (value: string) => void;
  /** Accessible name (defaults to the placeholder). */
  'aria-label'?: string;
  size?: 'md' | 'sm';
  /** Hint on the right ("/" or ⌘F) shown while empty. */
  shortcutHint?: ReactNode;
}

/** Rounded search field with a clear button (screen 1 "Paciente, lote, procedimento"). */
export function SearchField({
  value,
  onValueChange,
  onSearch,
  placeholder,
  size = 'md',
  shortcutHint,
  className,
  onKeyDown,
  ...rest
}: SearchFieldProps) {
  const { t } = useUiText();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const text = placeholder ?? t.search.placeholder;
  return (
    <div className={cx('af-input', 'af-search', `af-input--${size}`, className)} role="search">
      <span className="af-input__icon" aria-hidden="true">
        <Icon icon={MagnifyingGlass} size={16} />
      </span>
      <input
        {...rest}
        ref={inputRef}
        type="search"
        className="af-input__control"
        placeholder={text}
        aria-label={rest['aria-label'] ?? text}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (event.key === 'Enter') onSearch?.(value);
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            onValueChange('');
          }
        }}
      />
      {value ? (
        <button
          type="button"
          className="af-input__btn"
          aria-label={t.search.clear}
          onClick={() => {
            onValueChange('');
            inputRef.current?.focus();
          }}
        >
          <Icon icon={X} size={14} />
        </button>
      ) : (
        shortcutHint && (
          <span className="af-input__hint" aria-hidden="true">
            {shortcutHint}
          </span>
        )
      )}
    </div>
  );
}
