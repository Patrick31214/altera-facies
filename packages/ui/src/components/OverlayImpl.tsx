'use client';

import { X } from '../icons';
import * as Dialog from '@radix-ui/react-dialog';
import { useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ESCAPE_CLOSES_ATTR, wasEscapeHandedOver } from '../lib/escape';
import { cx } from '../lib/cx';
import { useTheme, useUiText } from '../provider/context';
import { Icon } from './Icon';
import type { ModalProps, OverlayProps, SheetProps } from './Overlay';

/* The Radix implementations of Sheet and Modal, loaded after the first load (see Overlay.tsx). */

function OverlayHeader({
  title,
  hideTitle,
  description,
  eyebrow,
  headerAside,
  closeLabel,
}: Pick<OverlayProps, 'title' | 'hideTitle' | 'description' | 'eyebrow' | 'headerAside' | 'closeLabel'>) {
  const { t } = useUiText();
  return (
    <header className={cx('af-overlay__header', hideTitle && 'af-overlay__header--bare')}>
      <div className={cx('af-overlay__titles', hideTitle && 'af-visually-hidden')}>
        {eyebrow && <span className="af-eyebrow">{eyebrow}</span>}
        <Dialog.Title className="af-overlay__title">{title}</Dialog.Title>
        {description && <Dialog.Description className="af-overlay__desc">{description}</Dialog.Description>}
      </div>
      <div className="af-overlay__header-aside">
        {headerAside}
        <Dialog.Close
          className="af-icon-btn af-icon-btn--ghost af-icon-btn--md"
          aria-label={closeLabel ?? t.common.close}
        >
          <span className="af-icon-btn__glyph" aria-hidden="true">
            <Icon icon={X} size={18} />
          </span>
        </Dialog.Close>
      </div>
    </header>
  );
}

/**
 * Returns focus exactly where the user was when the overlay opened (law 11), without scrolling the page.
 * Overlays are opened from the URL rather than a Radix Trigger, so Radix itself has no trigger to refocus.
 */
function useReturnFocus(onOpenAutoFocus?: (event: Event) => void, onCloseAutoFocus?: (event: Event) => void) {
  const returnTo = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      const active = document.activeElement;
      returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const target = returnTo.current;
      returnTo.current = null;
      if (target?.isConnected) {
        event.preventDefault();
        target.focus({ preventScroll: true });
      }
    },
  };
}

function useDismissHandlers(dismissible: boolean, onOpenChange: (open: boolean) => void) {
  return dismissible
    ? {
        [ESCAPE_CLOSES_ATTR]: '',
        /* A toast above this overlay handed the Escape key over (see lib/escape.ts): close, unless
           the key came from a nested overlay, which is portalled outside this content. */
        onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
          if (!wasEscapeHandedOver(event.nativeEvent)) return;
          if (!event.currentTarget.contains(event.target as Node)) return;
          event.stopPropagation();
          onOpenChange(false);
        },
      }
    : {
        onEscapeKeyDown: (event: Event) => event.preventDefault(),
        onPointerDownOutside: (event: Event) => event.preventDefault(),
        onInteractOutside: (event: Event) => event.preventDefault(),
      };
}

/** Right-side panel over the current page; focus is trapped inside and returns where it was on close. */
export function Sheet({
  open,
  onOpenChange,
  title,
  hideTitle,
  description,
  eyebrow,
  headerAside,
  footer,
  children,
  dismissible = true,
  closeLabel,
  onCloseAutoFocus,
  onOpenAutoFocus,
  size = 'md',
  className,
}: SheetProps) {
  const theme = useTheme();
  const dismiss = useDismissHandlers(dismissible, onOpenChange);
  const focus = useReturnFocus(onOpenAutoFocus, onCloseAutoFocus);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="af-overlay__backdrop" data-theme={theme} />
        <Dialog.Content
          {...dismiss}
          {...focus}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cx('af-sheet', `af-sheet--${size}`, className)}
          data-theme={theme}
        >
          <OverlayHeader {...{ title, hideTitle, description, eyebrow, headerAside, closeLabel }} />
          <div className="af-overlay__body">{children}</div>
          {footer && <footer className="af-overlay__footer">{footer}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Centred dialog over the current page. */
export function Modal({
  open,
  onOpenChange,
  title,
  hideTitle,
  description,
  eyebrow,
  headerAside,
  footer,
  children,
  dismissible = true,
  closeLabel,
  onCloseAutoFocus,
  onOpenAutoFocus,
  size = 'md',
  role = 'dialog',
  className,
}: ModalProps) {
  const theme = useTheme();
  const dismiss = useDismissHandlers(dismissible && role !== 'alertdialog', onOpenChange);
  const focus = useReturnFocus(onOpenAutoFocus, onCloseAutoFocus);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="af-overlay__backdrop af-overlay__backdrop--center" data-theme={theme}>
          <Dialog.Content
            {...dismiss}
            role={role}
            {...(description ? {} : { 'aria-describedby': undefined })}
            {...focus}
            className={cx('af-modal', `af-modal--${size}`, className)}
            data-theme={theme}
          >
            <OverlayHeader {...{ title, hideTitle, description, eyebrow, headerAside, closeLabel }} />
            <div className="af-overlay__body">{children}</div>
            {footer && <footer className="af-overlay__footer">{footer}</footer>}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
