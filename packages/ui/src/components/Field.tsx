'use client';

import {
  useEffect,
  useId,
  useRef,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from '../lib/cx';
import { assignRef } from '../lib/refs';
import { useUiText } from '../provider/context';
import { FieldContext, useField, type FieldContextValue } from './field-context';

/* ------------------------------------------------------------------------------------------------
 * Field: label, hint and error wiring shared by every control placed inside it.
 * ----------------------------------------------------------------------------------------------*/

export { useField, type FieldContextValue } from './field-context';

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
          {optional && (
            <>
              {/* The visible tag is decoration; the name gets one hidden suffix, "Descrição (opcional)"
                  (pieces in separate hidden spans would be read as "( opcional )"). */}
              <span className="af-field__optional" aria-hidden="true">
                {t.common.optional}
              </span>
              <span className="af-visually-hidden"> ({t.common.optional})</span>
            </>
          )}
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
export function useFieldControlProps(props: {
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
