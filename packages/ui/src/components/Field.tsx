'use client';

import { Eye, EyeSlash } from '@phosphor-icons/react';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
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
import { Icon } from './Icon';

/* ------------------------------------------------------------------------------------------------
 * Field: label, hint and error wiring shared by every control placed inside it.
 * ----------------------------------------------------------------------------------------------*/

export interface FieldContextValue {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
  labelId: string;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** The id/aria wiring of the enclosing Field (null outside a Field). */
export function useField(): FieldContextValue | null {
  return useContext(FieldContext);
}

export interface FieldProps {
  label: ReactNode;
  /** Help text under the control. */
  hint?: ReactNode;
  /** Error message; marks the control invalid and is announced. */
  error?: ReactNode;
  required?: boolean;
  /** Shows "opcional" beside the label. */
  optional?: boolean;
  disabled?: boolean;
  /** Use a given id for the control (defaults to a generated one). */
  id?: string;
  /** Hide the label visually (still read by assistive tech). */
  hideLabel?: boolean;
  /** Something on the right of the label row (e.g. a "Esqueci a senha" link). */
  labelAside?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** Wraps one control with its label, hint and error, wiring ids and aria attributes automatically. */
export function Field({
  label,
  hint,
  error,
  required = false,
  optional = false,
  disabled = false,
  id,
  hideLabel,
  labelAside,
  className,
  children,
}: FieldProps) {
  const { t } = useUiText();
  const generated = useId();
  const controlId = id ?? `${generated}-control`;
  const hintId = hint ? `${generated}-hint` : undefined;
  const errorId = error ? `${generated}-error` : undefined;
  const labelId = `${generated}-label`;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;
  const value: FieldContextValue = {
    id: controlId,
    describedBy,
    invalid: Boolean(error),
    required,
    disabled,
    labelId,
  };
  return (
    <div className={cx('af-field', disabled && 'af-field--disabled', className)}>
      <div className={cx('af-field__label-row', hideLabel && 'af-visually-hidden')}>
        <label className="af-field__label" htmlFor={controlId} id={labelId}>
          {label}
          {required && <span className="af-visually-hidden"> ({t.common.required})</span>}
          {optional && <span className="af-field__optional">{t.common.optional}</span>}
        </label>
        {labelAside}
      </div>
      <FieldContext.Provider value={value}>{children}</FieldContext.Provider>
      {error ? (
        <p className="af-field__error" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
      {hint && (
        <p className="af-field__hint" id={hintId}>
          {hint}
        </p>
      )}
    </div>
  );
}

/** Aria props for a control from the enclosing Field, letting explicit props win. */
function useFieldControlProps(props: {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: InputHTMLAttributes<HTMLInputElement>['aria-invalid'];
  required?: boolean;
  disabled?: boolean;
}) {
  const field = useField();
  return {
    id: props.id ?? field?.id,
    'aria-describedby': cx(props['aria-describedby'], field?.describedBy) || undefined,
    'aria-invalid': props['aria-invalid'] ?? (field?.invalid ? true : undefined),
    required: props.required ?? (field?.required || undefined),
    disabled: props.disabled ?? (field?.disabled || undefined),
  };
}

/* ------------------------------------------------------------------------------------------------
 * TextInput / Textarea / PasswordInput
 * ----------------------------------------------------------------------------------------------*/

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix'> {
  size?: 'md' | 'sm';
  /** Icon inside the field, on the left. */
  leadingIcon?: ReactNode;
  /** Text or element on the left inside the field (e.g. "R$", "+55"). */
  prefix?: ReactNode;
  /** Element on the right inside the field (unit, button). */
  trailing?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}

export function TextInput({
  size = 'md',
  leadingIcon,
  prefix,
  trailing,
  className,
  type = 'text',
  ...rest
}: TextInputProps) {
  const control = useFieldControlProps(rest);
  return (
    <div
      className={cx(
        'af-input',
        `af-input--${size}`,
        control.disabled && 'af-input--disabled',
        control['aria-invalid'] && 'af-input--invalid',
        className,
      )}
    >
      {leadingIcon && (
        <span className="af-input__icon" aria-hidden="true">
          {leadingIcon}
        </span>
      )}
      {prefix && <span className="af-input__affix">{prefix}</span>}
      <input {...rest} {...control} type={type} className="af-input__control" />
      {trailing && <span className="af-input__trailing">{trailing}</span>}
    </div>
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Grow with the content up to `maxRows`. */
  autoGrow?: boolean;
  maxRows?: number;
  ref?: Ref<HTMLTextAreaElement>;
}

export function Textarea({
  className,
  autoGrow = true,
  maxRows = 12,
  rows = 3,
  onInput,
  ref,
  ...rest
}: TextareaProps) {
  const control = useFieldControlProps(rest);
  const innerRef = useRef<HTMLTextAreaElement | null>(null);

  const resize = (el: HTMLTextAreaElement) => {
    if (!autoGrow) return;
    const style = window.getComputedStyle(el);
    const px = (v: string) => Number.parseFloat(v) || 0;
    const line = px(style.lineHeight) || 20;
    const border = px(style.borderTopWidth) + px(style.borderBottomWidth);
    const padding = px(style.paddingTop) + px(style.paddingBottom);
    el.style.height = 'auto';
    const wanted = el.scrollHeight + border;
    const ceiling = line * maxRows + padding + border;
    el.style.height = `${Math.min(wanted, ceiling)}px`;
    el.style.overflowY = wanted > ceiling ? 'auto' : 'hidden';
  };

  useEffect(() => {
    if (innerRef.current) resize(innerRef.current);
  });

  return (
    <textarea
      {...rest}
      {...control}
      rows={rows}
      ref={(el) => {
        innerRef.current = el;
        assignRef(ref, el);
      }}
      onInput={(event) => {
        resize(event.currentTarget);
        onInput?.(event);
      }}
      className={cx(
        'af-textarea',
        control['aria-invalid'] && 'af-input--invalid',
        control.disabled && 'af-input--disabled',
        className,
      )}
    />
  );
}

export type PasswordInputProps = Omit<TextInputProps, 'type' | 'trailing'>;

/** Password field with a show/hide toggle. */
export function PasswordInput(props: PasswordInputProps) {
  const { t } = useUiText();
  const [visible, setVisible] = useState(false);
  return (
    <TextInput
      autoComplete="current-password"
      {...props}
      type={visible ? 'text' : 'password'}
      trailing={
        <button
          type="button"
          className="af-input__btn"
          aria-pressed={visible}
          aria-label={visible ? t.password.hide : t.password.show}
          onClick={() => setVisible((v) => !v)}
        >
          <Icon icon={visible ? EyeSlash : Eye} size={18} />
        </button>
      }
    />
  );
}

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
