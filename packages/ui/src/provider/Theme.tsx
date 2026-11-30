'use client';

import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from '../lib/cx';
import type { ThemeName } from '../tokens';
import { ThemeContext } from './context';

export interface ThemeProps extends HTMLAttributes<HTMLDivElement> {
  theme: ThemeName;
  /**
   * `surface` paints the theme background and text colour (a dark theatre region inside a light page);
   * `contents` only switches the variables without adding a box (display: contents).
   */
  mode?: 'surface' | 'contents';
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

/** Switches the Nacre theme for a region. Overlays opened inside it (selects, menus, dialogs) follow it. */
export function Theme({ theme, mode = 'surface', className, children, ...rest }: ThemeProps) {
  return (
    <ThemeContext.Provider value={theme}>
      <div
        {...rest}
        data-theme={theme}
        className={cx(mode === 'contents' ? 'af-theme-contents' : 'af-theme-surface', className)}
      >
        {children}
      </div>
    </ThemeContext.Provider>
  );
}
