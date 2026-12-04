'use client';

import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { useTheme } from '../provider/context';
import type { TooltipProps } from './Tooltip';

/** The Radix tooltip (loaded on demand by Tooltip). */
export default function TooltipImpl({
  content,
  children,
  side = 'top',
  align = 'center',
  open,
  onOpenChange,
  delayDuration,
  defaultOpen,
}: TooltipProps & { defaultOpen?: boolean }) {
  const theme = useTheme();
  return (
    // Each tooltip carries its own provider, so pages without tooltips never load them (first-load budget).
    <TooltipPrimitive.Provider delayDuration={350} skipDelayDuration={200}>
    <TooltipPrimitive.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange} delayDuration={delayDuration}>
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
