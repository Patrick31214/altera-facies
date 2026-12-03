'use client';

import { lazy, Suspense, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';

/*
 * Code splitting on React.lazy alone (next/dynamic adds its own loader runtime to every route that
 * uses it). The split module becomes an async chunk, outside the route's first-load JS.
 */

type Loader<P> = () => Promise<ComponentType<P>>;

/**
 * A server-rendered component whose code arrives as its own chunk: its HTML is in the first paint and
 * it hydrates when the chunk lands (used for secondary content and for the page behind an overlay
 * opened by direct load, so what the person came for is interactive first).
 */
export function lazyView<P extends object>(load: Loader<P>): ComponentType<P> {
  const Lazy = lazy(async () => ({ default: await load() })) as unknown as ComponentType<P>;
  function LazyView(props: P) {
    return (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  return LazyView;
}

const subscribe = () => () => undefined;

/** False on the server and while hydrating, true afterwards (and on every client-side render). */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}

/**
 * A browser-only component (camera, WebGL, IndexedDB, or code needed only after an interaction): the
 * fallback is what the server renders, and the code loads once the page has hydrated.
 */
export function clientOnly<P extends object>(load: Loader<P>, fallback?: () => ReactNode): ComponentType<P> {
  const Lazy = lazy(async () => ({ default: await load() })) as unknown as ComponentType<P>;
  function ClientOnly(props: P) {
    const hydrated = useHydrated();
    const placeholder = fallback ? fallback() : null;
    if (!hydrated) return placeholder;
    return (
      <Suspense fallback={placeholder}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  return ClientOnly;
}
