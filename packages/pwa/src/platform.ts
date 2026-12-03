/** What this browser can do (pure functions over navigator/window, testable). */
export interface BrowserEnv {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  readonly standalone: boolean;
  readonly hasServiceWorker: boolean;
  readonly hasPush: boolean;
  readonly hasNotification: boolean;
}

export function readBrowserEnv(): BrowserEnv {
  if (typeof window === 'undefined') return { userAgent: '', maxTouchPoints: 0, standalone: false, hasServiceWorker: false, hasPush: false, hasNotification: false };
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return {
    userAgent: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    standalone: nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true,
    hasServiceWorker: 'serviceWorker' in nav,
    hasPush: 'PushManager' in window,
    hasNotification: 'Notification' in window,
  };
}

/** iPhone/iPad (iPadOS reports itself as a Mac with touch). */
export const isIos = (e: BrowserEnv) => /iPhone|iPad|iPod/.test(e.userAgent) || (/Macintosh/.test(e.userAgent) && e.maxTouchPoints > 1);
export const isMobile = (e: BrowserEnv) => isIos(e) || /Android|Mobile/.test(e.userAgent);

export type PushReadiness = 'ready' | 'install_first' | 'unsupported';

/**
 * iOS sends push only to installed web apps (16.4+): in Safari we show the install guide
 * (Compartilhar → Adicionar à Tela de Início) before offering push.
 */
export function pushReadiness(e: BrowserEnv): PushReadiness {
  if (isIos(e) && !e.standalone) return 'install_first';
  if (!e.hasServiceWorker || !e.hasPush || !e.hasNotification) return 'unsupported';
  return 'ready';
}

export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
