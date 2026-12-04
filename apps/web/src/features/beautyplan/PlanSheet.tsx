'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, Field, Modal, Pill, RadioCardGroup, Select, Skeleton, Timeline, useToast } from '@af/ui';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { TFunction } from '@/i18n';
import { ReasonModal } from '../founder/ReasonModal';
import { ActionError, useFmt } from '../founder/shared';
import type { PatientSession } from '../patients/types';
import { dayLabel, eventLabel, eventState, offeredOptions, PAYMENT_TONE, planActions, STATUS_TONE } from './logic';
import { SEND_CHANNELS, type PayOption, type Plan, type PlanCharge, type PlanOverview, type SendChannel } from './types';
import './beautyplan.css';

/**
 * A Beauty Plan over the patient record (`/pacientes/<id>/planos/<planId>`): status and payment,
 * the next actions (edit, send or resend by WhatsApp, e-mail or the portal, preview, payment links,
 * cancel, archive, restore), the steps with their linked sessions (progress), the charges, the
 * versions sent (each with its signed document) and the timeline. Every action is offered to
 * whoever holds its permission; the server enforces each one.
 */
export function PlanSheet({ mode, patientId, planId }: { mode: 'intercepted' | 'page'; patientId: string; planId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref={`/pacientes/${patientId}`} size="xl" title={t('beautyPlan.detail.title')}>
      <PlanBody patientId={patientId} planId={planId} />
    </RouteSheet>
  );
}

/** Messages of the plan's failures that have a specific explanation. */
export function planFailure(t: TFunction, e: unknown): string | null {
  if (!(e instanceof ApiError)) return null;
  const reason = typeof e.details.reason === 'string' ? e.details.reason : null;
  const field = e.code === 'validation_failed' ? Object.entries(e.fields)[0] : undefined;
  if (e.code === 'permission_denied' && typeof e.details.entitlement === 'string') return t('beautyPlan.err.entitlement');
  if (e.code === 'channel_not_connected') return t('beautyPlan.err.whatsapp');
  if (e.code === 'consent_required') return t('beautyPlan.err.consent');
  if (e.code === 'messaging_window_closed') return t('beautyPlan.err.window');
  if (e.code === 'receiving_account_required') return t('beautyPlan.err.noAccount');
  if (field?.[1] === 'no_email') return t('beautyPlan.err.noEmail');
  if (field?.[1] === 'no_whatsapp') return t('beautyPlan.err.noWhatsapp');
  if (reason === 'patient_archived') return t('beautyPlan.err.patientArchived');
  if (reason === 'option_locked') return t('beautyPlan.err.optionLocked');
  if (reason === 'already_linked') return t('beautyPlan.err.alreadyLinked');
  if (reason === 'cancel_first') return t('beautyPlan.err.cancelFirst');
  if (field?.[1] === 'plan_without_steps') return t('beautyPlan.err.noSteps');
  if (field?.[1] === 'in_the_past') return t('beautyPlan.err.validityPast');
  return null;
}

