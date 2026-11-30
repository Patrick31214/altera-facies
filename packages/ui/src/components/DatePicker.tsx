'use client';

import {
  CalendarBlank,
  CaretDoubleLeft,
  CaretDoubleRight,
  CaretLeft,
  CaretRight,
} from '@phosphor-icons/react';
import * as Popover from '@radix-ui/react-popover';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import {
  addDays,
  addMonths,
  compareDates,
  firstDayOfWeek,
  formatDateLong,
  formatDateNumeric,
  formatMonthYear,
  maskDateInput,
  monthGrid,
  parseDateNumeric,
  parseIsoDate,
  sameDay,
  todayParts,
  toIsoDate,
  weekday,
  weekdayNames,
  type DateParts,
  type IsoDate,
} from '../lib/date';
import { useTheme, useUiContext, useUiText } from '../provider/context';
import { useField } from './Field';
import { Icon } from './Icon';

/* ------------------------------------------------------------------------------------------------
 * Calendar (month grid, WAI-ARIA date picker dialog pattern)
 * ----------------------------------------------------------------------------------------------*/

export interface CalendarProps {
  /** Selected ISO date ("YYYY-MM-DD"). */
  value: IsoDate | null;
  onSelect: (value: IsoDate) => void;
  min?: IsoDate;
  max?: IsoDate;
  /** Extra rule for unavailable days (e.g. clinic closed). */
  isDateDisabled?: (value: IsoDate) => boolean;
  /** Move focus to the selected (or today's) day when mounted. */
  initialFocus?: boolean;
  className?: string;
}

/**
 * Keyboard: arrows move by day/week, Home/End go to the start/end of the week, PageUp/PageDown change month
 * (with Shift: year), Enter/Space select.
 */
