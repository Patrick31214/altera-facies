'use client';

import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ReactElement, ReactNode } from 'react';
import { useTheme } from '../provider/context';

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

/** Hover/focus tooltip; dismissible with Escape, stays open while hovered (WCAG 1.4.13). */
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  open,
  onOpenChange,
  delayDuration,
}: TooltipProps) {
  const theme = useTheme();
  return (
    // Each tooltip carries its own provider, so pages without tooltips never load them (first-load budget).
    <TooltipPrimitive.Provider delayDuration={350} skipDelayDuration={200}>
    <TooltipPrimitive.Root open={open} onOpenChange={onOpenChange} delayDuration={delayDuration}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className="af-tooltip"
          data-theme={theme}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
