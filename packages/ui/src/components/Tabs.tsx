'use client';

import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ReactNode } from 'react';
import { cx } from '../lib/cx';

export interface PillTabItem {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  /** Small count after the label. */
  count?: ReactNode;
  disabled?: boolean;
}

export interface PillTabsProps {
  items: readonly PillTabItem[];
  value?: string;
  defaultValue?: string;
  /** Keep the active tab in the URL (law 11) by controlling `value` from the router. */
  onValueChange?: (value: string) => void;
  /** Accessible name of the tab list. */
  'aria-label': string;
  size?: 'md' | 'sm';
  /** The `PillTabsPanel`s. Omit when the tabs only switch a view rendered elsewhere. */
  children?: ReactNode;
  className?: string;
  /** Automatic (arrow keys select) or manual (Enter/Space select). */
  activationMode?: 'automatic' | 'manual';
}

/** Pill tabs on a soft track (screen 4: Resumo · Anamnese · Sessões…; screen 2 on theatre). */
export function PillTabs({
  items,
  value,
  defaultValue,
  onValueChange,
  size = 'md',
  children,
  className,
  activationMode = 'automatic',
  ...rest
}: PillTabsProps) {
  return (
    <TabsPrimitive.Root
      value={value}
      defaultValue={defaultValue ?? items[0]?.value}
      onValueChange={onValueChange}
      activationMode={activationMode}
      className={cx('af-tabs', className)}
    >
      <TabsPrimitive.List
        aria-label={rest['aria-label']}
        className={cx('af-pilltabs', `af-pilltabs--${size}`)}
      >
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className="af-pilltabs__tab"
          >
            {item.icon && (
              <span className="af-pilltabs__icon" aria-hidden="true">
                {item.icon}
              </span>
            )}
            {item.label}
            {item.count !== undefined && <span className="af-pilltabs__count">{item.count}</span>}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {children}
    </TabsPrimitive.Root>
  );
}

export interface PillTabsPanelProps {
  value: string;
  children: ReactNode;
  className?: string;
  /** Keep the panel mounted while hidden (preserves scroll and form state). */
  forceMount?: boolean;
}

export function PillTabsPanel({ value, children, className, forceMount }: PillTabsPanelProps) {
  return (
    <TabsPrimitive.Content
      value={value}
      forceMount={forceMount ? true : undefined}
      className={cx('af-tabs__panel', className)}
    >
      {children}
    </TabsPrimitive.Content>
  );
}
