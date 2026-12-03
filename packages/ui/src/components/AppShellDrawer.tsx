'use client';

import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { ThemeContext } from '../provider/context';
import { AppShellContext, type AppShellContextValue } from './AppShell';

/** The mobile navigation drawer of AppShell (Radix Dialog), loaded after the first load. */
export default function AppShellDrawer({
  open,
  onOpenChange,
  pageTheme,
  sidebarTheme,
  title,
  value,
  children: sidebar,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pageTheme: string | undefined;
  sidebarTheme: 'clinic' | 'theatre';
  title: string;
  value: AppShellContextValue;
  children: ReactNode;
}) {
  const navOpen = open;
  const setNavOpen = onOpenChange;
  const drawerValue = value;
  return (
        <Dialog.Root open={navOpen} onOpenChange={setNavOpen}>
          <Dialog.Portal>
            <Dialog.Overlay
              className="af-overlay__backdrop af-shell__drawer-backdrop"
              data-theme={pageTheme}
            />
            <Dialog.Content
              className="af-shell__drawer"
              data-theme={sidebarTheme}
              aria-describedby={undefined}
            >
              <Dialog.Title className="af-visually-hidden">{title}</Dialog.Title>
              <ThemeContext.Provider value={sidebarTheme}>
                <AppShellContext.Provider value={drawerValue}>{sidebar}</AppShellContext.Provider>
              </ThemeContext.Provider>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
  );
}
