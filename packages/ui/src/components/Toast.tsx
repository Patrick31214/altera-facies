'use client';

import { CheckCircle, Info, WarningCircle, X } from '@phosphor-icons/react';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useTheme, useUiText } from '../provider/context';
import { Icon } from './Icon';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastAction {
  label: string;
  /** Spoken alternative telling how to reach the action without the toast (Radix requirement). */
  altText: string;
  onClick: () => void;
}

export interface ToastOptions {
  /** Second line under the message. */
  description?: string;
  /** ms before it hides (errors stay longer by default). */
  duration?: number;
  action?: ToastAction;
}

interface ToastRecord extends ToastOptions {
  id: number;
  tone: ToastTone;
  message: string;
  open: boolean;
}

export interface ToastApi {
  /** The standard save confirmation: with no message it shows "Alterações salvas". */
  success: (message?: string, options?: ToastOptions) => number;
  /** With no message it shows the catalog's generic error. */
  error: (message?: string, options?: ToastOptions) => number;
  info: (message: string, options?: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

/** Shows toasts. Must be used under `NacreProvider` (or `ToastProvider`). */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast() must be used inside <NacreProvider> (or <ToastProvider>).');
  return api;
}

const MAX_VISIBLE = 4;

export interface ToastProviderProps {
  children: ReactNode;
  /** Default duration in ms (success/info). Errors use twice this. */
  duration?: number;
}

/** Toast system (included in NacreProvider). Success and info are polite; errors are assertive. */
export function ToastProvider({ children, duration = 4000 }: ToastProviderProps) {
  const { t } = useUiText();
  const theme = useTheme();
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const nextId = useRef(1);

  const push = useCallback((tone: ToastTone, message: string, options: ToastOptions = {}) => {
    const id = nextId.current;
    nextId.current += 1;
    setToasts((list) => [...list.slice(-(MAX_VISIBLE - 1)), { id, tone, message, open: true, ...options }]);
    return id;
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.map((toast) => (toast.id === id ? { ...toast, open: false } : toast)));
  }, []);

  const remove = useCallback((id: number) => {
    setToasts((list) => list.filter((toast) => toast.id !== id));
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      success: (message, options) => push('success', message ?? t.common.saved, options),
      error: (message, options) => push('error', message ?? t.toast.errorDefault, options),
      info: (message, options) => push('info', message, options),
      dismiss,
    }),
    [push, dismiss, t.common.saved, t.toast.errorDefault],
  );

  return (
    <ToastContext.Provider value={api}>
      <ToastPrimitive.Provider swipeDirection="right" duration={duration} label={t.toast.region}>
        {children}
        {toasts.map((toast) => (
          <ToastPrimitive.Root
            key={toast.id}
            open={toast.open}
            type={toast.tone === 'error' ? 'foreground' : 'background'}
            duration={toast.duration ?? (toast.tone === 'error' ? duration * 2 : duration)}
            onOpenChange={(open) => {
              if (!open) dismiss(toast.id);
            }}
            onAnimationEnd={() => {
              if (!toast.open) remove(toast.id);
            }}
            className={cx('af-toast', `af-toast--${toast.tone}`)}
            data-theme={theme}
          >
            <span className="af-toast__icon" aria-hidden="true">
              <Icon
                icon={toast.tone === 'success' ? CheckCircle : toast.tone === 'error' ? WarningCircle : Info}
                size={20}
              />
            </span>
            <div className="af-toast__body">
              <ToastPrimitive.Title className="af-toast__title">{toast.message}</ToastPrimitive.Title>
              {toast.description && (
                <ToastPrimitive.Description className="af-toast__desc">
                  {toast.description}
                </ToastPrimitive.Description>
              )}
            </div>
            {toast.action && (
              <ToastPrimitive.Action asChild altText={toast.action.altText}>
                <button type="button" className="af-toast__action" onClick={toast.action.onClick}>
                  {toast.action.label}
                </button>
              </ToastPrimitive.Action>
            )}
            <ToastPrimitive.Close className="af-toast__close" aria-label={t.toast.close}>
              <Icon icon={X} size={16} />
            </ToastPrimitive.Close>
          </ToastPrimitive.Root>
        ))}
        <ToastPrimitive.Viewport className="af-toast-viewport" data-theme={theme} />
      </ToastPrimitive.Provider>
    </ToastContext.Provider>
  );
}
