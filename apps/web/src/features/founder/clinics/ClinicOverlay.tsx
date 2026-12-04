'use client';

import { Button, Card, DatePicker, EmptyState, Field, Icon, IconButton, MetricRow, NumberInput, Pill, SegmentedControl, Select, TextInput, Toggle, ToggleRow } from '@af/ui';
import { ArrowsClockwise, FloppyDisk, Pause, Play, Prohibit, Stop, Trash, XCircle } from '@af/ui/icons';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { LIMIT_KEYS, MODULE_KEYS, WHATSAPP_OWN, WHATSAPP_PLATFORM, entitlementLabel } from '../entitlements';
import { endOfDayIso } from '../format';
import { ActionError, WithOverlay, useFmt } from '../shared';
import { ReasonModal } from '../ReasonModal';
import { KillSwitchButton } from '../spend/KillSwitchButton';
import type { BillingProvider, OrgEntitlements, OrganizationDetail, Plan, Subscription } from '../types';
import { SUB_STATUS } from './subStatus';
import type { OverrideRow } from './overrides';

export interface ClinicData {
  organizationId: string;
  org: OrganizationDetail | null;
  subscriptions: readonly Subscription[];
  entitlements: OrgEntitlements | null;
  overrides: OverrideRow[];
  plans: readonly Plan[];
  provider: BillingProvider | null;
  spendPaused: { reason: string; activatedAt: string } | null;
}

const ALL_KEYS = [...MODULE_KEYS, ...LIMIT_KEYS, WHATSAPP_PLATFORM, WHATSAPP_OWN] as const;

