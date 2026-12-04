'use client';

import { ApiError } from '@af/sdk';
import { Button, Eyebrow, KpiTile, Pill, Select, Skeleton, useToast } from '@af/ui';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { ReasonModal } from '@/features/founder/ReasonModal';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import {
  AiDraftPanel,
  CampaignForm,
  campaignBody,
  toLocalInput,
  useCampaignSources,
  type CampaignValues,
} from './CampaignForm';
import { errorText, P, useMktFormat } from './shared';
import {
  renderTemplate,
  reviewHref,
  segmentHref,
  STATUS_TONE,
  statusLabel,
  type Campaign,
  type CampaignMetrics,
} from './types';
import './marketing.css';

const REASONS = [
  'consent_missing',
  'opted_out',
  'opt_in_missing',
  'contact_missing',
  'channel_not_connected',
  'duplicate',
  'patient_inactive',
  'frequency_cap',
  'template_unavailable',
  'campaign_stopped',
];
export const reasonLabel = (r: string | null): MessageKey =>
  r && REASONS.includes(r) ? (`marketing.reason.${r}` as MessageKey) : 'marketing.reason.other';
const PAUSES = [
  'spend_paused',
  'spend_limit_reached',
  'price_changed',
  'channel_not_connected',
  'template_unavailable',
];

/**
 * One campaign (sheet over the list): its content and audience, where it stands, the results
 * (delivered, read, replied, booked) and what a permitted person can do next — edit and submit a
 * draft, review and confirm, stop, resume after a pause, archive. Replies land in the inbox.
 */
export function CampaignSheet({ mode, campaignId }: { mode: 'intercepted' | 'page'; campaignId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  const parent = `/marketing/campanhas${params.toString() ? `?${params.toString()}` : ''}`;
  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      size="lg"
      title={t('marketing.campaign.title')}
      eyebrow={t('marketing.title')}
    >
      <CampaignBody campaignId={campaignId} />
    </RouteSheet>
  );
}

