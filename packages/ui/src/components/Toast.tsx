'use client';

import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useUiText } from '../provider/context';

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

export interface ToastRecord extends ToastOptions {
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

// The toast region (Radix Toast) is loaded after the page is interactive, so it never weighs on the
// first load of a route; it is fetched while the browser is idle, well before anyone saves anything.
const loadList = () => import('./ToastList');
const ToastList = lazy(loadList);

export interface ToastProviderProps {
  children: ReactNode;
  /** Default duration in ms (success/info). Errors use twice this. */
  duration?: number;
}

/** Toast system (included in NacreProvider). Success and info are polite; errors are assertive. */
export function ToastProvider({ children, duration = 4000 }: ToastProviderProps) {
  const { t } = useUiText();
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

  // Mount the region once the browser is idle (or at the first toast, whichever comes first).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const w = globalThis as typeof globalThis & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => setReady(true));
      return () => w.cancelIdleCallback?.(id);
    }
    const id = setTimeout(() => setReady(true), 200);
    return () => clearTimeout(id);
  }, []);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {(ready || toasts.length > 0) && (
        <Suspense fallback={null}>
          <ToastList toasts={toasts} duration={duration} dismiss={dismiss} remove={remove} />
        </Suspense>
      )}
    </ToastContext.Provider>
  );
}
