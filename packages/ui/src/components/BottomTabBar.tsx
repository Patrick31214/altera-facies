'use client';

import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { SmartLink } from '../lib/SmartLink';
import { useUiText } from '../provider/context';

export interface BottomTab {
  value: string;
  label: string;
  icon: ReactNode;
  /** Icon for the active state (e.g. the fill weight). Defaults to `icon`. */
  activeIcon?: ReactNode;
  href?: string;
  /** Unread count or `true` for a dot. Include it in `badgeLabel` for screen readers. */
  badge?: number | boolean;
  /** Spoken badge ("3 novas"). */
  badgeLabel?: string;
}

export interface BottomTabBarProps {
  items: readonly BottomTab[];
  value: string;
  /** Called for tabs without `href`. */
  onValueChange?: (value: string) => void;
  'aria-label'?: string;
  className?: string;
}

/** Phone bottom tab bar (screen 11: Início · Meu plano · Passaporte · Mensagens), safe-area aware. */
export function BottomTabBar({ items, value, onValueChange, className, ...rest }: BottomTabBarProps) {
  const { t } = useUiText();
  return (
    <nav className={cx('af-tabbar', className)} aria-label={rest['aria-label'] ?? t.nav.tabs}>
      <ul className="af-tabbar__list">
        {items.map((item) => {
          const active = item.value === value;
          const inner = (
            <>
              <span className="af-tabbar__icon" aria-hidden="true">
                {active ? (item.activeIcon ?? item.icon) : item.icon}
                {item.badge !== undefined && item.badge !== false && item.badge !== 0 && (
                  <span className={cx('af-tabbar__badge', item.badge === true && 'af-tabbar__badge--dot')}>
                    {item.badge === true ? null : item.badge}
                  </span>
                )}
              </span>
              <span className="af-tabbar__label">{item.label}</span>
              {item.badgeLabel && <span className="af-visually-hidden">, {item.badgeLabel}</span>}
            </>
          );
          return (
            <li key={item.value}>
              {item.href ? (
                <SmartLink
                  href={item.href}
                  className={cx('af-tabbar__item', active && 'af-tabbar__item--active')}
                  aria-current={active ? 'page' : undefined}
                >
                  {inner}
                </SmartLink>
              ) : (
                <button
                  type="button"
                  className={cx('af-tabbar__item', active && 'af-tabbar__item--active')}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onValueChange?.(item.value)}
                >
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
