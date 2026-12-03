'use client';

import { createContext, useContext, useId, type ReactNode } from 'react';
import { useControllable } from '../lib/controllable';
import { cx } from '../lib/cx';
import { ROVING_ATTR, ROVING_GROUP_ATTR, rovingKeyDown } from '../lib/roving';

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

interface TabsContextValue {
  value: string;
  baseId: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);

const tabId = (base: string, value: string) => `${base}-tab-${value}`;
const panelId = (base: string, value: string) => `${base}-panel-${value}`;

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
  const baseId = useId();
  const [current, setCurrent] = useControllable(value, defaultValue ?? items[0]?.value ?? '', onValueChange);
  const select = (next: string) => {
    if (next !== current) setCurrent(next);
  };
  const enabled = items.filter((i) => !i.disabled);
  const tabStop = enabled.some((i) => i.value === current) ? current : enabled[0]?.value;
  return (
    <TabsContext.Provider value={{ value: current, baseId }}>
      <div className={cx('af-tabs', className)}>
        <div
          role="tablist"
          aria-orientation="horizontal"
          aria-label={rest['aria-label']}
          className={cx('af-pilltabs', `af-pilltabs--${size}`)}
          {...{ [ROVING_GROUP_ATTR]: '' }}
        >
          {items.map((item) => {
            const active = item.value === current;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                id={tabId(baseId, item.value)}
                aria-selected={active}
                aria-controls={children ? panelId(baseId, item.value) : undefined}
                data-state={active ? 'active' : 'inactive'}
                data-disabled={item.disabled ? '' : undefined}
                data-value={item.value}
                {...{ [ROVING_ATTR]: '' }}
                disabled={item.disabled}
                tabIndex={item.value === tabStop ? 0 : -1}
                className="af-pilltabs__tab"
                onKeyDown={(event) => {
                  const next = rovingKeyDown(event, { vertical: false })?.dataset.value;
                  if (next !== undefined && activationMode === 'automatic') select(next);
                }}
                onMouseDown={(event) => {
                  // Like native tabs: a press selects at once (no wait for the click).
                  if (event.button === 0 && !event.ctrlKey && !item.disabled) select(item.value);
                }}
                onClick={() => select(item.value)}
              >
                {item.icon && (
                  <span className="af-pilltabs__icon" aria-hidden="true">
                    {item.icon}
                  </span>
                )}
                {item.label}
                {item.count !== undefined && <span className="af-pilltabs__count">{item.count}</span>}
              </button>
            );
          })}
        </div>
        {children}
      </div>
    </TabsContext.Provider>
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
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error('PillTabsPanel must be used inside <PillTabs>.');
  const active = ctx.value === value;
  if (!active && !forceMount) return null;
  return (
    <div
      role="tabpanel"
      id={panelId(ctx.baseId, value)}
      aria-labelledby={tabId(ctx.baseId, value)}
      data-state={active ? 'active' : 'inactive'}
      hidden={!active}
      className={cx('af-tabs__panel', className)}
    >
      {children}
    </div>
  );
}
