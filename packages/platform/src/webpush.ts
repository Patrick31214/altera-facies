import { createRequire } from 'node:module';
import type WebPush from 'web-push';

// web-push is CommonJS: load it through require so both Node ESM and bundlers see the same object.
const webpush = createRequire(import.meta.url)('web-push') as typeof WebPush;
import type { PushResult, PushSender, PushTarget } from '@af/core';

/** Web Push with VAPID (RFC 8291/8292). Payloads are end-to-end encrypted to the browser. */
export class WebPushSender implements PushSender {
  constructor(private readonly vapid: { publicKey: string; privateKey: string; subject: string }) {
    if (!/^(mailto:|https:\/\/)/.test(vapid.subject)) throw new Error('WEB_PUSH_SUBJECT must be a mailto: or https: URL');
  }

  async send(target: PushTarget, payload: string, opts: { ttlSeconds: number; urgency: 'very-low' | 'low' | 'normal' | 'high'; topic?: string }): Promise<PushResult> {
    try {
      await webpush.sendNotification({ endpoint: target.endpoint, keys: target.keys }, payload, {
        vapidDetails: this.vapid,
        TTL: opts.ttlSeconds,
        urgency: opts.urgency,
        ...(opts.topic ? { topic: opts.topic } : {}),
        timeout: 15_000,
      });
      return { ok: true };
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      // 404/410: the subscription is gone for good (the browser unsubscribed or expired it).
      return { ok: false, gone: status === 404 || status === 410, error: status ? `HTTP ${String(status)}` : (error as Error).message };
    }
  }

  static generateKeys(): { publicKey: string; privateKey: string } {
    return webpush.generateVAPIDKeys();
  }
}

/** When VAPID keys are not configured: every push is skipped (in-app and e-mail still work). */
export class DisabledPushSender implements PushSender {
  send(): Promise<PushResult> {
    return Promise.resolve({ ok: false, gone: false, error: 'push_not_configured' });
  }
}
