'use client';

import * as Menu from '@radix-ui/react-dropdown-menu';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../lib/cx';
import { SmartLink } from '../lib/SmartLink';
import { useTheme } from '../provider/context';
import type { DropdownMenuProps } from './DropdownMenu';

/** Themed action menu (arrow keys, typeahead, Escape to close). */
/** The Radix implementation of DropdownMenu, loaded after the first load (see DropdownMenu). */
export default function DropdownMenuImpl({
  trigger,
  items,
  align = 'end',
  side = 'bottom',
  open,
  onOpenChange,
  modal = false,
  className,
  initialOpen = false,
  focusTrigger = false,
}: DropdownMenuProps & { initialOpen?: boolean; focusTrigger?: boolean }) {
  const theme = useTheme();
  // Uncontrolled menus start open when the press that loaded this code was meant to open them.
  const [own, setOwn] = useState(initialOpen);
  const isOpen = open ?? own;
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusTrigger && !initialOpen) triggerRef.current?.focus();
    if (initialOpen && open === undefined) onOpenChange?.(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the light trigger is replaced
  }, []);
  return (
    <Menu.Root
      open={isOpen}
      onOpenChange={(next) => {
        setOwn(next);
        onOpenChange?.(next);
      }}
      modal={modal}
    >
      <Menu.Trigger asChild ref={triggerRef}>
        {trigger}
      </Menu.Trigger>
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
