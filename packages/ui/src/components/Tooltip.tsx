'use client';

import { cloneElement, useState, type FocusEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react';
import { compose, deferred, useDeferred } from '../lib/deferred';

export interface TooltipProps {
  /** Supplementary text. Never put essential information only in a tooltip. */
  content: ReactNode;
  /** One focusable element (it receives the trigger props). */
  children: ReactElement;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  delayDuration?: number;
}

const impl = deferred(() => import('./TooltipImpl'));

type TriggerProps = {
  onPointerEnter?: (e: PointerEvent) => void;
  onPointerLeave?: (e: PointerEvent) => void;
  onFocus?: (e: FocusEvent) => void;
  onBlur?: (e: FocusEvent) => void;
};

/**
 * Hover/focus tooltip; dismissible with Escape, stays open while hovered (WCAG 1.4.13). The trigger
 * renders at once; the tooltip itself loads when the browser is idle or at the first hover or focus,
 * and opens then if the pointer or the focus is still on the trigger.
 */
export function Tooltip(props: TooltipProps) {
  const loaded = useDeferred(impl);
  const [intent, setIntent] = useState(false);
  if (loaded) {
    const Impl = loaded.default;
    return <Impl {...props} defaultOpen={props.open === undefined && intent ? true : undefined} />;
  }
  const child = props.children as ReactElement<TriggerProps & Record<string, unknown>>;
  const own = child.props;
  const want = (on: boolean) => {
    setIntent(on);
    if (on) void impl.load().catch(() => undefined);
  };
  return cloneElement(child, {
    'data-state': 'closed',
    onPointerEnter: compose(own.onPointerEnter, () => want(true)),
    onPointerLeave: compose(own.onPointerLeave, () => want(false)),
    onFocus: compose(own.onFocus, () => want(true)),
    onBlur: compose(own.onBlur, () => want(false)),
  });
}
