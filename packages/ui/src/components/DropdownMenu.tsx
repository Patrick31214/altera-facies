'use client';

import { cloneElement, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react';
import { compose, deferred, useDeferred } from '../lib/deferred';

export type DropdownMenuEntry =
  | {
      type?: 'item';
      key: string;
      label: ReactNode;
      icon?: ReactNode;
      /** Keyboard shortcut hint ("⌘D"). */
      shortcut?: string;
      /** Run an action… */
      onSelect?: () => void;
      /** …or go somewhere. */
      href?: string;
      tone?: 'default' | 'danger';
      disabled?: boolean;
    }
  | { type: 'separator'; key: string }
  | { type: 'label'; key: string; label: ReactNode };

export interface DropdownMenuProps {
  /** The trigger: one focusable element (e.g. an IconButton with aria-label). */
  trigger: ReactElement;
  items: readonly DropdownMenuEntry[];
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Non-modal menus leave the page scrollable. */
  modal?: boolean;
  className?: string;
}

const impl = deferred(() => import('./DropdownMenuImpl'));

type TriggerProps = {
  onPointerEnter?: (e: PointerEvent) => void;
  onPointerDown?: (e: PointerEvent) => void;
  onFocus?: (e: FocusEvent) => void;
  onBlur?: (e: FocusEvent) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
};

/**
 * Themed action menu (arrow keys, typeahead, Escape to close). The trigger renders at once; the menu
 * itself (Radix) loads when the browser is idle or at the first hover, focus or press, and a press
 * made before it arrived opens the menu as soon as it does.
 */
export function DropdownMenu(props: DropdownMenuProps) {
  const loaded = useDeferred(impl);
  const [pending, setPending] = useState(false);
  const [focused, setFocused] = useState(false);
  if (loaded) {
    const Impl = loaded.default;
    return <Impl {...props} initialOpen={pending} focusTrigger={focused} />;
  }
  const trigger = props.trigger as ReactElement<TriggerProps & Record<string, unknown>>;
  const own = trigger.props;
  const openSoon = () => {
    setPending(true);
    void impl.load();
  };
  return cloneElement(trigger, {
    'aria-haspopup': 'menu',
    'aria-expanded': false,
    'data-state': 'closed',
    onPointerEnter: compose(own.onPointerEnter, () => void impl.load().catch(() => undefined)),
    onFocus: compose(own.onFocus, () => {
      setFocused(true);
      void impl.load().catch(() => undefined);
    }),
    onBlur: compose(own.onBlur, () => {
      setFocused(false);
    }),
    onPointerDown: compose(own.onPointerDown, (e: PointerEvent) => {
      if (e.button === 0 && !e.ctrlKey) openSoon();
    }),
    onKeyDown: compose(own.onKeyDown, (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        openSoon();
      }
    }),
  });
}
