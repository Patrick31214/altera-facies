'use client';

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { cx } from '../lib/cx';
import { assignRef } from '../lib/refs';
import {
  centsFromDigits,
  currencyDigits,
  formatMoney,
  formatNumber,
  parseLocaleNumber,
  parseMoneyToCents,
} from '../lib/format';
import { useUiText } from '../provider/context';
import { TextInput, type TextInputProps } from './Field';

/* ------------------------------------------------------------------------------------------------
 * NumberInput
 * ----------------------------------------------------------------------------------------------*/

export interface NumberInputProps extends Omit<
  TextInputProps,
  'value' | 'defaultValue' | 'onChange' | 'type' | 'min' | 'max' | 'step'
> {
  value: number | null;
  onValueChange: (value: number | null) => void;
  min?: number;
  max?: number;
  /** Arrow up/down step (Shift multiplies by 10). */
  step?: number;
  /** Maximum decimal places (0 = integers). */
  decimals?: number;
  /** Unit shown inside the field on the right ("U", "ml", "%"). */
  unit?: ReactNode;
}

/** Locale-aware number field (pt-BR "1.234,5"), with arrow-key steps and clamping on blur. */
export function NumberInput({
  value,
  onValueChange,
  min,
  max,
  step = 1,
  decimals = 0,
  unit,
  onBlur,
  onFocus,
  onKeyDown,
  ...rest
}: NumberInputProps) {
  const { intlLocale } = useUiText();
  const format = (n: number | null) =>
    n === null ? '' : formatNumber(n, intlLocale, { maximumFractionDigits: decimals, useGrouping: true });
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => {
    let out = n;
    if (min !== undefined) out = Math.max(min, out);
    if (max !== undefined) out = Math.min(max, out);
    const factor = 10 ** decimals;
    return Math.round(out * factor) / factor;
  };

  return (
    <TextInput
      {...rest}
      inputMode={decimals > 0 ? 'decimal' : 'numeric'}
      role="spinbutton"
      aria-valuenow={value ?? undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      value={draft ?? format(value)}
      trailing={unit ? <span className="af-input__unit">{unit}</span> : undefined}
      onFocus={(event) => {
        setDraft(format(value));
        onFocus?.(event);
      }}
      onChange={(event: ChangeEvent<HTMLInputElement>) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = parseLocaleNumber(text, intlLocale);
        if (text.trim() === '') onValueChange(null);
        else if (parsed !== null) onValueChange(parsed);
      }}
      onBlur={(event) => {
        const parsed = parseLocaleNumber(event.target.value, intlLocale);
        const next = parsed === null ? null : clamp(parsed);
        if (next !== value) onValueChange(next);
        setDraft(null);
        onBlur?.(event);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1);
          const next = clamp((value ?? 0) + delta);
          onValueChange(next);
          setDraft(format(next));
        } else if (event.key === 'Home' && min !== undefined) {
          event.preventDefault();
          onValueChange(min);
          setDraft(format(min));
        } else if (event.key === 'End' && max !== undefined) {
          event.preventDefault();
          onValueChange(max);
          setDraft(format(max));
        }
      }}
    />
  );
}

/* ------------------------------------------------------------------------------------------------
 * MoneyInput (integer cents in, "R$ 1.234,56" displayed)
 * ----------------------------------------------------------------------------------------------*/

export interface MoneyInputProps extends Omit<
  TextInputProps,
  'value' | 'defaultValue' | 'onChange' | 'type' | 'inputMode' | 'prefix'
> {
  /** Integer cents (123456 = R$ 1.234,56). Null = empty. */
  value: number | null;
  onValueChange: (cents: number | null) => void;
  /** ISO 4217 currency (BRL by default). */
  currency?: string;
  /** Upper bound in cents. */
  maxCents?: number;
  /** Allow negative amounts (typing "-" toggles the sign). */
  allowNegative?: boolean;
}

/**
 * Money field. The value is always an integer number of cents. Typing works like a cash register (each digit
 * shifts in from the right: 1, 12, 123 → R$ 0,01, R$ 0,12, R$ 1,23); pasting "R$ 1.234,56" or "1234,56" is
 * parsed as written.
 */
export function MoneyInput({
  value,
  onValueChange,
  currency = 'BRL',
  maxCents = Number.MAX_SAFE_INTEGER,
  allowNegative = false,
  onKeyDown,
  onPaste,
  ref: forwardedRef,
  ...rest
}: MoneyInputProps) {
  const { intlLocale } = useUiText();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const display = value === null ? '' : formatMoney(value, currency, intlLocale);

  // Keep the caret at the end after each reformat (cash-register entry grows from the right).
  useEffect(() => {
    const el = inputRef.current;
    if (el && document.activeElement === el) {
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
  }, [display]);

  const commit = (cents: number | null) => {
    if (cents === null) {
      onValueChange(null);
      return;
    }
    const bounded = Math.max(allowNegative ? -maxCents : 0, Math.min(maxCents, cents));
    onValueChange(bounded);
  };

  return (
    <TextInput
      {...rest}
      ref={(el) => {
        inputRef.current = el;
        assignRef(forwardedRef, el);
      }}
      inputMode="numeric"
      autoComplete="off"
      value={display}
      data-currency={currency}
      data-fraction-digits={currencyDigits(currency, intlLocale)}
      className={cx('af-input--money', rest.className)}
      onChange={(event: ChangeEvent<HTMLInputElement>) => {
        const text = event.target.value;
        const negative = allowNegative && (value ?? 0) < 0;
        const cents = centsFromDigits(text);
        commit(cents === null ? null : negative ? -cents : cents);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (allowNegative && event.key === '-') {
          event.preventDefault();
          if (value !== null) commit(-value);
        }
      }}
      onPaste={(event: ClipboardEvent<HTMLInputElement>) => {
        onPaste?.(event);
        if (event.defaultPrevented) return;
        const text = event.clipboardData.getData('text');
        const parsed = parseMoneyToCents(text, currency, intlLocale);
        if (parsed !== null) {
          event.preventDefault();
          commit(allowNegative ? parsed : Math.abs(parsed));
        }
      }}
    />
  );
}