function CampaignBody({ campaignId }: { campaignId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const overlay = useOverlay();
  const f = useMktFormat();
  const [c, setC] = useState<Campaign | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [modal, setModal] = useState<'stop' | 'archive' | 'return' | null>(null);
  const [resume, setResume] = useState<{
    remaining: number;
    amountCents: number;
    currency: string;
    priced: boolean;
    blockers: string[];
  } | null>(null);

  const load = useCallback(
    () =>
      call((api) => api.GET('/marketing/campaigns/{campaignId}', { params: { path: { campaignId } } })).then(
        setC,
        (e: unknown) => {
          if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setMissing(true);
        },
      ),
    [call, campaignId],
  );
  useEffect(() => void load(), [load]);

  const act = async (key: string, fn: () => Promise<Campaign>, closeAfter = false) => {
    setBusy(key);
    try {
      const next = await fn();
      if (closeAfter) overlay.closeAfterSave();
      else {
        setC(next);
        toast.success();
      }
    } catch (e) {
      toast.error(errorText(t, e));
      throw e;
    } finally {
      setBusy(null);
    }
  };
  const path = { params: { path: { campaignId } } };

  if (missing) return <p>{t('marketing.err.notFound')}</p>;
  if (!c) return <Skeleton height={360} />;

  const active = c.status === 'scheduled' || c.status === 'sending' || c.status === 'paused';

  return (
    <div className="mkt-form">
      <header className="mkt-row__main">
        <p className="mkt-row__title">{c.name}</p>
        <div className="mkt-actions">
          <Pill tone={c.archived ? 'line' : STATUS_TONE[c.status]}>
            {c.archived ? t('marketing.archived') : t(statusLabel(c.status))}
          </Pill>
          <Pill tone="neutral">{t(`marketing.channel.${c.channel}`)}</Pill>
          {c.aiAssisted && <Pill tone="ink">{t('marketing.ai.assisted')}</Pill>}
        </div>
        <p className="mkt-muted">
          {t('marketing.campaign.audience')}{' '}
          {can(P.segmentRead) ? (
            <Link href={segmentHref(c.segmentId)} scroll={false}>
              {c.segmentName}
            </Link>
          ) : (
            c.segmentName
          )}
          {c.scheduledAt && ` · ${t('marketing.campaign.scheduledFor', { date: f.dateTime(c.scheduledAt) })}`}
        </p>
      </header>

      {c.status === 'draft' && c.returnReason && (
        <p className="mkt-note" data-tone="warn">
          {t('marketing.campaign.returned', { reason: c.returnReason })}
        </p>
      )}
      {c.status === 'in_review' && (
        <p className="mkt-note">
          {can(P.send) ? t('marketing.campaign.inReviewCan') : t('marketing.campaign.inReview')}
        </p>
      )}
      {c.status === 'paused' && (
        <p className="mkt-note" data-tone="warn">
          {t(
            c.pausedReason && PAUSES.includes(c.pausedReason)
              ? (`marketing.paused.${c.pausedReason}` as MessageKey)
              : 'marketing.paused.other',
          )}
        </p>
      )}
      {c.status === 'stopped' && c.stopReason && (
        <p className="mkt-note" data-tone="err">
          {t('marketing.campaign.stoppedBecause', { reason: c.stopReason })}
        </p>
      )}

      {c.status === 'draft' && !c.archived && can(P.campaignWrite) ? (
        <DraftEditor
          c={c}
          busy={busy}
          onSave={(v) =>
            act('save', () =>
              call((api) =>
                api.PATCH('/marketing/campaigns/{campaignId}', {
                  params: { path: { campaignId } },
                  body: campaignBody(v),
                }),
              ),
            )
          }
          onSubmit={() =>
            act('submit', () =>
              call((api) => api.POST('/marketing/campaigns/{campaignId}/submit', { ...path, body: {} })),
            ).catch(() => undefined)
          }
        />
      ) : (
        <ContentView c={c} />
      )}

      {c.metrics && c.status !== 'draft' && c.status !== 'in_review' && <Results m={c.metrics} c={c} />}

      {resume && (
        <div className="mkt-cost" role="group" aria-label={t('marketing.resume.title')}>
          <span className="mkt-muted">{t('marketing.resume.title')}</span>
          <span className="mkt-cost__amount">{f.money(resume.amountCents, resume.currency)}</span>
          <span className="mkt-muted">{t('marketing.resume.remaining', { n: f.num(resume.remaining) })}</span>
          {resume.blockers.length > 0 ? (
            <ul className="mkt-list">
              {resume.blockers.map((b) => (
                <li key={b} className="mkt-note" data-tone="err">
                  {t(`marketing.blocker.${b}` as MessageKey)}
                </li>
              ))}
            </ul>
          ) : (
            <div className="mkt-actions">
              <Button
                size="sm"
                loading={busy === 'resume'}
                onClick={() =>
                  void act('resume', () =>
                    call((api) =>
                      api.POST('/marketing/campaigns/{campaignId}/resume', {
                        ...path,
                        body: { expectedAmountCents: resume.amountCents },
                      }),
                    ),
                  )
                    .then(() => setResume(null))
                    .catch(() => undefined)
                }
              >
                {t('marketing.resume.confirm')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setResume(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="mkt-actions">
        {c.status === 'in_review' && can(P.send) && (
          <Button href={reviewHref(c.id)}>{t('marketing.review.open')}</Button>
        )}
        {c.status === 'in_review' && can(P.campaignWrite) && (
          <Button variant="ghost" onClick={() => setModal('return')}>
            {t('marketing.campaign.returnToDraft')}
          </Button>
        )}
        {c.status === 'paused' && can(P.send) && !resume && (
          <Button
            loading={busy === 'resumeEstimate'}
            onClick={() => {
              setBusy('resumeEstimate');
              call((api) => api.GET('/marketing/campaigns/{campaignId}/resume-estimate', path))
                .then(setResume, (e: unknown) => toast.error(errorText(t, e)))
                .finally(() => setBusy(null));
            }}
          >
            {t('marketing.resume.open')}
          </Button>
        )}
        {active && can(P.stop) && (
          <Button variant="danger" onClick={() => setModal('stop')}>
            {t('marketing.campaign.stop')}
          </Button>
        )}
        {!active && !c.archived && can(P.campaignWrite) && (
          <Button variant="quiet" onClick={() => setModal('archive')}>
            {t('marketing.campaign.archive')}
          </Button>
        )}
        {c.archived && can(P.campaignWrite) && (
          <Button
            variant="ghost"
            loading={busy === 'restore'}
            onClick={() =>
              void act('restore', () =>
                call((api) => api.POST('/marketing/campaigns/{campaignId}/restore', { ...path, body: {} })),
              ).catch(() => undefined)
            }
          >
            {t('marketing.restore')}
          </Button>
        )}
      </div>

      {can(P.audience) && c.status !== 'draft' && c.status !== 'in_review' && (
        <Recipients campaignId={c.id} />
      )}

      <ReasonModal
        open={modal === 'stop'}
        onOpenChange={(o) => setModal(o ? 'stop' : null)}
        danger
        title={t('marketing.campaign.stopTitle')}
        description={t('marketing.campaign.stopBody')}
        confirmLabel={t('marketing.campaign.stop')}
        onConfirm={(reason) =>
          act('stop', () =>
            call((api) => api.POST('/marketing/campaigns/{campaignId}/stop', { ...path, body: { reason } })),
          )
        }
      />
      <ReasonModal
        open={modal === 'archive'}
        onOpenChange={(o) => setModal(o ? 'archive' : null)}
        title={t('marketing.campaign.archiveTitle')}
        description={t('marketing.archiveBody')}
        confirmLabel={t('marketing.campaign.archive')}
        onConfirm={(reason) =>
          act(
            'archive',
            () =>
              call((api) =>
                api.POST('/marketing/campaigns/{campaignId}/archive', { ...path, body: { reason } }),
              ),
            true,
          )
        }
      />
      <ReasonModal
        open={modal === 'return'}
        onOpenChange={(o) => setModal(o ? 'return' : null)}
        title={t('marketing.campaign.returnToDraft')}
        description={t('marketing.campaign.returnBody')}
        confirmLabel={t('marketing.campaign.returnToDraft')}
        onConfirm={(reason) =>
          act('return', () =>
            call((api) =>
              api.POST('/marketing/campaigns/{campaignId}/return', { ...path, body: { reason } }),
            ),
          )
        }
      />
    </div>
  );
}

function DraftEditor({
  c,
  busy,
  onSave,
  onSubmit,
}: {
  c: Campaign;
  busy: string | null;
  onSave: (v: CampaignValues) => Promise<void>;
  onSubmit: () => void;
}) {
  const { t, can } = useApp();
  const { options, segments } = useCampaignSources();
  const initial = (): CampaignValues => ({
    name: c.name,
    segmentId: c.segmentId,
    channel: c.channel,
    templateKey: c.templateKey,
    templateParams: c.templateParams,
    emailSubject: c.emailSubject ?? '',
    emailBody: c.emailBody ?? '',
    scheduledLocal: toLocalInput(c.scheduledAt),
    aiRunId: null,
  });
  const [values, setValues] = useState<CampaignValues>(initial);
  const [error, setError] = useState<unknown>(null);
  const [rationale, setRationale] = useState<string | null>(null);
  const dirty = JSON.stringify(campaignBody(values)) !== JSON.stringify(campaignBody(initial()));
  // The audience may be archived or of another unit; keep it listed so the select shows it.
  const listed =
    segments && !segments.some((s) => s.id === c.segmentId)
      ? [
          {
            id: c.segmentId,
            name: c.segmentName,
            description: null,
            clinicId: c.clinicId,
            filters: {},
            lastCount: null,
            lastEligible: null,
            lastCountedAt: null,
            archived: false,
            campaigns: 0,
            updatedAt: c.updatedAt,
          },
          ...segments,
        ]
      : segments;

  return (
    <>
      <CampaignForm values={values} onChange={setValues} options={options} segments={listed} error={error} />
      {can(P.ai) && (
        <AiDraftPanel
          values={values}
          onDraft={(v, why) => {
            setValues(v);
            setRationale(why);
          }}
        />
      )}
      {rationale && (
        <p className="mkt-note" data-tone="ok">
          <strong>{t('marketing.ai.rationale')}</strong> {rationale}
        </p>
      )}
      <p className="mkt-muted">{t('marketing.form.nothingSent')}</p>
      <div className="mkt-actions">
        <Button
          variant={dirty ? 'primary' : 'ghost'}
          disabled={!dirty}
          loading={busy === 'save'}
          onClick={() => {
            setError(null);
            onSave(values).catch((e: unknown) => setError(e));
          }}
        >
          {t('common.save')}
        </Button>
        <Button
          variant={dirty ? 'ghost' : 'primary'}
          disabled={dirty}
          loading={busy === 'submit'}
          onClick={onSubmit}
        >
          {t('marketing.campaign.submit')}
        </Button>
      </div>
      {dirty && <p className="mkt-muted">{t('marketing.campaign.saveBeforeSubmit')}</p>}
    </>
  );
}

/** What the patients receive (read-only once the draft has left the editor). */
function ContentView({ c }: { c: Campaign }) {
  const { t } = useApp();
  const [body, setBody] = useState<string | null>(null);
  const { call } = useApi();
  useEffect(() => {
    if (c.channel !== 'whatsapp' || !c.templateKey) return;
    call((api) => api.GET('/marketing/campaign-options')).then(
      (o) => setBody(o.whatsapp.templates.find((x) => x.key === c.templateKey)?.bodyText ?? null),
      () => setBody(null),
    );
  }, [call, c.channel, c.templateKey]);
  return (
    <section className="mkt-preview" aria-label={t('marketing.campaign.content')}>
      <Eyebrow>{t('marketing.campaign.content')}</Eyebrow>
      {c.channel === 'whatsapp' ? (
        <>
          <span className="mkt-muted">
            {t('marketing.campaign.template', { name: c.templateKey ?? '—' })}
          </span>
          <p className="mkt-preview__bubble">
            {body ? renderTemplate(body, c.templateParams) : c.templateParams.join(' · ')}
          </p>
        </>
      ) : (
        <>
          <p className="mkt-preview__subject">{c.emailSubject}</p>
          <p className="mkt-preview__bubble">{c.emailBody}</p>
        </>
      )}
    </section>
  );
}

function Results({ m, c }: { m: CampaignMetrics; c: Campaign }) {
  const { t } = useApp();
  const f = useMktFormat();
  const of = (n: number) => (m.sent > 0 ? f.pct((n / m.sent) * 100) : '—');
  const skipped = Object.entries(m.skippedReasons).filter(([, n]) => n > 0);
  return (
    <section className="mkt-form" aria-label={t('marketing.results.title')}>
      <Eyebrow>{t('marketing.results.title')}</Eyebrow>
      <div className="mkt-metrics">
        <KpiTile
          label={t('marketing.results.sent')}
          value={f.num(m.sent)}
          caption={t('marketing.results.ofTotal', { total: f.num(m.total), pending: f.num(m.pending) })}
        />
        <KpiTile
          label={t('marketing.results.delivered')}
          value={f.num(m.delivered)}
          caption={of(m.delivered)}
        />
        <KpiTile
          label={t('marketing.results.read')}
          value={m.read === null ? '—' : f.num(m.read)}
          caption={m.read === null ? t('marketing.results.readEmail') : of(m.read)}
        />
        <KpiTile
          label={t('marketing.results.replied')}
          value={f.num(m.replied)}
          caption={t('marketing.results.repliedHint', { days: m.replyWindowDays })}
        />
        <KpiTile
          label={t('marketing.results.booked')}
          value={f.num(m.booked)}
          caption={t('marketing.results.bookedHint', { days: m.attributionDays })}
        />
        <KpiTile
          label={t('marketing.results.skipped')}
          value={f.num(m.skipped)}
          captionTone={m.failed > 0 ? 'warn' : 'muted'}
          caption={t('marketing.results.failed', { n: f.num(m.failed) })}
        />
        {m.cancelled > 0 && <KpiTile label={t('marketing.results.cancelled')} value={f.num(m.cancelled)} />}
        {c.approvedAmountCents !== null && c.approvedCurrency && (
          <KpiTile
            label={t('marketing.results.approved')}
            value={f.money(c.approvedAmountCents, c.approvedCurrency)}
            caption={t('marketing.results.billed', { n: f.num(m.billed) })}
          />
        )}
      </div>
      {skipped.length > 0 && (
        <table className="mkt-table">
          <caption className="visually-hidden">{t('marketing.results.skippedWhy')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('marketing.results.skippedWhy')}</th>
              <th scope="col">{t('marketing.results.patients')}</th>
            </tr>
          </thead>
          <tbody>
            {skipped.map(([r, n]) => (
              <tr key={r}>
                <td>{t(reasonLabel(r))}</td>
                <td>{f.num(n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mkt-muted">{t('marketing.results.repliesInbox')}</p>
    </section>
  );
}

const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'cancelled'];
type RecipientStatus = 'pending' | 'queued' | 'skipped' | 'failed' | 'cancelled';
const RECIPIENT_STATUSES: RecipientStatus[] = ['pending', 'queued', 'skipped', 'failed', 'cancelled'];
interface Recipient {
  id: string;
  patientId: string;
  name: string;
  status: RecipientStatus;
  reason: string | null;
  queuedAt: string | null;
  messageStatus: string | null;
  conversationId: string | null;
}

/** Who the campaign was frozen for (an audited read): each reply opens its conversation in the inbox. */
function Recipients({ campaignId }: { campaignId: string }) {
  const { t } = useApp();
  const { call } = useApi();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<RecipientStatus | 'all'>('all');
  const [items, setItems] = useState<Recipient[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);

  const fetchPage = useCallback(
    (after: string | null) =>
      call((api) =>
        api.GET('/marketing/campaigns/{campaignId}/recipients', {
          params: {
            path: { campaignId },
            query: { status: status === 'all' ? undefined : status, limit: 50, cursor: after ?? undefined },
          },
        }),
      ),
    [call, campaignId, status],
  );
  useEffect(() => {
    if (!open) return;
    fetchPage(null).then(
      (r) => {
        setItems(r.items);
        setCursor(r.nextCursor);
      },
      () => setItems([]),
    );
  }, [open, fetchPage]);

  if (!open)
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        {t('marketing.recipients.show')}
      </Button>
    );

  return (
    <section className="mkt-form" aria-label={t('marketing.recipients.title')}>
      <Eyebrow>{t('marketing.recipients.title')}</Eyebrow>
      <Select
        size="sm"
        aria-label={t('marketing.recipients.filter')}
        value={status}
        onValueChange={(v) => {
          setItems(null);
          setStatus(v);
        }}
        options={[
          { value: 'all', label: t('marketing.recipients.all') },
          ...RECIPIENT_STATUSES.map((s) => ({ value: s, label: t(`marketing.recipient.${s}`) })),
        ]}
      />
      {!items ? (
        <Skeleton height={120} />
      ) : items.length === 0 ? (
        <p className="mkt-muted">{t('marketing.recipients.none')}</p>
      ) : (
        <ul className="mkt-list">
          {items.map((r) => (
            <li key={r.id} className="mkt-row">
              <span className="mkt-row__main">
                <span className="mkt-row__title">{r.name}</span>
                <span className="mkt-muted">
                  {t(`marketing.recipient.${r.status}`)}
                  {r.reason && ` · ${t(reasonLabel(r.reason))}`}
                  {r.messageStatus &&
                    MESSAGE_STATUSES.includes(r.messageStatus) &&
                    ` · ${t(`marketing.msgStatus.${r.messageStatus}` as MessageKey)}`}
                </span>
              </span>
              {r.conversationId && (
                <Button href={`/mensagens/${r.conversationId}`} variant="quiet" size="sm">
                  {t('marketing.recipients.conversation')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            void fetchPage(cursor).then((r) => {
              setItems((prev) => [...(prev ?? []), ...r.items]);
              setCursor(r.nextCursor);
            })
          }
        >
          {t('marketing.loadMore')}
        </Button>
      )}
    </section>
  );
}
