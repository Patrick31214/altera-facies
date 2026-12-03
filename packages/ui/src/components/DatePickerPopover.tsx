'use client';

import * as Popover from '@radix-ui/react-popover';
import { useRef, type RefObject } from 'react';
import type { IsoDate } from '../lib/date';
import { Calendar, type CalendarProps } from './Calendar';

export interface DatePickerPopoverProps extends Pick<CalendarProps, 'min' | 'max' | 'isDateDisabled'> {
  anchorRef: RefObject<HTMLDivElement | null>;
  /** The calendar button: pressing it while open closes the popover (it is not "outside"). */
  buttonRef: RefObject<HTMLButtonElement | null>;
  theme: string | undefined;
  label: string;
  onClose: () => void;
  value: IsoDate | null;
  onSelect: (value: IsoDate) => void;
}

/** The calendar popover of DatePicker, positioned on the date field (loaded on demand). */
export default function DatePickerPopover({ anchorRef, buttonRef, theme, label, onClose, ...calendar }: DatePickerPopoverProps) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  return (
    <Popover.Root open onOpenChange={(next) => !next && onClose()}>
      <Popover.Anchor virtualRef={anchorRef} />
      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          role="dialog"
          data-theme={theme}
          className="af-popover af-date__popover"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={label}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            contentRef.current?.querySelector<HTMLButtonElement>('button[data-focus-target="true"]')?.focus();
          }}
          onCloseAutoFocus={(event) => {
            // Escape returns to the calendar button (a chosen day moves focus to the typed field itself).
            event.preventDefault();
            if (contentRef.current?.contains(document.activeElement) || document.activeElement === document.body) buttonRef.current?.focus();
          }}
          onInteractOutside={(event) => {
            if (buttonRef.current?.contains(event.target as Node)) event.preventDefault();
          }}
        >
          <Calendar {...calendar} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
