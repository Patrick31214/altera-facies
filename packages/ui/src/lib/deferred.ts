'use client';

import { useSyncExternalStore } from 'react';

/**
 * Code that a page needs only after the first interaction (menus, selects, dialogs). Keeping it out
 * of the first load is what lets every route stay under the mobile JavaScript budget (design.md
 * "Mobile PWA": 170 KB gzipped); the module is fetched while the browser is idle after the page is
 * interactive, or at the first sign of intent (hover, focus, press), whichever comes first.
 */
export interface Deferred<T> {
  /** Starts loading (once) and resolves with the module. */
  load: () => Promise<T>;
  /** The module once loaded, else null. */
  current: () => T | null;
  subscribe: (listener: () => void) => () => void;
}

const registry = new Set<Deferred<unknown>>();
let idleScheduled = false;

function scheduleIdlePreload(): void {
  if (idleScheduled || typeof window === 'undefined') return;
  idleScheduled = true;
  const run = () => {
    idleScheduled = false;
    for (const d of registry) void d.load().catch(() => undefined);
  };
  const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}

export function deferred<T>(loader: () => Promise<T>): Deferred<T> {
  let mod: T | null = null;
  let promise: Promise<T> | null = null;
  const listeners = new Set<() => void>();
  const d: Deferred<T> = {
    load: () => {
      promise ??= loader().then(
        (m) => {
          mod = m;
          for (const l of listeners) l();
          return m;
        },
        (error: unknown) => {
          promise = null; // a failed fetch (offline) is retried at the next intent
          throw error;
        },
      );
      return promise;
    },
    current: () => mod,
    subscribe: (listener) => {
      listeners.add(listener);
      scheduleIdlePreload();
      return () => {
        listeners.delete(listener);
      };
    },
  };
  registry.add(d);
  return d;
}

/** The deferred module once it is loaded (null on the server and before). */
export function useDeferred<T>(d: Deferred<T>): T | null {
  return useSyncExternalStore(d.subscribe, d.current, () => null);
}

type Handler<E> = ((event: E) => void) | undefined;
/** Runs the element's own handler, then ours (unless the element prevented the default). */
export function compose<E extends { defaultPrevented: boolean }>(theirs: Handler<E>, ours: (event: E) => void) {
  return (event: E) => {
    theirs?.(event);
    if (!event.defaultPrevented) ours(event);
  };
}
