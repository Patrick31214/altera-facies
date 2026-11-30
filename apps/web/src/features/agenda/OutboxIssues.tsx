'use client';

import { Warning } from '@phosphor-icons/react';
import { flushOutbox, openOutbox, outboxDelete, outboxPut, type OutboxEntry } from '@af/pwa';
import { usePwa } from '@af/pwa/react';
import { Button, Icon } from '@af/ui';
import Link from 'next/link';
import { useState } from 'react';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';

const REASONS: Record<string, MessageKey> = {
  conflict: 'agenda.outbox.changed',
  schedule_conflict: 'agenda.outbox.scheduleConflict',
  invalid_state: 'agenda.outbox.invalidState',
  permission_denied: 'agenda.outbox.denied',
  validation_failed: 'agenda.outbox.invalid',
};

/**
 * Agenda changes made offline that the server refused when the connection came back (another
 * person changed the appointment meanwhile, the slot was taken…). Never dropped silently: each one
 * is shown with the reason, a link to the appointment, and "tentar de novo" or "descartar".
 */
export function OutboxIssues() {
  const { t } = useApp();
  const { outbox } = usePwa();
  const [busy, setBusy] = useState<string | null>(null);
  const mine = outbox.filter((e) => e.url.startsWith('/v1/agenda/'));
  const failed = mine.filter((e) => e.state === 'failed');
  const pending = mine.filter((e) => e.state === 'pending').length;
  if (failed.length === 0 && pending === 0) return null;

  const act = async (e: OutboxEntry, how: 'retry' | 'discard') => {
    setBusy(e.id);
    try {
      const db = await openOutbox();
      if (how === 'discard') await outboxDelete(db, e.id);
      else await outboxPut(db, { ...e, state: 'pending', lastError: null });
      db.close();
      await flushOutbox();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="agenda-outbox" aria-label={t('agenda.outbox.title')}>
      {pending > 0 && <p className="small">{t('agenda.outbox.pending', { count: pending })}</p>}
      {failed.length > 0 && (
        <>
          <p className="agenda-outbox__title">
            <Icon icon={Warning} /> {t('agenda.outbox.failed', { count: failed.length })}
          </p>
          <ul>
            {failed.map((e) => (
              <li key={e.id}>
                <span>
                  <strong>{e.label}</strong>
                  <span className="small muted"> — {t(REASONS[e.lastError ?? ''] ?? 'agenda.outbox.other')}</span>
                </span>
                <span className="row">
                  {e.link && (
                    <Link href={e.link} scroll={false} className="agenda-link">
                      {t('agenda.outbox.open')}
                    </Link>
                  )}
                  <Button size="sm" variant="ghost" loading={busy === e.id} onClick={() => void act(e, 'retry')}>
                    {t('agenda.outbox.retry')}
                  </Button>
                  <Button size="sm" variant="quiet" disabled={busy === e.id} onClick={() => void act(e, 'discard')}>
                    {t('agenda.outbox.discard')}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