export function Calendar({
  value,
  onSelect,
  min,
  max,
  isDateDisabled,
  initialFocus,
  className,
}: CalendarProps) {
  const { t, intlLocale } = useUiText();
  const { timeZone } = useUiContext();
  const headingId = useId();
  const [today] = useState(() => todayParts(timeZone));
  const selected = value ? parseIsoDate(value) : null;
  const [focused, setFocused] = useState<DateParts>(() => selected ?? today);
  const [view, setView] = useState<{ year: number; month: number }>(() => ({
    year: (selected ?? today).year,
    month: (selected ?? today).month,
  }));
  const [focusRequest, setFocusRequest] = useState(initialFocus ? 1 : 0);
  const gridRef = useRef<HTMLDivElement | null>(null);

  const minParts = min ? parseIsoDate(min) : null;
  const maxParts = max ? parseIsoDate(max) : null;
  const weekStartsOn = firstDayOfWeek(intlLocale);
  const weeks = monthGrid(view.year, view.month, weekStartsOn);
  const shortNames = weekdayNames(intlLocale, weekStartsOn, 'short');
  const longNames = weekdayNames(intlLocale, weekStartsOn, 'long');

  const isDisabled = (day: DateParts) =>
    (minParts !== null && compareDates(day, minParts) < 0) ||
    (maxParts !== null && compareDates(day, maxParts) > 0) ||
    (isDateDisabled?.(toIsoDate(day)) ?? false);

  useEffect(() => {
    if (focusRequest === 0) return;
    const button = gridRef.current?.querySelector<HTMLButtonElement>('button[data-focus-target="true"]');
    button?.focus();
  }, [focusRequest]);

  const moveFocus = (next: DateParts) => {
    setFocused(next);
    setView({ year: next.year, month: next.month });
    setFocusRequest((n) => n + 1);
  };

  const changeMonth = (delta: number) => {
    const target = addMonths(focused, delta);
    setView({ year: target.year, month: target.month });
    setFocused(target);
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const offset = (weekday(focused) - weekStartsOn + 7) % 7;
    let next: DateParts | null = null;
    switch (event.key) {
      case 'ArrowLeft':
        next = addDays(focused, -1);
        break;
      case 'ArrowRight':
        next = addDays(focused, 1);
        break;
      case 'ArrowUp':
        next = addDays(focused, -7);
        break;
      case 'ArrowDown':
        next = addDays(focused, 7);
        break;
      case 'Home':
        next = addDays(focused, -offset);
        break;
      case 'End':
        next = addDays(focused, 6 - offset);
        break;
      case 'PageUp':
        next = addMonths(focused, event.shiftKey ? -12 : -1);
        break;
      case 'PageDown':
        next = addMonths(focused, event.shiftKey ? 12 : 1);
        break;
      default:
        return;
    }
    event.preventDefault();
    moveFocus(next);
  };

  const select = (day: DateParts) => {
    if (isDisabled(day)) return;
    setFocused(day);
    onSelect(toIsoDate(day));
  };

  return (
    <div className={cx('af-calendar', className)}>
      <div className="af-calendar__header">
        <button
          type="button"
          className="af-calendar__nav"
          aria-label={t.date.previousYear}
          onClick={() => changeMonth(-12)}
        >
          <Icon icon={CaretDoubleLeft} size={16} />
        </button>
        <button
          type="button"
          className="af-calendar__nav"
          aria-label={t.date.previousMonth}
          onClick={() => changeMonth(-1)}
        >
          <Icon icon={CaretLeft} size={16} />
        </button>
        <h2 className="af-calendar__title" id={headingId} aria-live="polite">
          {formatMonthYear(intlLocale, view.year, view.month)}
        </h2>
        <button
          type="button"
          className="af-calendar__nav"
          aria-label={t.date.nextMonth}
          onClick={() => changeMonth(1)}
        >
          <Icon icon={CaretRight} size={16} />
        </button>
        <button
          type="button"
          className="af-calendar__nav"
          aria-label={t.date.nextYear}
          onClick={() => changeMonth(12)}
        >
          <Icon icon={CaretDoubleRight} size={16} />
        </button>
      </div>
      <div
        role="grid"
        tabIndex={-1}
        aria-labelledby={headingId}
        className="af-calendar__grid"
        ref={gridRef}
        onKeyDown={onGridKeyDown}
      >
        <div role="row" className="af-calendar__row">
          {shortNames.map((name, i) => (
            <span
              role="columnheader"
              key={longNames[i] ?? name}
              aria-label={longNames[i]}
              className="af-calendar__weekday"
            >
              {name.replace('.', '').slice(0, 3)}
            </span>
          ))}
        </div>
        {weeks.map((week) => (
          <div role="row" className="af-calendar__row" key={toIsoDate(week[0] ?? today)}>
            {week.map((day) => {
              const iso = toIsoDate(day);
              const outside = day.month !== view.month;
              const disabled = isDisabled(day);
              const isSelected = sameDay(day, selected);
              const isFocusTarget = sameDay(day, focused);
              return (
                <div role="gridcell" key={iso} aria-selected={isSelected} className="af-calendar__cell">
                  <button
                    type="button"
                    tabIndex={isFocusTarget ? 0 : -1}
                    data-focus-target={isFocusTarget ? 'true' : undefined}
                    aria-label={formatDateLong(intlLocale, day)}
                    aria-current={sameDay(day, today) ? 'date' : undefined}
                    aria-disabled={disabled || undefined}
                    onFocus={() => {
                      if (!isFocusTarget) setFocused(day);
                    }}
                    onClick={() => select(day)}
                    className={cx(
                      'af-calendar__day',
                      outside && 'af-calendar__day--outside',
                      isSelected && 'af-calendar__day--selected',
                      sameDay(day, today) && 'af-calendar__day--today',
                      disabled && 'af-calendar__day--disabled',
                    )}
                  >
                    {day.day}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="af-calendar__footer">
        <button
          type="button"
          className="af-calendar__today"
          disabled={isDisabled(today)}
          onClick={() => {
            moveFocus(today);
            select(today);
          }}
        >
          {t.date.today}
        </button>
      </div>
    </div>
  );
}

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
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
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
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Anchor asChild>
          <div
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
                  setOpen(true);
                }
              }}
            />
            <Popover.Trigger asChild>
              <button
                type="button"
                className="af-input__btn"
                aria-label={t.date.openCalendar}
                aria-haspopup="dialog"
                disabled={isDisabled}
              >
                <Icon icon={CalendarBlank} size={18} />
              </button>
            </Popover.Trigger>
            {trailing}
          </div>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            ref={contentRef}
            data-theme={theme}
            className="af-popover af-date__popover"
            align="start"
            sideOffset={6}
            collisionPadding={12}
            aria-label={t.date.calendar}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              contentRef.current
                ?.querySelector<HTMLButtonElement>('button[data-focus-target="true"]')
                ?.focus();
            }}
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
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {error && (
        <p className="af-field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
