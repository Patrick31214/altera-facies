'use client';

import { Button } from '@af/ui';
import { useState } from 'react';
import { isMobile, pushReadiness, urlBase64ToUint8Array } from '../platform';
import { InstallGuide } from './InstallGuide';
import { usePwa } from './PwaProvider';

export interface PushApi {
  /** GET /v1/notifications/push/config */
  config(): Promise<{ available: boolean; vapidPublicKey: string | null }>;
  /** POST /v1/notifications/devices — the server sends an immediate test notification. */
  subscribe(sub: { endpoint: string; keys: { p256dh: string; auth: string }; app: 'web' | 'portal' }): Promise<unknown>;
}

type Phase = 'idle' | 'working' | 'enabled' | 'denied' | 'unsupported' | 'unavailable' | 'install';

/**
 * "Ativar notificações neste celular": the only place push is offered (law 20). On iOS in Safari
 * it shows the install guide first. After subscribing, the server sends a test at once.
 */
export function EnablePushButton({ api, app = 'web', onEnabled }: { api: PushApi; app?: 'web' | 'portal'; onEnabled?: () => void }) {
  const { env, registration, messages: m } = usePwa();
  const [phase, setPhase] = useState<Phase>('idle');

  const enable = async () => {
    const readiness = pushReadiness(env);
    if (readiness === 'install_first') return setPhase('install');
    if (readiness === 'unsupported') return setPhase('unsupported');
    setPhase('working');
    try {
      const cfg = await api.config();
      if (!cfg.available || !cfg.vapidPublicKey) return setPhase('unavailable');
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return setPhase('denied');
      const reg = registration ?? (await navigator.serviceWorker.ready);
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.vapidPublicKey) }));
      const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error('incomplete subscription');
      await api.subscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }, app });
      setPhase('enabled');
      onEnabled?.();
    } catch {
      setPhase('idle');
      throw new Error('push_subscribe_failed');
    }
  };

  if (phase === 'install') return <InstallGuide onDone={() => setPhase('idle')} />;
  return (
    <div className="af-push">
      <Button variant="nacre" loading={phase === 'working'} onClick={() => void enable().catch(() => undefined)} disabled={phase === 'enabled'}>
        {isMobile(env) ? m.enablePush : m.enablePushDesktop}
      </Button>
      <p className="af-push__status" role="status" aria-live="polite">
        {phase === 'enabled' ? m.pushEnabled : phase === 'denied' ? m.pushDenied : phase === 'unsupported' ? m.pushUnsupported : phase === 'unavailable' ? m.pushUnavailable : ''}
      </p>
    </div>
  );
}
