'use client';

import { ApiError } from '@af/sdk';
import { Button, Eyebrow, Field, Pill, Skeleton, Textarea, TextInput, Timeline, useToast } from '@af/ui';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { DayDots } from './CareDashboard';
import type { PlanDetail } from './types';

/**
 * One follow-up (sheet over the Care AI page): the protocol's steps with what was sent and
 * answered, the patient's replies with the AI's classification (never a diagnosis) and who took
 * each alert. `?alerta=<id>` scrolls to the exact alert (law 13).
 */
export function PlanSheet({ mode, planId }: { mode: 'intercepted' | 'page'; planId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  const p = new URLSearchParams(params.toString());
  p.delete('alerta');
  const parent = `/cuidados${p.toString() ? `?${p.toString()}` : ''}`;
  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      size="lg"
      title={t('care.plan.title')}
      eyebrow={t('care.title')}
    >
      <PlanBody planId={planId} focus={params.get('alerta')} />
    </RouteSheet>
  );
}

function PlanBody({ planId, focus }: { planId: string; focus: string | null }) {
  const { t, locale, session } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [plan, setPlan] = useState<PlanDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [cancelReason, setCancelReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const tz = session?.user.timeZone ?? 'America/Sao_Paulo';
  const fmt = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: tz,
  });

  const load = useCallback(
    () =>
      call((api) => api.GET('/care/plans/{planId}', { params: { path: { planId } } })).then(
        setPlan,
        (e: unknown) => {
          if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setMissing(true);
        },
      ),
    [call, planId],
  );
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (plan && focus) document.getElementById(`alerta-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [plan, focus]);

  const act = async (key: string, fn: () => Promise<unknown>, close = false) => {
    setBusy(key);
    try {
      await fn();
      if (close) overlay.closeAfterSave();
      else {
        toast.success();
        await load();
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  if (missing) return <p>{t('care.plan.notFound')}</p>;
  if (!plan) return <Skeleton height={300} />;

  return (
    <div className="care-sheet">
      <header className="care-sheet__head">
        <div>
          <p className="conv-card__title">{plan.patient.name}</p>
          <p className="conv-card__muted">
            {plan.protocol.name} · {t('care.plan.responsible', { name: plan.responsible.name })}
          </p>
        </div>
        <DayDots day={plan.day} status={plan.status} />
        <Pill tone={plan.status === 'active' ? 'ok' : plan.status === 'no_consent' ? 'warn' : 'line'}>
          {t(`care.status.${plan.status}`)}
        </Pill>
      </header>
      {plan.conversationId && (
        <Button href={`/mensagens/${plan.conversationId}`} variant="ghost" size="sm">
          {t('care.plan.openConversation')}
        </Button>
      )}
      {plan.status === 'no_consent' && (
        <p className="conv-banner conv-banner--warn">{t('care.plan.noConsentHelp')}</p>
      )}
      {plan.status === 'pending_signature' && (
        <p className="conv-banner conv-banner--warn">{t('care.plan.pendingHelp')}</p>
      )}

      {plan.assessments.length > 0 && (
        <section aria-label={t('care.plan.replies')}>
          <Eyebrow>{t('care.plan.replies')}</Eyebrow>
          <ul className="msg-list">
            {plan.assessments.map((a) => (
              <li
                key={a.id}
                id={`alerta-${a.id}`}
                className="conv-card care-assessment"
                data-level={a.level}
                data-focus={focus === a.id || undefined}
              >
                <p className="conv-card__title">
                  <Pill
                    size="sm"
                    tone={a.level === 'urgent' ? 'err' : a.level === 'attention' ? 'warn' : 'ok'}
                  >
                    {t(`care.level.${a.level}`)}
                  </Pill>{' '}
                  {t('care.alert.day', { day: a.day })} · {fmt.format(new Date(a.createdAt))}
                </p>
                {a.replyText && <blockquote className="care-quote">{a.replyText}</blockquote>}
                {a.replyMedia && <p className="conv-card__muted">{t('care.plan.photoReceived')}</p>}
                {a.categories.length > 0 && (
                  <p>{a.categories.map((c) => t(`care.category.${c}` as never)).join(', ')}</p>
                )}
                {a.explanation && (
                  <p className="conv-card__muted">
                    {t('care.plan.aiExplains')} {a.explanation}
                  </p>
                )}
                <p className="conv-card__muted">{t(`care.source.${a.source}`)}</p>
                {a.status === 'open' && plan.can.alerts && (
                  <Button
                    size="sm"
                    loading={busy === `ack:${a.id}`}
                    onClick={() =>
                      void act(`ack:${a.id}`, () =>
                        call((api) =>
                          api.POST('/care/alerts/{alertId}/acknowledge', {
                            params: { path: { alertId: a.id } },
                            body: {},
                          }),
                        ),
                      )
                    }
                  >
                    {t('care.alert.acknowledge')}
                  </Button>
                )}
                {a.status !== 'resolved' && plan.can.alerts && (
                  <div className="care-resolve">
                    <Field label={t('care.alert.resolveNote')} hint={t('care.alert.resolveHint')}>
                      <Textarea
                        autoGrow
                        value={notes[a.id] ?? ''}
                        onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })}
                      />
                    </Field>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={(notes[a.id] ?? '').trim().length < 3}
                      loading={busy === `res:${a.id}`}
                      onClick={() =>
                        void act(
                          `res:${a.id}`,
                          () =>
                            call((api) =>
                              api.POST('/care/alerts/{alertId}/resolve', {
                                params: { path: { alertId: a.id } },
                                body: { note: (notes[a.id] ?? '').trim() },
                              }),
                            ),
                          true,
                        )
                      }
                    >
                      {t('care.alert.resolve')}
                    </Button>
                  </div>
                )}
                {a.status === 'acknowledged' && a.acknowledgedBy && (
                  <p className="conv-card__muted">
                    {t('care.alert.takenBy', { name: a.acknowledgedBy.name })}
                  </p>
                )}
                {a.status === 'resolved' && a.resolvedBy && (
                  <p className="conv-card__muted">
                    {t('care.alert.resolvedBy', { name: a.resolvedBy.name })}
                    {a.resolution ? ` · ${a.resolution}` : ''}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label={t('care.plan.steps')}>
        <Eyebrow>{t('care.plan.steps')}</Eyebrow>
        <Timeline
          items={plan.checkins.map((k) => ({
            id: k.id,
            time: fmt.format(new Date(k.sentAt ?? k.scheduledAt)),
            title: `${t('care.alert.day', { day: k.day })} · ${t(`care.step.${k.kind}`)}`,
            subtitle: k.text ?? plan.steps.find((s) => s.id === k.stepId)?.text ?? '',
            status: (
              <Pill
                size="sm"
                tone={
                  k.status === 'answered'
                    ? 'ok'
                    : k.status === 'failed'
                      ? 'err'
                      : k.status === 'sent'
                        ? 'ink'
                        : 'line'
                }
              >
                {t(`care.checkin.${k.status}` as never)}
                {k.channel ? ` · ${t(`messaging.via.${k.channel}` as never)}` : ''}
              </Pill>
            ),
            state:
              k.status === 'answered' || k.status === 'sent'
                ? ('done' as const)
                : k.status === 'failed'
                  ? ('alert' as const)
                  : ('upcoming' as const),
            children:
              plan.can.manage &&
              plan.status === 'active' &&
              ['scheduled', 'failed', 'skipped'].includes(k.status) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={busy === k.id}
                  onClick={() =>
                    void act(k.id, () =>
                      call((api) =>
                        api.POST('/care/checkins/{checkinId}/send', {
                          params: { path: { checkinId: k.id } },
                          body: {},
                        }),
                      ),
                    )
                  }
                >
                  {t('care.checkin.sendNow')}
                </Button>
              ) : undefined,
          }))}
        />
        {plan.checkins.length === 0 && <p className="conv-card__muted">{t('care.plan.noSteps')}</p>}
      </section>

      <section className="conv-card" aria-label={t('care.plan.holding')}>
        <Eyebrow>{t('care.plan.holding')}</Eyebrow>
        <p>{plan.holdingMessage}</p>
        <Link href="/cuidados/protocolos">{t('care.plan.editProtocol')}</Link>
      </section>

      {plan.can.manage && !['completed', 'cancelled', 'expired'].includes(plan.status) && (
        <section className="msg-danger">
          <Field label={t('care.plan.cancelReason')} hint={t('common.reasonHint')}>
            <TextInput value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
          </Field>
          <Button
            variant="danger"
            size="sm"
            disabled={cancelReason.trim().length < 3 || plan.openAlerts > 0}
            loading={busy === 'cancel'}
            onClick={() =>
              void act(
                'cancel',
                () =>
                  call((api) =>
                    api.POST('/care/plans/{planId}/cancel', {
                      params: { path: { planId } },
                      body: { reason: cancelReason.trim() },
                    }),
                  ),
                true,
              )
            }
          >
            {t('care.plan.cancel')}
          </Button>
          {plan.openAlerts > 0 && <p className="conv-card__muted">{t('care.plan.cancelBlocked')}</p>}
        </section>
      )}
    </div>
  );
}
