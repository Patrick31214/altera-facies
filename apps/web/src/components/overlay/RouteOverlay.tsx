'use client';

import { Modal, Sheet, useToast } from '@af/ui';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/lib/app-context';

/**
 * Overlay navigation (law 11): every item opens over the page you are on, with its own URL.
 *
 * - `mode="intercepted"`: rendered by an intercepting route in the `@modal` slot after a
 *   client navigation. The page underneath stays mounted, so closing (router.back()) returns
 *   exactly where the person was: scroll, filters and tab (which live in the URL). The browser
 *   back button closes it too.
 * - `mode="page"`: the same URL opened directly (shared link, reload). The page underneath is
 *   rendered by the route itself; closing navigates to `parentHref`.
 *
 * Saving inside an overlay closes it and shows "Alterações salvas" (law 12); the data of the
 * page underneath is refreshed once the overlay has closed.
 */
interface OverlayApi {
  close(): void;
  /** Confirms the save, closes and refreshes the page underneath. */
  closeAfterSave(message?: string): void;
}

const OverlayContext = createContext<OverlayApi | null>(null);

export function useOverlay(): OverlayApi {
  const ctx = useContext(OverlayContext);
  if (!ctx) throw new Error('useOverlay must be used inside a RouteSheet or RouteModal');
  return ctx;
}

// A refresh requested by an overlay runs after the navigation that closed it.
let refreshPending = false;

/** Mounted once in the app layout: refreshes server data after an overlay closed with a save. */
export function OverlayRefresher() {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (refreshPending) {
      refreshPending = false;
      router.refresh();
    }
  }, [pathname, router]);
  return null;
}

interface RouteOverlayProps {
  readonly mode: 'intercepted' | 'page';
  /** Where closing goes when the overlay was opened directly. */
  readonly parentHref: string;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly eyebrow?: ReactNode;
  readonly footer?: ReactNode;
  readonly headerAside?: ReactNode;
  readonly children: ReactNode;
}

function useRouteOverlay(mode: RouteOverlayProps['mode'], parentHref: string) {
  const router = useRouter();
  const toast = useToast();
  const t = useT();
  const [open, setOpen] = useState(true);
  const closing = useRef(false);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    setOpen(false);
    if (mode === 'intercepted') router.back();
    else router.push(parentHref, { scroll: false });
  }, [mode, parentHref, router]);
  const closeAfterSave = useCallback(
    (message?: string) => {
      toast.success(message ?? t('common.saved'));
      refreshPending = true;
      close();
    },
    [close, toast, t],
  );
  const api = useMemo(() => ({ close, closeAfterSave }), [close, closeAfterSave]);
  return { open, close, api };
}

/**
 * An intercepted overlay stays in the @modal slot after a soft navigation to a route that is not
 * intercepted; it renders only while the URL is still its own.
 */
function useStillOwnPath(): boolean {
  const pathname = usePathname();
  const [own] = useState(pathname);
  return pathname === own;
}

export function RouteSheet({ size = 'md', ...props }: RouteOverlayProps & { size?: 'md' | 'lg' | 'xl' }) {
  const { open, close, api } = useRouteOverlay(props.mode, props.parentHref);
  const current = useStillOwnPath();
  if (!current) return null;
  return (
    <OverlayContext.Provider value={api}>
      <Sheet
        open={open}
        onOpenChange={(o) => {
          if (!o) close();
        }}
        size={size}
        title={props.title}
        description={props.description}
        eyebrow={props.eyebrow}
        footer={props.footer}
        headerAside={props.headerAside}
      >
        {props.children}
      </Sheet>
    </OverlayContext.Provider>
  );
}

export function RouteModal({ size = 'md', ...props }: RouteOverlayProps & { size?: 'sm' | 'md' | 'lg' }) {
  const { open, close, api } = useRouteOverlay(props.mode, props.parentHref);
  const current = useStillOwnPath();
  if (!current) return null;
  return (
    <OverlayContext.Provider value={api}>
      <Modal
        open={open}
        onOpenChange={(o) => {
          if (!o) close();
        }}
        size={size}
        title={props.title}
        description={props.description}
        eyebrow={props.eyebrow}
        footer={props.footer}
        headerAside={props.headerAside}
      >
        {props.children}
      </Modal>
    </OverlayContext.Provider>
  );
}
