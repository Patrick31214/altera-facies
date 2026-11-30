'use client';

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { translator, type Locale, type TFunction } from '@/i18n';
import { can, canHere, type UiTarget } from './permissions';
import type { Session, TenantSelection } from './session';

interface AppContextValue {
  readonly session: Session | null;
  readonly selection: TenantSelection;
  readonly locale: Locale;
  readonly t: TFunction;
  /** UI hint only; the server enforces every permission. */
  readonly can: (key: string, target?: UiTarget) => boolean;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppContextProvider({
  session,
  selection,
  locale,
  children,
}: {
  session: Session | null;
  selection: TenantSelection;
  locale: Locale;
  children: ReactNode;
}) {
  const t = useMemo(() => translator(locale), [locale]);
  const check = useCallback(
    (key: string, target?: UiTarget) => (target ? can(session, key, target) : canHere(session, key, selection)),
    [session, selection],
  );
  const value = useMemo(() => ({ session, selection, locale, t, can: check }), [session, selection, locale, t, check]);
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppContextProvider');
  return ctx;
}

export function useT(): TFunction {
  return useApp().t;
}