/** One clinic (organization) seen from the Founder console: units, subscription, features, spending, billing. */
export function ClinicOverlay({ mode, data }: { mode: 'intercepted' | 'page'; data: ClinicData }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const name = data.org?.name ?? data.subscriptions[0]?.organizationName ?? t('founder.clinics.unknown');
  const status = data.org?.status ?? 'active';
  const manageOrg = can('platform.organization.manage', { kind: 'platform' });
  const [statusOpen, setStatusOpen] = useState(false);
  const { call } = useApi();
  const live = data.subscriptions.find((s) => s.status !== 'canceled') ?? null;
  const history = data.subscriptions.filter((s) => s !== live);

  return (
    <RouteSheet
      mode={mode}
      parentHref="/founder/clinicas"
      size="xl"
      eyebrow={t('founder.clinics.title')}
      title={name}
      description={data.org ? `${data.org.slug} · ${t('founder.clinics.since', { date: fmt.dateMedium(data.org.createdAt) })}` : undefined}
      headerAside={
        <Pill tone={!data.org ? 'line' : status === 'suspended' ? 'err' : 'ok'}>
          {!data.org ? t('founder.org.status.deleted') : status === 'suspended' ? t('founder.org.status.suspended') : t('founder.org.status.active')}
        </Pill>
      }
      footer={
        manageOrg && data.org ? (
          <Button
            variant={status === 'suspended' ? 'primary' : 'danger'}
            leadingIcon={<Icon icon={status === 'suspended' ? Play : Prohibit} />}
            onClick={() => setStatusOpen(true)}
          >
            {status === 'suspended' ? t('founder.clinics.reactivate') : t('founder.clinics.suspend')}
          </Button>
        ) : undefined
      }
    >
      <WithOverlay>
        {(overlay) => (
          <div className="stack stack--lg">
            {!data.org ? (
              <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
            ) : (
              <>
                <Card eyebrow={t('founder.clinics.details')} padding="sm" variant="flat">
                  <dl className="founder-kv">
                    <dt>{t('founder.clinics.legalName')}</dt>
                    <dd>{data.org.legalName ?? '—'}</dd>
                    <dt>{t('founder.clinics.timeZone')}</dt>
                    <dd>{data.org.timeZone}</dd>
                    <dt>{t('founder.clinics.members')}</dt>
                    <dd>{fmt.int(data.org.membersCount)}</dd>
                  </dl>
                </Card>

                <Card id="unidades" eyebrow={t('founder.clinics.unitsCount', { count: data.org.clinics.length })} padding="sm" variant="flat">
                  {data.org.clinics.length === 0 ? (
                    <p className="muted small">{t('founder.clinics.noUnits')}</p>
                  ) : (
                    <div>
                      {data.org.clinics.map((u) => (
                        <MetricRow
                          key={u.id}
                          label={u.name}
                          value={[u.city, u.region, u.countryCode !== 'BR' ? u.countryCode : null].filter(Boolean).join(' · ') || '—'}
                          note={u.status === 'suspended' ? t('founder.org.status.suspended') : undefined}
                          noteTone="warn"
                        />
                      ))}
                    </div>
                  )}
                </Card>

                <SubscriptionSection organizationId={data.organizationId} live={live} history={history} plans={data.plans} onSaved={(m) => overlay.closeAfterSave(m)} />

                {live && (
                  <OverridesSection
                    subscription={live}
                    plan={data.plans.find((p) => p.id === live.planId) ?? null}
                    entitlements={data.entitlements}
                    initial={data.overrides}
                    onSaved={(m) => overlay.closeAfterSave(m)}
                  />
                )}

                <Card id="gastos" eyebrow={t('founder.clinics.spend')} padding="sm" variant="flat"
                  actions={can('platform.kill_switch.manage', { kind: 'platform' }) ? <KillSwitchButton active={!!data.spendPaused} size="sm" organization={{ id: data.organizationId, name }} /> : undefined}
                >
                  <p className="small">
                    {data.spendPaused
                      ? t('founder.clinics.spendPaused', { reason: data.spendPaused.reason, date: fmt.dateTime(data.spendPaused.activatedAt) })
                      : t('founder.clinics.spendRunning')}
                  </p>
                </Card>

                <Card id="pagamentos" eyebrow={t('founder.clinics.billing')} padding="sm" variant="flat">
                  {data.provider?.connected ? (
                    <p className="small">
                      {t('founder.clinics.providerConnected', { provider: data.provider.provider ?? '—' })}
                      {data.provider.capabilities.length ? ` · ${data.provider.capabilities.join(', ')}` : ''}
                    </p>
                  ) : (
                    <div className="stack">
                      <div className="row">
                        <Pill tone="warn" size="sm">
                          {t('founder.clinics.providerNotConnected')}
                        </Pill>
                      </div>
                      <p className="muted small">{t('founder.clinics.providerNotConnectedBody')}</p>
                    </div>
                  )}
                </Card>
              </>
            )}
            <ReasonModal
              open={statusOpen}
              onOpenChange={setStatusOpen}
              danger={status !== 'suspended'}
              title={status === 'suspended' ? t('founder.clinics.reactivateTitle', { name }) : t('founder.clinics.suspendTitle', { name })}
              description={status === 'suspended' ? t('founder.clinics.reactivateBody') : t('founder.clinics.suspendBody')}
              confirmLabel={status === 'suspended' ? t('founder.clinics.reactivate') : t('founder.clinics.suspend')}
              onConfirm={async (reason) => {
                await call((api) =>
                  api.POST('/founder/organizations/{organizationId}/status', {
                    params: { path: { organizationId: data.organizationId } },
                    body: { status: status === 'suspended' ? 'active' : 'suspended', reason },
                  }),
                );
                overlay.closeAfterSave();
              }}
            />
          </div>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}

function purchasable(plans: readonly Plan[]): Plan[] {
  const now = Date.now();
  return plans.filter(
    (p) =>
      !p.deleted &&
      p.status === 'active' &&
      (!p.availableFrom || new Date(p.availableFrom).getTime() <= now) &&
      (!p.availableUntil || new Date(p.availableUntil).getTime() > now),
  );
}

function SubscriptionSection({
  organizationId,
  live,
  history,
  plans,
  onSaved,
}: {
  organizationId: string;
  live: Subscription | null;
  history: readonly Subscription[];
  plans: readonly Plan[];
  onSaved: (message?: string) => void;
}) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const manage = can('platform.subscription.manage', { kind: 'platform' });
  const options = purchasable(plans).map((p) => ({ value: p.id, label: p.name, description: t('founder.plan.perMonth', { price: fmt.money(p.priceMonthlyCents) }) }));
  const [planId, setPlanId] = useState(live?.planId ?? options[0]?.value ?? '');
  const [cycle, setCycle] = useState<'monthly' | 'annual'>(live?.billingCycle ?? 'monthly');
  const [promo, setPromo] = useState('');
  const [trial, setTrial] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [changing, setChanging] = useState(false);
  // 'end_now' ends the subscription at the payment provider too and closes its open invoices.
  const [statusTarget, setStatusTarget] = useState<'active' | 'paused' | 'canceled' | 'end_now' | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      await call((api) =>
        api.POST('/founder/subscriptions', {
          body: { organizationId, planId, billingCycle: cycle, startTrial: trial, ...(promo.trim() ? { promoCode: promo.trim().toUpperCase() } : {}) },
        }),
      );
      onSaved(t('founder.sub.created'));
    });

  const changePlan = () =>
    run(async () => {
      if (!live) return;
      await call((api) => api.POST('/founder/subscriptions/{subscriptionId}/change-plan', { params: { path: { subscriptionId: live.id } }, body: { planId, billingCycle: cycle } }));
      onSaved(t('founder.sub.planChanged'));
    });

  const s = live ? SUB_STATUS[live.status] : undefined;

  return (
    <Card id="assinatura" eyebrow={t('founder.sub.title')} padding="sm" variant="flat">
      <div className="stack">
        {live ? (
          <>
            <div className="row row--between">
              <strong>{live.planName}</strong>
              {s && (
                <Pill size="sm" tone={s.tone}>
                  {t(s.label)}
                </Pill>
              )}
            </div>
            <div>
              <MetricRow label={t('founder.sub.cycle')} value={live.billingCycle === 'monthly' ? t('founder.sub.monthly') : t('founder.sub.annual')} />
              <MetricRow label={t('founder.sub.price')} value={fmt.money(live.unitPriceCents, live.currency)} />
              <MetricRow label={t('founder.sub.mrr')} value={fmt.money(live.mrrCents, live.currency)} />
              {live.promoCode && (
                <MetricRow
                  label={t('founder.sub.promo')}
                  value={live.promoCode}
                  note={live.discountCyclesRemaining === null ? t('founder.sub.promoForever') : t('founder.sub.promoCycles', { count: live.discountCyclesRemaining })}
                />
              )}
              {live.trialEndsAt && <MetricRow label={t('founder.sub.trialEnds')} value={fmt.dateMedium(live.trialEndsAt)} />}
              <MetricRow label={t('founder.sub.periodEnd')} value={fmt.dateMedium(live.currentPeriodEnd)} />
              <MetricRow label={t('founder.sub.started')} value={fmt.dateMedium(live.startedAt)} />
            </div>
            {manage && (
              <div className="row">
                <Button size="sm" variant="ghost" leadingIcon={<Icon icon={ArrowsClockwise} />} onClick={() => setChanging((v) => !v)} aria-expanded={changing}>
                  {t('founder.sub.changePlan')}
                </Button>
                {live.status === 'paused' ? (
                  <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Play} />} onClick={() => setStatusTarget('active')}>
                    {t('founder.sub.resume')}
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Pause} />} onClick={() => setStatusTarget('paused')}>
                    {t('founder.sub.pause')}
                  </Button>
                )}
                <Button size="sm" variant="ghost" leadingIcon={<Icon icon={XCircle} />} onClick={() => setStatusTarget('canceled')}>
                  {t('founder.sub.cancel')}
                </Button>
                <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Stop} />} onClick={() => setStatusTarget('end_now')}>
                  {t('founder.sub.endNow')}
                </Button>
              </div>
            )}
            {manage && changing && (
              <form
                className="founder-fields founder-fields--wide"
                onSubmit={(e) => {
                  e.preventDefault();
                  void changePlan();
                }}
              >
                <Field label={t('founder.sub.newPlan')}>
                  <Select value={planId} onValueChange={setPlanId} options={options} />
                </Field>
                <div className="stack">
                  <span className="af-eyebrow">{t('founder.sub.cycle')}</span>
                  <SegmentedControl
                    aria-label={t('founder.sub.cycle')}
                    value={cycle}
                    onValueChange={setCycle}
                    options={[
                      { value: 'monthly', label: t('founder.sub.monthly') },
                      { value: 'annual', label: t('founder.sub.annual') },
                    ]}
                  />
                </div>
                <div>
                  <Button type="submit" loading={busy} disabled={!planId}>
                    {t('founder.sub.applyChange')}
                  </Button>
                </div>
              </form>
            )}
          </>
        ) : manage ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <p className="muted small">{t('founder.sub.none')}</p>
            <div className="founder-fields founder-fields--wide">
              <Field label={t('founder.sub.plan')} required>
                <Select value={planId} onValueChange={setPlanId} options={options} placeholder={t('founder.sub.choosePlan')} />
              </Field>
              <Field label={t('founder.sub.promoCode')} optional hint={t('founder.sub.promoCodeHint')}>
                <TextInput value={promo} maxLength={40} spellCheck={false} onChange={(e) => setPromo(e.target.value.toUpperCase())} />
              </Field>
              <div className="stack">
                <span className="af-eyebrow">{t('founder.sub.cycle')}</span>
                <SegmentedControl
                  aria-label={t('founder.sub.cycle')}
                  value={cycle}
                  onValueChange={setCycle}
                  options={[
                    { value: 'monthly', label: t('founder.sub.monthly') },
                    { value: 'annual', label: t('founder.sub.annual') },
                  ]}
                />
              </div>
              <ToggleRow label={t('founder.sub.startTrial')} description={t('founder.sub.startTrialHint')} checked={trial} onCheckedChange={setTrial} />
            </div>
            <div>
              <Button type="submit" loading={busy} disabled={!planId}>
                {t('founder.sub.create')}
              </Button>
            </div>
          </form>
        ) : (
          <p className="muted small">{t('founder.sub.none')}</p>
        )}
        <ActionError error={error} />
        {history.length > 0 && (
          <details>
            <summary className="small">{t('founder.sub.history', { count: history.length })}</summary>
            <div>
              {history.map((h) => (
                <MetricRow
                  key={h.id}
                  label={h.planName}
                  value={`${fmt.dateMedium(h.startedAt)} – ${h.canceledAt ? fmt.dateMedium(h.canceledAt) : '…'}`}
                  note={t(SUB_STATUS[h.status]?.label ?? 'founder.sub.status.canceled')}
                />
              ))}
            </div>
          </details>
        )}
      </div>
      {live && (
        <ReasonModal
          open={statusTarget !== null}
          onOpenChange={(o) => {
            if (!o) setStatusTarget(null);
          }}
          danger={statusTarget === 'canceled' || statusTarget === 'end_now'}
          title={
            statusTarget === 'end_now' ? t('founder.sub.endNowTitle') : statusTarget === 'canceled' ? t('founder.sub.cancelTitle') : statusTarget === 'paused' ? t('founder.sub.pauseTitle') : t('founder.sub.resumeTitle')
          }
          description={
            statusTarget === 'end_now'
              ? t(live.provider ? 'founder.sub.endNowBodyProvider' : 'founder.sub.endNowBody', { provider: live.provider ?? '' })
              : statusTarget === 'canceled'
                ? t('founder.sub.cancelBody')
                : statusTarget === 'paused'
                  ? t('founder.sub.pauseBody')
                  : t('founder.sub.resumeBody')
          }
          confirmLabel={statusTarget === 'end_now' ? t('founder.sub.endNow') : statusTarget === 'canceled' ? t('founder.sub.cancel') : statusTarget === 'paused' ? t('founder.sub.pause') : t('founder.sub.resume')}
          onConfirm={async (reason) => {
            if (!statusTarget) return;
            if (statusTarget === 'end_now') await call((api) => api.POST('/founder/subscriptions/{subscriptionId}/end-now', { params: { path: { subscriptionId: live.id } }, body: { reason } }));
            else await call((api) => api.POST('/founder/subscriptions/{subscriptionId}/status', { params: { path: { subscriptionId: live.id } }, body: { status: statusTarget, reason } }));
            onSaved();
          }}
        />
      )}
    </Card>
  );
}

