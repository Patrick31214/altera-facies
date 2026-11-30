'use client';

import { Button } from '@af/ui';
import { fmt } from './messages';
import { usePwa } from './PwaProvider';

/** The offline state is always visible (law 20), with the number of queued actions. */
export function OfflineBanner() {
  const { online, outbox, syncing, messages: m } = usePwa();
  const pending = outbox.filter((e) => e.state === 'pending').length;
  const failed = outbox.filter((e) => e.state === 'failed').length;
  if (online && !syncing && failed === 0) return null;
  return (
    <div className="af-pwa-banner" data-tone={online ? (failed ? 'warn' : 'info') : 'offline'} role="status" aria-live="polite">
      <span className="af-pwa-banner__dot" aria-hidden="true" />
      <span>{!online ? (pending ? fmt(m.offlineQueued, { n: pending }) : m.offline) : syncing ? m.syncing : fmt(m.outboxFailed, { n: failed })}</span>
    </div>
  );
}

/** Safe update flow: the new version applies only when the person chooses. */
export function UpdateBanner() {
  const { updateReady, applyUpdate, messages: m } = usePwa();
  if (!updateReady) return null;
  return (
    <div className="af-pwa-banner" data-tone="info" role="status">
      <span>{m.updateReady}</span>
      <Button size="sm" variant="primary" onClick={applyUpdate}>
        {m.updateApply}
      </Button>
    </div>
  );
}
