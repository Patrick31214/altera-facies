'use client';

import * as Menu from '@radix-ui/react-dropdown-menu';
import type { ReactElement, ReactNode } from 'react';
import { cx } from '../lib/cx';
import { SmartLink } from '../lib/SmartLink';
import { useTheme } from '../provider/context';

export type DropdownMenuEntry =
  | {
      type?: 'item';
      key: string;
      label: ReactNode;
      icon?: ReactNode;
      /** Keyboard shortcut hint ("⌘D"). */
      shortcut?: string;
      /** Run an action… */
      onSelect?: () => void;
      /** …or go somewhere. */
      href?: string;
      tone?: 'default' | 'danger';
      disabled?: boolean;
    }
  | { type: 'separator'; key: string }
  | { type: 'label'; key: string; label: ReactNode };

export interface DropdownMenuProps {
  /** The trigger: one focusable element (e.g. an IconButton with aria-label). */
  trigger: ReactElement;
  items: readonly DropdownMenuEntry[];
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Non-modal menus leave the page scrollable. */
  modal?: boolean;
  className?: string;
}

/** Themed action menu (arrow keys, typeahead, Escape to close). */
export function DropdownMenu({
  trigger,
  items,
  align = 'end',
  side = 'bottom',
  open,
  onOpenChange,
  modal = false,
  className,
}: DropdownMenuProps) {
  const theme = useTheme();
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align={align}
          side={side}
          sideOffset={6}
          collisionPadding={12}
          className={cx('af-menu', className)}
          data-theme={theme}
        >
          {items.map((entry) => {
            if (entry.type === 'separator')
              return <Menu.Separator key={entry.key} className="af-menu__sep" />;
            if (entry.type === 'label')
              return (
                <Menu.Label key={entry.key} className="af-menu__label">
                  {entry.label}
                </Menu.Label>
              );
            const inner = (
              <>
                {entry.icon && (
                  <span className="af-menu__icon" aria-hidden="true">
                    {entry.icon}
                  </span>
                )}
                <span className="af-menu__text">{entry.label}</span>
                {entry.shortcut && <span className="af-menu__shortcut">{entry.shortcut}</span>}
              </>
            );
            const itemClass = cx('af-menu__item', entry.tone === 'danger' && 'af-menu__item--danger');
            if (entry.href) {
              return (
                <Menu.Item
                  key={entry.key}
                  asChild
                  disabled={entry.disabled}
                  onSelect={entry.onSelect}
                  className={itemClass}
                >
                  <SmartLink href={entry.href}>{inner}</SmartLink>
                </Menu.Item>
              );
            }
            return (
              <Menu.Item
                key={entry.key}
                disabled={entry.disabled}
                onSelect={entry.onSelect}
                className={itemClass}
              >
                {inner}
              </Menu.Item>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