function PlanBody({ patientId, planId }: { patientId: string; planId: string }) {
  const app = useApp();
  const { t, can, locale } = app;
  const { call } = useApi();
  const fmt = useFmt();
  const toast = useToast();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [overview, setOverview] = useState<PlanOverview | null>(null);
  const [sessions, setSessions] = useState<PatientSession[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [dialog, setDialog] = useState<null | 'send' | 'charge' | 'cancel' | 'archive' | { unlink: { itemId: string; sessionId: string } }>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    () =>
      Promise.all([
        call((api) => api.GET('/beauty-plans/{planId}', { params: { path: { planId } } })),
        call((api) => api.GET('/beauty-plans/{planId}/overview', { params: { path: { planId } } })),
      ]).then(
        ([p, o]) => {
          setPlan(p);
          setOverview(o);
        },
        (e: unknown) => setLoadError(e),
      ),
    [call, planId],
  );

  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (can('clinical.session.read'))
      call((api) => api.GET('/patients/{patientId}/sessions', { params: { path: { patientId }, query: { limit: 50 } } })).then(
        (r) => setSessions(r.items),
        () => setSessions([]),
      );
  }, [call, can, patientId]);

  if (loadError) return <ActionError error={loadError} />;
  if (!plan || !overview) return <Skeleton height={480} />;

  const { selection } = app;
  const target = { kind: 'clinic' as const, orgId: selection.orgId ?? '', clinicId: plan.clinicId };
  // Own-scope grants (a professional's own plans) count only on the plans they wrote.
  const mine = app.session?.user.id === plan.professionalId;
  const may = (key: string) => can(key, target) || (mine && !!app.session?.grants.some((g) => g.key === key && g.scopeType === 'own'));
  const allowed = planActions(plan);
  const money = (m: { amountCents: number; currency: string }) => fmt.money(m.amountCents, m.currency);
  const base = `/pacientes/${patientId}/planos/${planId}`;

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setError(null);
    try {
      await fn();
      toast.success(done);
      setDialog(null);
      await load();
    } catch (e) {
      const m = planFailure(t, e);
      if (m) toast.error(m);
      setError(e);
      throw e;
    }
  };

  return (
    <div className="bp-detail">
      <div className="bp-row bp-row--between">
        <div className="bp-item__main">
          <h2 className="af-title">{plan.title}</h2>
          <p className="muted small">
            {[t('beautyPlan.detail.version', { n: plan.version }), plan.sentAt ? t('beautyPlan.detail.sentOn', { date: fmt.dateTime(plan.sentAt) }) : null, plan.validUntil ? t('beautyPlan.view.validUntil', { date: dayLabel(plan.validUntil, locale, true) }) : null]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="bp-item__aside">
          {plan.archived && <Pill tone="line">{t('beautyPlan.detail.archived')}</Pill>}
          <Pill tone={STATUS_TONE[plan.status]} dot>
            {t(`beautyPlan.status.${plan.status}`)}
          </Pill>
          {plan.payment.status !== 'none' && <Pill tone={PAYMENT_TONE[plan.payment.status]}>{t(`beautyPlan.payment.${plan.payment.status}`)}</Pill>}
        </div>
      </div>

      <div className="bp-row">
        {allowed.edit && may('plans.plan.write') && (
          <Button size="sm" variant="ghost" href={`${base}/editar`}>
            {t('beautyPlan.action.edit')}
          </Button>
        )}
        <Button size="sm" variant="ghost" href={`${base}/previa`}>
          {t('beautyPlan.action.preview')}
        </Button>
        {allowed.send && may('plans.plan.send') && (
          <Button size="sm" onClick={() => setDialog('send')}>
            {allowed.resend ? t('beautyPlan.action.resend') : t('beautyPlan.action.send')}
          </Button>
        )}
        {allowed.charge && may('plans.plan.charge') && (
          <Button size="sm" variant="ghost" onClick={() => setDialog('charge')}>
            {t('beautyPlan.action.charge')}
          </Button>
        )}
        {allowed.cancel && may('plans.plan.write') && (
          <Button size="sm" variant="quiet" onClick={() => setDialog('cancel')}>
            {t('beautyPlan.action.cancel')}
          </Button>
        )}
        {allowed.archive && may('plans.plan.archive') && (
          <Button size="sm" variant="quiet" onClick={() => setDialog('archive')}>
            {t('beautyPlan.action.archive')}
          </Button>
        )}
        {allowed.restore && may('plans.plan.archive') && (
          <Button size="sm" variant="ghost" onClick={() => void run(() => call((api) => api.POST('/beauty-plans/{planId}/restore', { params: { path: { planId } }, body: {} })), t('beautyPlan.done.restored')).catch(() => undefined)}>
            {t('beautyPlan.action.restore')}
          </Button>
        )}
      </div>
      {plan.archived && plan.deletionReason && <p className="muted small">{t('beautyPlan.detail.archivedReason', { reason: plan.deletionReason })}</p>}
      {plan.status === 'draft' && plan.acceptedVersion !== null && <p className="bp-note">{t('beautyPlan.detail.revising', { n: plan.acceptedVersion })}</p>}
      <ActionError error={error && !planFailure(t, error) ? error : null} />

      <Card eyebrow={t('beautyPlan.detail.money')}>
        <div className="bp-totals">
          <div>
            <span>{t('beautyPlan.view.investment')}</span>
            <strong>{money(plan.investment)}</strong>
          </div>
          {plan.payment.option && (
            <div>
              <span>{t('beautyPlan.detail.option')}</span>
              <span>{t(`beautyPlan.option.${plan.payment.option}`)}</span>
            </div>
          )}
          {plan.payment.target && (
            <div>
              <span>{t('beautyPlan.detail.target')}</span>
              <strong>{money(plan.payment.target)}</strong>
            </div>
          )}
          <div>
            <span>{t('beautyPlan.detail.paid')}</span>
            <strong>{money(plan.payment.paid)}</strong>
          </div>
          {plan.payment.refunded.amountCents > 0 && (
            <div>
              <span>{t('beautyPlan.detail.refunded')}</span>
              <strong>{money(plan.payment.refunded)}</strong>
            </div>
          )}
        </div>
      </Card>

      <Card eyebrow={t('beautyPlan.view.steps')} count={plan.items.length}>
        <ol className="bp-list">
          {plan.items.map((i) => {
            const prog = overview.progress.find((p) => p.stepId === i.id);
            const linked = new Set(prog?.sessions.map((s) => s.id));
            const free = sessions.filter((s) => !linked.has(s.id) && s.status !== 'cancelled');
            return (
              <li key={i.id} className="bp-item">
                <div className="bp-item__main">
                  <span className="bp-item__title">
                    {i.position}. {i.title}
                  </span>
                  <span className="muted small">
                    {[i.plannedFor ? dayLabel(i.plannedFor, locale) : null, t('beautyPlan.view.sessions', { n: i.sessions }), money(i.price)].filter(Boolean).join(' · ')}
                  </span>
                  {prog && prog.sessions.length > 0 && (
                    <ul className="bp-list">
                      {prog.sessions.map((s) => (
                        <li key={s.id} className="bp-row bp-row--between small">
                          <a href={`/sessoes/${s.id}`}>{t('beautyPlan.detail.sessionOn', { date: fmt.dateTime(s.startsAt) })}</a>
                          <span className="bp-row">
                            <Pill size="sm" tone={s.status === 'completed' ? 'ok' : 'line'}>
                              {t(s.status === 'completed' ? 'beautyPlan.detail.sessionDone' : 'beautyPlan.detail.sessionOpen')}
                            </Pill>
                            {allowed.link && may('plans.plan.progress') && (
                              <Button size="sm" variant="quiet" onClick={() => setDialog({ unlink: { itemId: i.id, sessionId: s.id } })}>
                                {t('beautyPlan.action.unlink')}
                              </Button>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {allowed.link && may('plans.plan.progress') && free.length > 0 && (
                    <Select
                      size="sm"
                      aria-label={t('beautyPlan.action.link')}
                      placeholder={t('beautyPlan.action.link')}
                      value=""
                      options={free.map((s) => ({ value: s.id, label: [fmt.dateTime(s.startsAt), s.procedureSummary].filter(Boolean).join(' · ') }))}
                      onValueChange={(sessionId) =>
                        void run(
                          () => call((api) => api.POST('/beauty-plans/{planId}/steps/{itemId}/sessions', { params: { path: { planId, itemId: i.id } }, body: { sessionId } })),
                          t('beautyPlan.done.linked'),
                        ).catch(() => undefined)
                      }
                    />
                  )}
                </div>
                <Pill size="sm" tone={(prog?.sessionsDone ?? 0) >= i.sessions ? 'ok' : 'line'}>
                  {t('beautyPlan.detail.progress', { done: prog?.sessionsDone ?? 0, n: i.sessions })}
                </Pill>
              </li>
            );
          })}
        </ol>
      </Card>

      <Card eyebrow={t('beautyPlan.detail.charges')} count={overview.charges.length || undefined}>
        {overview.charges.length === 0 ? <p className="muted small">{t('beautyPlan.detail.noCharges')}</p> : <ChargeList charges={overview.charges} />}
      </Card>

      <Card eyebrow={t('beautyPlan.detail.versions')} count={overview.versions.length || undefined}>
        {overview.versions.length === 0 ? (
          <p className="muted small">{t('beautyPlan.detail.noVersions')}</p>
        ) : (
          <ul className="bp-list">
            {overview.versions.map((v) => (
              <li key={v.number} className="bp-item">
                <div className="bp-item__main">
                  <span className="bp-item__title">{t('beautyPlan.detail.version', { n: v.number })}</span>
                  <span className="muted small">
                    {[t('beautyPlan.detail.sentBy', { date: fmt.dateTime(v.sentAt), name: v.sentByName ?? '—' }), money(v.investment)].join(' · ')}
                  </span>
                  {v.supersededAt && <span className="muted small">{t('beautyPlan.detail.superseded', { date: fmt.dateTime(v.supersededAt) })}</span>}
                </div>
                <div className="bp-item__aside">
                  {v.acceptedAt && <Pill size="sm" tone="ok">{t('beautyPlan.detail.acceptedOn', { date: fmt.date(v.acceptedAt) })}</Pill>}
                  <Button size="sm" variant="quiet" href={`${base}/previa?versao=${v.number}`}>
                    {t('beautyPlan.action.view')}
                  </Button>
                  {can('documents.document.read') && (
                    <Button size="sm" variant="quiet" href={`/pacientes/${patientId}/documentos/${v.documentId}`}>
                      {t('beautyPlan.action.document')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card eyebrow={t('beautyPlan.detail.timeline')}>
        <Timeline
          density="compact"
          aria-label={t('beautyPlan.detail.timeline')}
          items={[...overview.events].reverse().map((e) => ({
            id: e.id,
            time: fmt.dateTime(e.at),
            title: t(eventLabel(e.kind), { n: e.version, channel: typeof e.data.channel === 'string' ? t(`beautyPlan.channel.${e.data.channel as SendChannel}`) : '' }),
            subtitle: e.actorType === 'patient' ? t('beautyPlan.detail.byPatient') : e.actorType === 'system' ? t('beautyPlan.detail.bySystem') : (e.actorName ?? undefined),
            state: eventState(e.kind),
          }))}
        />
      </Card>

      {dialog === 'send' && <SendModal plan={plan} onClose={() => setDialog(null)} onSend={(channel) => run(() => call((api) => api.POST('/beauty-plans/{planId}/send', { params: { path: { planId } }, body: { channel } })), t('beautyPlan.done.sent'))} />}
      {dialog === 'charge' && (
        <ChargeModal plan={plan} onClose={() => setDialog(null)} onCharge={(option, installments) => run(() => call((api) => api.POST('/beauty-plans/{planId}/charges', { params: { path: { planId } }, body: { option, installments } })), t('beautyPlan.done.charged'))} />
      )}
      <ReasonModal
        open={dialog === 'cancel'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('beautyPlan.cancel.title')}
        description={t('beautyPlan.cancel.body')}
        confirmLabel={t('beautyPlan.action.cancel')}
        danger
        onConfirm={(reason) => run(() => call((api) => api.POST('/beauty-plans/{planId}/cancel', { params: { path: { planId } }, body: { reason } })), t('beautyPlan.done.cancelled'))}
      />
      <ReasonModal
        open={dialog === 'archive'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('beautyPlan.archive.title')}
        description={t('beautyPlan.archive.body')}
        confirmLabel={t('beautyPlan.action.archive')}
        onConfirm={(reason) => run(() => call((api) => api.POST('/beauty-plans/{planId}/archive', { params: { path: { planId } }, body: { reason } })), t('beautyPlan.done.archived'))}
      />
      <ReasonModal
        open={typeof dialog === 'object' && dialog !== null}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('beautyPlan.unlink.title')}
        description={t('beautyPlan.unlink.body')}
        confirmLabel={t('beautyPlan.action.unlink')}
        onConfirm={(reason) => {
          if (typeof dialog !== 'object' || dialog === null) return Promise.resolve();
          const { itemId, sessionId } = dialog.unlink;
          return run(() => call((api) => api.POST('/beauty-plans/{planId}/steps/{itemId}/sessions/{sessionId}/unlink', { params: { path: { planId, itemId, sessionId } }, body: { reason } })), t('beautyPlan.done.unlinked'));
        }}
      />
    </div>
  );
}

const CHARGE_TONE = { open: 'warn', processing: 'warn', paid: 'ok', partially_refunded: 'neutral', refunded: 'neutral', expired: 'line', canceled: 'line', disputed: 'err' } as const;

function ChargeList({ charges }: { charges: readonly PlanCharge[] }) {
  const { t } = useApp();
  const fmt = useFmt();
  const toast = useToast();
  return (
    <ul className="bp-list">
      {charges.map((c) => (
        <li key={c.id} className="bp-item">
          <div className="bp-item__main">
            <span className="bp-item__title">{c.description}</span>
            <span className="muted small">
              {[fmt.money(c.amount.amountCents, c.amount.currency), c.installments && c.installments > 1 ? t('beautyPlan.detail.installments', { n: c.installments }) : null, c.paidAt ? t('beautyPlan.detail.paidOn', { date: fmt.dateTime(c.paidAt) }) : t('beautyPlan.detail.until', { date: fmt.date(c.expiresAt) })]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {c.lastAttemptFailed && <span className="bp-alert small">{t('beautyPlan.detail.attemptFailed')}</span>}
          </div>
          <div className="bp-item__aside">
            <Pill size="sm" tone={CHARGE_TONE[c.status]}>
              {t(`beautyPlan.charge.${c.status}`)}
            </Pill>
            {c.payUrl && (
              <Button
                size="sm"
                variant="quiet"
                onClick={() =>
                  void navigator.clipboard.writeText(c.payUrl!).then(
                    () => toast.success(t('beautyPlan.done.copied')),
                    () => toast.error(t('beautyPlan.err.copy')),
                  )
                }
              >
                {t('beautyPlan.action.copyLink')}
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function SendModal({ plan, onClose, onSend }: { plan: Plan; onClose: () => void; onSend: (channel: SendChannel) => Promise<void> }) {
  const { t } = useApp();
  const [channel, setChannel] = useState<SendChannel>(plan.sentChannel ?? 'whatsapp');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const resend = plan.status === 'sent' || plan.status === 'viewed';
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={resend ? t('beautyPlan.send.resendTitle') : t('beautyPlan.send.title')}
      description={t('beautyPlan.send.body')}
      closeLabel={t('common.close')}
      footer={
        <div className="bp-row bp-row--between">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            loading={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              onSend(channel).catch((e: unknown) => {
                setError(e);
                setBusy(false);
              });
            }}
          >
            {t('beautyPlan.action.send')}
          </Button>
        </div>
      }
    >
      <div className="bp-form">
        <Field label={t('beautyPlan.send.channel')}>
          <RadioCardGroup
            value={channel}
            onValueChange={(v) => setChannel(v)}
            options={SEND_CHANNELS.map((c) => ({ value: c, title: t(`beautyPlan.channel.${c}`), description: t(`beautyPlan.send.hint.${c}`) }))}
          />
        </Field>
        <p className="muted small">{t('beautyPlan.send.cost')}</p>
        <SendError error={error} />
      </div>
    </Modal>
  );
}

function SendError({ error }: { error: unknown }) {
  const { t } = useApp();
  if (!error) return null;
  const m = planFailure(t, error);
  return m ? (
    <p className="bp-alert" role="alert">
      {m}
    </p>
  ) : (
    <ActionError error={error} />
  );
}

function ChargeModal({ plan, onClose, onCharge }: { plan: Plan; onClose: () => void; onCharge: (option: PayOption, installments: number | null) => Promise<void> }) {
  const { t } = useApp();
  const options = offeredOptions(plan.payment.methods, plan.payment.allowPerStep, plan.items.length);
  const [option, setOption] = useState<PayOption>(plan.payment.option ?? options[0] ?? 'cash');
  const [installments, setInstallments] = useState(String(plan.payment.maxInstallments));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('beautyPlan.charge.title')}
      description={t('beautyPlan.charge.body')}
      closeLabel={t('common.close')}
      footer={
        <div className="bp-row bp-row--between">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            loading={busy}
            disabled={options.length === 0}
            onClick={() => {
              setBusy(true);
              setError(null);
              onCharge(option, option === 'card' ? Number(installments) : null).catch((e: unknown) => {
                setError(e);
                setBusy(false);
              });
            }}
          >
            {t('beautyPlan.charge.create')}
          </Button>
        </div>
      }
    >
      <div className="bp-form">
        <Field label={t('beautyPlan.charge.option')}>
          <RadioCardGroup value={option} onValueChange={(v) => setOption(v)} options={options.map((o) => ({ value: o, title: t(`beautyPlan.option.${o}`), description: t(`beautyPlan.option.${o}.hint`) }))} />
        </Field>
        {option === 'card' && plan.payment.maxInstallments > 1 && (
          <Field label={t('beautyPlan.charge.installments')}>
            <Select value={installments} onValueChange={setInstallments} options={Array.from({ length: plan.payment.maxInstallments }, (_, i) => ({ value: String(i + 1), label: `${i + 1}×` }))} />
          </Field>
        )}
        <SendError error={error} />
      </div>
    </Modal>
  );
}