function OverridesSection({
  subscription,
  plan,
  entitlements,
  initial,
  onSaved,
}: {
  subscription: Subscription;
  plan: Plan | null;
  entitlements: OrgEntitlements | null;
  initial: OverrideRow[];
  onSaved: (message?: string) => void;
}) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const manage = can('platform.subscription.manage', { kind: 'platform' });
  const [rows, setRows] = useState<OverrideRow[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  const used = new Set(rows.map((r) => r.key));
  const isLimit = (k: string) => k.startsWith('limit.');
  const label = (k: string) => {
    const key = entitlementLabel(k);
    return key ? t(key) : k;
  };
  const planValue = (k: string) => {
    const e = plan?.entitlements.find((x) => x.key === k);
    if (!e || !e.enabled) return isLimit(k) ? '0' : t('founder.ent.off');
    return isLimit(k) ? (e.limitValue === null ? t('common.unlimited') : fmt.int(e.limitValue)) : t('founder.ent.on');
  };
  const nowValue = (k: string) => {
    if (!entitlements) return '—';
    if (isLimit(k)) {
      if (!(k in entitlements.limits)) return '0';
      const v = entitlements.limits[k];
      return v === null || v === undefined ? t('common.unlimited') : fmt.int(v);
    }
    return entitlements.enabled[k] ? t('founder.ent.on') : t('founder.ent.off');
  };
  const set = (i: number, patch: Partial<OverrideRow>) => setRows((list) => list.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PUT('/founder/subscriptions/{subscriptionId}/overrides', {
          params: { path: { subscriptionId: subscription.id } },
          body: {
            overrides: rows.map((r) => ({
              key: r.key,
              enabled: r.enabled,
              limitValue: isLimit(r.key) ? r.limitValue : null,
              ...(r.reason.trim() ? { reason: r.reason.trim() } : {}),
              expiresAt: endOfDayIso(r.expiresAt),
            })),
          },
        }),
      );
      onSaved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const free = ALL_KEYS.filter((k) => !used.has(k));

  return (
    <Card id="recursos" eyebrow={t('founder.ovr.title')} padding="sm" variant="flat">
      <div className="stack">
        <p className="muted small">{t('founder.ovr.body', { plan: subscription.planName })}</p>
        {rows.length === 0 && <p className="small">{t('founder.ovr.none')}</p>}
        <div className="founder-overrides">
          {rows.map((r, i) => (
            <div key={r.key} className="founder-override-row">
              <span className="founder-cell-stack">
                <strong className="small">{label(r.key)}</strong>
                <span className="muted small">{t('founder.ovr.planNow', { plan: planValue(r.key), now: nowValue(r.key) })}</span>
              </span>
              <Toggle checked={r.enabled} disabled={!manage} aria-label={t('founder.ovr.enabled', { name: label(r.key) })} onCheckedChange={(v) => set(i, { enabled: v })} />
              {isLimit(r.key) ? (
                <NumberInput
                  aria-label={t('founder.ovr.limit', { name: label(r.key) })}
                  value={r.limitValue}
                  min={0}
                  placeholder={t('common.unlimited')}
                  disabled={!manage || !r.enabled}
                  onValueChange={(v) => set(i, { limitValue: v })}
                />
              ) : (
                <span />
              )}
              <TextInput aria-label={t('founder.ovr.reason', { name: label(r.key) })} placeholder={t('founder.ovr.reasonPlaceholder')} value={r.reason} maxLength={300} disabled={!manage} onChange={(e) => set(i, { reason: e.target.value })} />
              <span className="founder-cell-actions">
                <DatePicker aria-label={t('founder.ovr.expires', { name: label(r.key) })} value={r.expiresAt} disabled={!manage} size="sm" onValueChange={(v) => set(i, { expiresAt: v })} />
                {manage && <IconButton icon={<Icon icon={Trash} />} size="sm" aria-label={t('founder.ovr.remove', { name: label(r.key) })} onClick={() => setRows((list) => list.filter((_, j) => j !== i))} />}
              </span>
            </div>
          ))}
        </div>
        {manage && (
          <div className="row row--between">
            <Select
              aria-label={t('founder.ovr.add')}
              placeholder={t('founder.ovr.add')}
              value=""
              size="sm"
              options={free.map((k) => ({ value: k, label: label(k) }))}
              onValueChange={(k) =>
                setRows((list) => [
                  ...list,
                  { key: k, enabled: true, limitValue: isLimit(k) ? (entitlements?.limits[k] ?? null) : null, reason: '', expiresAt: null },
                ])
              }
            />
            <Button size="sm" loading={busy} disabled={!dirty} leadingIcon={<Icon icon={FloppyDisk} />} onClick={() => void save()}>
              {t('founder.ovr.save')}
            </Button>
          </div>
        )}
        <ActionError error={error} />
      </div>
    </Card>
  );
}
