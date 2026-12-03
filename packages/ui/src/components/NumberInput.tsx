'use client';

import {
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { formatNumber, parseLocaleNumber } from '../lib/number-format';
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
