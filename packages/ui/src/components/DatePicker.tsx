'use client';

import { CalendarBlank } from '../icons';
import { useId, useRef, useState, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import {
  formatDateNumeric,
  maskDateInput,
  parseDateNumeric,
  parseIsoDate,
  toIsoDate,
  type DateParts,
  type IsoDate,
} from '../lib/date';
import { deferred, useDeferred } from '../lib/deferred';
import { useTheme, useUiText } from '../provider/context';
import { Calendar } from './Calendar';
import { useField } from './field-context';
import { Icon } from './Icon';

export { Calendar, type CalendarProps } from './Calendar';

// The popover (Radix + floating positioning) loads at the first hover, focus or press of the calendar
// button; the typed field works without it.
const popoverImpl = deferred(() => import('./DatePickerPopover'));

/* ------------------------------------------------------------------------------------------------
 * DatePicker: typed date in the locale's order + themed calendar popover
 * ----------------------------------------------------------------------------------------------*/

export interface DatePickerProps {
  /** ISO date "YYYY-MM-DD", or null when empty. */
  value: IsoDate | null;
  onValueChange: (value: IsoDate | null) => void;
  min?: IsoDate;
  max?: IsoDate;
  isDateDisabled?: (value: IsoDate) => boolean;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  size?: 'md' | 'sm';
  /** Placeholder of the typed date (defaults to the catalog, e.g. "dd/mm/aaaa"). */
  placeholder?: string;
  /** Required when not inside a Field. */
  'aria-label'?: string;
  className?: string;
  /** Optional element after the calendar button. */
  trailing?: ReactNode;
}

/** Date field: type "dd/mm/aaaa" (pt-BR order by default) or pick from the calendar. Value is an ISO date. */
export function DatePicker({
  value,
  onValueChange,
  min,
  max,
  isDateDisabled,
  disabled,
  required,
  name,
  id,
  size = 'md',
  placeholder,
  className,
  trailing,
  ...rest
}: DatePickerProps) {
  const { t, intlLocale } = useUiText();
  const theme = useTheme();
  const field = useField();
  const generated = useId();
  const errorId = `${generated}-err`;
  const [open, setOpen] = useState(false);
  const popover = useDeferred(popoverImpl);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const openCalendar = (next: boolean) => {
    if (next) void popoverImpl.load().catch(() => undefined);
    setOpen(next);
  };
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const parts = value ? parseIsoDate(value) : null;
  const display = draft ?? (parts ? formatDateNumeric(intlLocale, parts) : '');
  const isDisabled = disabled ?? field?.disabled;

  const outOfRange = (candidate: DateParts) =>
    (min !== undefined && toIsoDate(candidate) < min) ||
    (max !== undefined && toIsoDate(candidate) > max) ||
    (isDateDisabled?.(toIsoDate(candidate)) ?? false);

  const describedBy = cx(error ? errorId : undefined, field?.describedBy) || undefined;

  return (
    <div className={cx('af-date', className)}>
      <div
            ref={anchorRef}
            className={cx(
              'af-input',
              `af-input--${size}`,
              isDisabled && 'af-input--disabled',
              (error || field?.invalid) && 'af-input--invalid',
            )}
          >
            <input
              ref={inputRef}
              id={id ?? field?.id}
              name={name}
              className="af-input__control af-date__input"
              inputMode="numeric"
              autoComplete="off"
              placeholder={placeholder ?? t.date.placeholder}
              aria-label={rest['aria-label']}
              aria-describedby={describedBy}
              aria-invalid={error || field?.invalid ? true : undefined}
              required={required ?? field?.required}
              disabled={isDisabled}
              value={display}
              onChange={(event) => {
                const masked = maskDateInput(intlLocale, event.target.value);
                setDraft(masked);
                setError(null);
                if (masked === '') {
                  onValueChange(null);
                  return;
                }
                const parsed = parseDateNumeric(intlLocale, masked);
                if (parsed && !outOfRange(parsed)) onValueChange(toIsoDate(parsed));
              }}
              onBlur={() => {
                if (draft === null) return;
                if (draft === '') {
                  setDraft(null);
                  return;
                }
                const parsed = parseDateNumeric(intlLocale, draft);
                if (!parsed) setError(t.date.invalid);
                else if (outOfRange(parsed)) setError(t.date.outOfRange);
                else setDraft(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' && event.altKey) {
                  event.preventDefault();
                  openCalendar(true);
                }
              }}
            />
            <button
              ref={buttonRef}
              type="button"
              className="af-input__btn"
              aria-label={t.date.openCalendar}
              aria-haspopup="dialog"
              aria-expanded={open}
              data-state={open ? 'open' : 'closed'}
              disabled={isDisabled}
              onPointerEnter={() => void popoverImpl.load().catch(() => undefined)}
              onFocus={() => void popoverImpl.load().catch(() => undefined)}
              onClick={() => openCalendar(!open)}
            >
              <Icon icon={CalendarBlank} size={18} />
            </button>
            {trailing}
      </div>
      {open && popover && (
        <popover.default
          anchorRef={anchorRef}
          buttonRef={buttonRef}
          theme={theme}
          label={t.date.calendar}
          onClose={() => setOpen(false)}
        >
          <Calendar
            value={value}
            min={min}
            max={max}
            isDateDisabled={isDateDisabled}
            onSelect={(iso) => {
              setDraft(null);
              setError(null);
              onValueChange(iso);
              setOpen(false);
              inputRef.current?.focus();
            }}
          />
        </popover.default>
      )}
      {error && (
        <p className="af-field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
