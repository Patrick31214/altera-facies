'use client';

import { useEffect, useRef, type ChangeEvent, type ClipboardEvent, type KeyboardEvent } from 'react';
import { cx } from '../lib/cx';
import { assignRef } from '../lib/refs';
import { centsFromDigits, currencyDigits, formatMoney, parseMoneyToCents } from '../lib/format';
import { useUiText } from '../provider/context';
import { TextInput, type TextInputProps } from './Field';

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
