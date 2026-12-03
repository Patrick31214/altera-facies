'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, TextInput, Textarea } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../../founder/shared';
import type { UploadedFile } from '../../network/useUpload';
import { AttachmentPicker } from '../AttachmentPicker';
import { AttachmentList, Paragraphs, PriorityPill, StatusPill, useWhen } from '../parts';
import type { ClinicTicket } from '../types';
import { useHelpParent } from './NewTicketOverlay';

/** A ticket and its conversation (/ajuda/chamados/[ticketId]): reply, resolve, rate. */
export function TicketOverlay({ mode, ticket: initial }: { mode: 'intercepted' | 'page'; ticket: ClinicTicket }) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const parent = useHelpParent();
  const when = useWhen();
  const [ticket, setTicket] = useState(initial);
  const [reply, setReply] = useState('');
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const run = (key: string, fn: () => Promise<void>) =>
    void (async () => {
      setBusy(key);
      setError(null);
      try {
        await fn();
        router.refresh();
      } catch (e) {
        setError(e);
      } finally {
        setBusy(null);
      }
    })();

  const reopenBlocked = error instanceof ApiError && error.details.reason === 'reopen_window_passed';

  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      size="lg"
      eyebrow={t('support.help.myTickets')}
      title={ticket.subject}
      description={t('support.ticket.title', { number: ticket.number })}
      headerAside={
        <span className="sp-row">
          <StatusPill status={ticket.status} />
          <PriorityPill priority={ticket.priority} />
        </span>
      }
    >
      <div className="stack stack--lg">
        {ticket.assigneeName && <p className="muted small">{t('support.ticket.handledBy', { name: ticket.assigneeName })}</p>}
        <ol className="sp-thread" aria-label={t('support.ticket.title', { number: ticket.number })}>
          {ticket.messages.map((m) => (
            <li key={m.id} className={m.authorType === 'customer' ? 'sp-bubble sp-bubble--mine' : m.authorType === 'system' ? 'sp-system' : 'sp-bubble'}>
              <div className="sp-bubble__who">
                <strong>{m.authorType === 'customer' ? (m.authorName ?? t('support.ticket.you')) : m.authorType === 'agent' ? (m.authorName?.split(' ')[0] ?? t('support.ticket.team')) : t('support.ticket.system')}</strong>
                <time dateTime={m.createdAt}>{when(m.createdAt)}</time>
              </div>
              <Paragraphs text={m.body} />
              <AttachmentList items={m.attachments} />
            </li>
          ))}
        </ol>
        {ticket.awaiting === 'agent' && ticket.status !== 'closed' && <p className="muted small">{t('support.ticket.awaitingTeam')}</p>}

        {ticket.canReply && !reopenBlocked ? (
          <form
            className="sp-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (!reply.trim()) return;
              run('reply', async () => {
                const r = await call((api) => api.POST('/org/support/tickets/{ticketId}/messages', { params: { path: { ticketId: ticket.id } }, body: { body: reply.trim(), attachments: files.map((f) => ({ objectId: f.objectId })) } }));
                setTicket(r);
                setReply('');
                setFiles([]);
              });
            }}
          >
            <Field label={t('support.ticket.reply')}>
              <Textarea value={reply} rows={3} maxLength={20_000} placeholder={t('support.ticket.replyPlaceholder')} onChange={(e) => setReply(e.target.value)} />
            </Field>
            <AttachmentPicker files={files} onChange={setFiles} disabled={busy === 'reply'} />
            <div className="sp-composer__bar">
              {(ticket.status === 'open' || ticket.status === 'pending_customer' || ticket.status === 'pending_internal') && (
                <Button
                  variant="ghost"
                  loading={busy === 'resolve'}
                  onClick={() =>
                    run('resolve', async () => {
                      const r = await call((api) => api.POST('/org/support/tickets/{ticketId}/resolve', { params: { path: { ticketId: ticket.id } }, body: {} }));
                      setTicket({ ...ticket, ...r });
                    })
                  }
                >
                  {t('support.ticket.markResolved')}
                </Button>
              )}
              <Button type="submit" loading={busy === 'reply'} disabled={!reply.trim()}>
                {t('support.ticket.send')}
              </Button>
            </div>
          </form>
        ) : (
          <p className="muted small">{reopenBlocked ? t('support.err.reopenWindow') : t('support.ticket.closedNote')}</p>
        )}

        {ticket.canRate && (
          <section className="stack" aria-labelledby="support-rate-title">
            <h3 id="support-rate-title" className="af-eyebrow">
              {t('support.ticket.rateTitle')}
            </h3>
            <div className="sp-stars" role="radiogroup" aria-labelledby="support-rate-title">
              {[1, 2, 3, 4, 5].map((n) => (
                <Button key={n} size="sm" variant={score === n ? 'primary' : 'ghost'} role="radio" aria-checked={score === n} aria-label={t('support.ticket.rateStars', { n })} onClick={() => setScore(n)}>
                  {'★'.repeat(n)}
                </Button>
              ))}
            </div>
            <Field label={t('support.ticket.rateComment')} optional>
              <TextInput value={comment} maxLength={2000} onChange={(e) => setComment(e.target.value)} />
            </Field>
            <div>
              <Button
                disabled={score === null}
                loading={busy === 'rate'}
                onClick={() =>
                  run('rate', async () => {
                    const r = await call((api) => api.POST('/org/support/tickets/{ticketId}/rating', { params: { path: { ticketId: ticket.id } }, body: { score: score ?? 5, ...(comment.trim() ? { comment: comment.trim() } : {}) } }));
                    setTicket({ ...ticket, ...r });
                  })
                }
              >
                {t('support.ticket.rateSend')}
              </Button>
            </div>
          </section>
        )}
        {ticket.satisfactionScore !== null && <p className="muted small">{t('support.ticket.rated', { n: ticket.satisfactionScore })}</p>}
        {!reopenBlocked && <ActionError error={error} />}
      </div>
    </RouteSheet>
  );
}
