'use client';

import * as ToastPrimitive from '@radix-ui/react-toast';
import { CheckCircle, Info, WarningCircle, X } from '../icons';
import { cx } from '../lib/cx';
import { handOverEscape } from '../lib/escape';
import { useTheme, useUiText } from '../provider/context';
import { Icon } from './Icon';
import type { ToastRecord } from './Toast';

/** The toast region and its toasts (Radix Toast): success and info are polite, errors assertive. */
export default function ToastList({
  toasts,
  duration,
  dismiss,
  remove,
}: {
  toasts: ToastRecord[];
  duration: number;
  dismiss: (id: number) => void;
  remove: (id: number) => void;
}) {
  const { t } = useUiText();
  const theme = useTheme();
  return (
      <ToastPrimitive.Provider swipeDirection="right" duration={duration} label={t.toast.region}>
        {toasts.map((toast) => (
          <ToastPrimitive.Root
            key={toast.id}
            open={toast.open}
            type={toast.tone === 'error' ? 'foreground' : 'background'}
            duration={toast.duration ?? (toast.tone === 'error' ? duration * 2 : duration)}
            onOpenChange={(open) => {
              if (!open) dismiss(toast.id);
            }}
            onEscapeKeyDown={(event) => {
              // Escape belongs to the sheet or modal the user is working in, not to this toast.
              if (handOverEscape(event)) event.preventDefault();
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
  );
}
