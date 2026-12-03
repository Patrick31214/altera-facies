'use client';

import type { ReactNode } from 'react';
import { deferred, useDeferred } from '../lib/deferred';

export interface OverlayProps {
  /** Controlled: the app derives it from the URL (every overlay has its own URL — law 11). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Required for accessibility (the dialog's name). */
  title: ReactNode;
  /** Hide the title visually but keep it as the dialog name. */
  hideTitle?: boolean;
  description?: ReactNode;
  /** Small-caps label above the title. */
  eyebrow?: ReactNode;
  /** Content beside the title (status pill, menu). */
  headerAside?: ReactNode;
  /** Sticky footer (actions). */
  footer?: ReactNode;
  children?: ReactNode;
  /**
   * false blocks closing by Escape/outside click (e.g. unsaved changes handled by the app); the close button
   * still calls onOpenChange(false) so the app can confirm.
   */
  dismissible?: boolean;
  /** Override the catalog "Fechar". */
  closeLabel?: string;
  /** Called when focus returns after closing (default: back to the trigger). */
  onCloseAutoFocus?: (event: Event) => void;
  onOpenAutoFocus?: (event: Event) => void;
  className?: string;
}

export interface SheetProps extends OverlayProps {
  /** Panel width: md 480, lg 640, xl 880 (always full width on phones). */
  size?: 'md' | 'lg' | 'xl';
}

export interface ModalProps extends OverlayProps {
  /** sm 400, md 560, lg 760. */
  size?: 'sm' | 'md' | 'lg';
  /** alertdialog for destructive confirmations. */
  role?: 'dialog' | 'alertdialog';
}

// Dialog code (Radix: focus trap, scroll lock, dismissal) stays out of every route's first load. It is
// fetched while the browser is idle, or the moment an overlay opens, and the overlay appears with it.
const impl = deferred(() => import('./OverlayImpl'));
export const loadOverlay = () => impl.load();

/** Right-side panel over the current page; focus is trapped inside and returns where it was on close. */
export function Sheet(props: SheetProps) {
  const loaded = useDeferred(impl);
  if (!loaded) {
    if (props.open) void impl.load().catch(() => undefined);
    return null;
  }
  return <loaded.Sheet {...props} />;
}

/** Centred dialog over the current page. */
export function Modal(props: ModalProps) {
  const loaded = useDeferred(impl);
  if (!loaded) {
    if (props.open) void impl.load().catch(() => undefined);
    return null;
  }
  return <loaded.Modal {...props} />;
}
