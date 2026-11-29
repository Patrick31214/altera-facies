'use client';

import { List } from '@phosphor-icons/react';
import * as Dialog from '@radix-ui/react-dialog';
import { createContext, useContext, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { Slot } from '../lib/Slot';
import { SmartLink } from '../lib/SmartLink';
import { ThemeContext, useTheme, useUiText } from '../provider/context';
import { Icon } from './Icon';

/* ------------------------------------------------------------------------------------------------
 * AppShell
 * ----------------------------------------------------------------------------------------------*/

interface AppShellContextValue {
  navOpen: boolean;
  setNavOpen: (open: boolean) => void;
  /** True inside the mobile navigation drawer. */
  inDrawer: boolean;
}

const AppShellContext = createContext<AppShellContextValue>({
  navOpen: false,
  setNavOpen: () => undefined,
  inDrawer: false,
});

/** Mobile navigation state of the enclosing AppShell. */
export function useAppShell(): AppShellContextValue {
  return useContext(AppShellContext);
}

export interface AppShellProps {
  /** The sidebar (a SideNav). On narrow screens it moves into a drawer opened from the TopBar. */
  sidebar: ReactNode;
  /** Sidebar theme: clinic (light) or theatre (the Founder console). */
  sidebarTheme?: 'clinic' | 'theatre';
  children: ReactNode;
  /** Id of the main region (target of the skip link). */
  mainId?: string;
  className?: string;
}

/** Left sidebar + main area, with a skip link and a mobile navigation drawer. */
export function AppShell({
  sidebar,
  sidebarTheme = 'clinic',
  children,
  mainId = 'af-main',
  className,
}: AppShellProps) {
  const { t } = useUiText();
  const pageTheme = useTheme();
  const [navOpen, setNavOpen] = useState(false);
  const value = useMemo(() => ({ navOpen, setNavOpen, inDrawer: false }), [navOpen]);
  const drawerValue = useMemo(() => ({ navOpen, setNavOpen, inDrawer: true }), [navOpen]);
  return (
    <AppShellContext.Provider value={value}>
      <div className={cx('af-shell', className)}>
        <a className="af-skip" href={`#${mainId}`}>
          {t.common.skipToContent}
        </a>
        <ThemeContext.Provider value={sidebarTheme}>
          <aside className="af-shell__sidebar" data-theme={sidebarTheme}>
            {sidebar}
          </aside>
        </ThemeContext.Provider>
        <main className="af-shell__main" id={mainId} tabIndex={-1}>
          {children}
        </main>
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
              <Dialog.Title className="af-visually-hidden">{t.nav.main}</Dialog.Title>
              <ThemeContext.Provider value={sidebarTheme}>
                <AppShellContext.Provider value={drawerValue}>{sidebar}</AppShellContext.Provider>
              </ThemeContext.Provider>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </AppShellContext.Provider>
  );
}

/* ------------------------------------------------------------------------------------------------
 * SideNav
 * ----------------------------------------------------------------------------------------------*/

export interface SideNavProps {
  /** Top of the sidebar (Wordmark with logo, and e.g. a "FOUNDER" eyebrow). */
  header?: ReactNode;
  /** Bottom of the sidebar (Ajuda, Ajustes, Permissões). */
  footer?: ReactNode;
  /** Accessible name (defaults to "Navegação principal"). */
  'aria-label'?: string;
  children: ReactNode;
  className?: string;
}

export function SideNav({ header, footer, children, className, ...rest }: SideNavProps) {
  const { t } = useUiText();
  return (
    <div className={cx('af-sidenav', className)}>
      {header && <div className="af-sidenav__header">{header}</div>}
      <nav aria-label={rest['aria-label'] ?? t.nav.main} className="af-sidenav__nav">
        {children}
      </nav>
      {footer && <div className="af-sidenav__footer">{footer}</div>}
    </div>
  );
}

export interface SideNavSectionProps {
  /** Small-caps group title ("CRESCIMENTO", "OPERAÇÃO"). */
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function SideNavSection({ title, children, className }: SideNavSectionProps) {
  return (
    <div className={cx('af-sidenav__section', className)}>
      {title && (
        <p className="af-sidenav__section-title" aria-hidden="true">
          {title}
        </p>
      )}
      <ul className="af-sidenav__list" aria-label={typeof title === 'string' ? title : undefined}>
        {children}
      </ul>
    </div>
  );
}

export interface SideNavItemProps {
  icon?: ReactNode;
  label: ReactNode;
  href?: string;
  onClick?: () => void;
  /** Current page: filled ink pill (d3 pill on the dark Founder sidebar). */
  active?: boolean;
  /** Trailing content: a count, a Pill or `<ComingSoon />`. */
  aside?: ReactNode;
  /** Render your own link element (receives the item classes and aria-current). */
  asChild?: boolean;
  children?: ReactElement;
  className?: string;
}

export function SideNavItem({
  icon,
  label,
  href,
  onClick,
  active,
  aside,
  asChild,
  children,
  className,
}: SideNavItemProps) {
  const { inDrawer, setNavOpen } = useAppShell();
  const classes = cx('af-sidenav__item', active && 'af-sidenav__item--active', className);
  const inner = (
    <>
      {icon && (
        <span className="af-sidenav__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="af-sidenav__label">{label}</span>
      {aside && <span className="af-sidenav__aside">{aside}</span>}
    </>
  );
  const close = () => {
    if (inDrawer) setNavOpen(false);
  };
  let element: ReactNode;
  if (asChild && children) {
    element = (
      <Slot className={classes} aria-current={active ? 'page' : undefined} onClick={close}>
        {children}
      </Slot>
    );
  } else if (href) {
    element = (
      <SmartLink href={href} className={classes} aria-current={active ? 'page' : undefined} onClick={close}>
        {inner}
      </SmartLink>
    );
  } else {
    element = (
      <button
        type="button"
        className={classes}
        aria-current={active ? 'page' : undefined}
        onClick={() => {
          onClick?.();
          close();
        }}
      >
        {inner}
      </button>
    );
  }
  return <li className="af-sidenav__li">{element}</li>;
}

/* ------------------------------------------------------------------------------------------------
 * TopBar
 * ----------------------------------------------------------------------------------------------*/

export interface TopBarProps {
  /** Page title (Cardo; wrap emphasis in `<Emph>`). */
  title: ReactNode;
  /** Line under the title ("Domingo, 29 nov · 6 atendimentos · Clínica Aurora"). */
  subtitle?: ReactNode;
  /** Leading element before the title (back button, avatar). */
  leading?: ReactNode;
  /** Search field slot. */
  search?: ReactNode;
  /** Actions slot (buttons, notifications, avatar). */
  actions?: ReactNode;
  /** Content under the title row (CopilotBar, tabs). */
  children?: ReactNode;
  /** Heading level of the title (1 on pages). */
  level?: 1 | 2;
  className?: string;
}

export function TopBar({
  title,
  subtitle,
  leading,
  search,
  actions,
  children,
  level = 1,
  className,
}: TopBarProps) {
  const { t } = useUiText();
  const { navOpen, setNavOpen } = useAppShell();
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <header className={cx('af-topbar', className)}>
      <div className="af-topbar__row">
        <button
          type="button"
          className="af-icon-btn af-icon-btn--ghost af-icon-btn--md af-topbar__menu"
          aria-label={navOpen ? t.common.closeMenu : t.common.openMenu}
          aria-expanded={navOpen}
          onClick={() => setNavOpen(!navOpen)}
        >
          <span className="af-icon-btn__glyph" aria-hidden="true">
            <Icon icon={List} size={20} />
          </span>
        </button>
        {leading && <div className="af-topbar__leading">{leading}</div>}
        <div className="af-topbar__titles">
          <Heading className="af-title af-title--lg af-topbar__title">{title}</Heading>
          {subtitle && <p className="af-topbar__subtitle">{subtitle}</p>}
        </div>
        {(search || actions) && (
          <div className="af-topbar__tools">
            {search && <div className="af-topbar__search">{search}</div>}
            {actions && <div className="af-topbar__actions">{actions}</div>}
          </div>
        )}
      </div>
      {children && <div className="af-topbar__below">{children}</div>}
    </header>
  );
}
