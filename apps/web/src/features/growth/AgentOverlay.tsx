'use client';

import { Button, Card, Field, NumberInput, Pill, Select, TextInput, useToast } from '@af/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import { AgentMoneyCards } from './AgentPayouts';
import type { Agent, Hierarchy, Performance } from '../founder/types';
import './growth.css';

type Perf = Performance['agents'][number];
type Kind = Agent['kind'];
type Level = Agent['level'];

/** An agent's sheet: profile (region, commission, manager), demo account, commissions and payouts, target and performance. */
export function AgentOverlay({
  mode,
  agent,
  agents,
  team,
  performance,
  period,
}: {
  mode: 'intercepted' | 'page';
  agent: Agent | null;
  agents: readonly Agent[];
  team: Hierarchy['items'];
  performance: Perf | null;
  period: { from: string; to: string };
}) {
  const { t } = useApp();
  const search = useSearchParams();
  const qs = search.toString();
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/founder/agentes${qs ? `?${qs}` : ''}`}
      size="lg"
      eyebrow={t('growth.agents.edit')}
      title={agent ? agent.name : t('growth.agents.new')}
      description={
        agent ? [agent.region, t(`growth.agents.kind.${agent.kind}`)].filter(Boolean).join(' · ') : undefined
      }
      headerAside={
        agent ? (
          <Pill tone={agent.status === 'active' ? 'ok' : 'warn'}>
            {t(`growth.agents.status.${agent.status}`)}
          </Pill>
        ) : undefined
      }
    >
      <div className="stack stack--lg">
        {agent && <AgentExtras agent={agent} performance={performance} period={period} />}
        <AgentForm agent={agent} agents={agents} team={team} />
      </div>
    </RouteSheet>
  );
}

function AgentForm({
  agent,
  agents,
  team,
}: {
  agent: Agent | null;
  agents: readonly Agent[];
  team: Hierarchy['items'];
}) {
  const { t, can } = useApp();
  const { call } = useApi();
  const manage = can('platform.agent.manage', { kind: 'platform' });
  const candidates = team.filter((m) => m.level !== 'founder' && !agents.some((a) => a.userId === m.userId));
  const [userId, setUserId] = useState(agent?.userId ?? candidates[0]?.userId ?? '');
  const [kind, setKind] = useState<Kind>(agent?.kind ?? 'autonomous');
  const [level, setLevel] = useState<Level>(agent?.level ?? 'agent');
  const [manager, setManager] = useState<string>(agent?.managerUserId ?? '');
  const [countries, setCountries] = useState((agent?.countries ?? []).join(', '));
  const [region, setRegion] = useState(agent?.region ?? '');
  const [pct, setPct] = useState<number | null>(agent ? agent.commissionBp / 100 : 15);
  const [months, setMonths] = useState<number | null>(agent?.commissionMonths ?? 12);
  const [status, setStatus] = useState<Agent['status']>(agent?.status ?? 'active');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const managers = agents.filter((a) => a.userId !== userId && (a.level === 'manager' || a.level === 'lead'));

  return (
    <WithOverlay>
      {(overlay) => (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void (async () => {
              setBusy(true);
              setError(null);
              try {
                await call((api) =>
                  api.PUT('/founder/agents/{userId}', {
                    params: { path: { userId } },
                    body: {
                      kind,
                      level,
                      managerUserId: manager || null,
                      countries: countries
                        .split(',')
                        .map((c) => c.trim().toUpperCase())
                        .filter(Boolean),
                      region: region.trim() || null,
                      commissionBp: Math.round((pct ?? 0) * 100),
                      commissionMonths: months ?? 0,
                      status,
                    },
                  }),
                );
                overlay.closeAfterSave();
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          <fieldset className="growth-fieldset" disabled={!manage}>
            {!agent && (
              <Field
                label={t('growth.agents.user')}
                hint={candidates.length === 0 ? t('growth.agents.noCandidates') : undefined}
                error={fieldError(t, error, 'userId')}
              >
                <Select
                  value={userId}
                  onValueChange={setUserId}
                  options={candidates.map((m) => ({ value: m.userId, label: m.name }))}
                />
              </Field>
            )}
            <div className="founder-fields">
              <Field label={t('growth.agents.kind')}>
                <Select
                  value={kind}
                  onValueChange={(v) => setKind(v)}
                  options={[
                    { value: 'autonomous', label: t('growth.agents.kind.autonomous') },
                    { value: 'employee', label: t('growth.agents.kind.employee') },
                  ]}
                />
              </Field>
              <Field label={t('growth.agents.level')}>
                <Select
                  value={level}
                  onValueChange={(v) => setLevel(v)}
                  options={(['manager', 'lead', 'agent'] as const).map((l) => ({
                    value: l,
                    label: t(`growth.agents.level.${l}`),
                  }))}
                />
              </Field>
              <Field label={t('growth.agents.manager')} error={fieldError(t, error, 'managerUserId')}>
                <Select
                  value={manager || 'none'}
                  onValueChange={(v) => setManager(v === 'none' ? '' : v)}
                  options={[
                    { value: 'none', label: t('growth.agents.noManager') },
                    ...managers.map((a) => ({ value: a.userId, label: a.name })),
                  ]}
                />
              </Field>
            </div>
            <div className="founder-fields">
              <Field
                label={t('growth.agents.countries')}
                optional
                error={fieldError(t, error, 'countries', 'countries.0')}
              >
                <TextInput
                  value={countries}
                  maxLength={200}
                  onChange={(e) => setCountries(e.target.value)}
                  placeholder="BR, PT"
                />
              </Field>
              <Field label={t('growth.agents.region')} optional>
                <TextInput value={region} maxLength={120} onChange={(e) => setRegion(e.target.value)} />
              </Field>
            </div>
            <div className="founder-fields">
              <Field label={t('growth.agents.commissionPct')} error={fieldError(t, error, 'commissionBp')}>
                <NumberInput value={pct} min={0} max={100} step={0.5} onValueChange={setPct} />
              </Field>
              <Field
                label={t('growth.agents.commissionMonths')}
                error={fieldError(t, error, 'commissionMonths')}
              >
                <NumberInput value={months} min={0} max={120} onValueChange={setMonths} />
              </Field>
              <Field label={t('growth.waitlist.col.status')}>
                <Select
                  value={status}
                  onValueChange={(v) => setStatus(v)}
                  options={[
                    { value: 'active', label: t('growth.agents.status.active') },
                    { value: 'paused', label: t('growth.agents.status.paused') },
                  ]}
                />
              </Field>
            </div>
          </fieldset>
          <ActionError error={error} />
          {manage && (
            <div className="growth-actions">
              <Button type="submit" loading={busy} disabled={!userId}>
                {t('growth.agents.save')}
              </Button>
            </div>
          )}
        </form>
      )}
    </WithOverlay>
  );
}

function AgentExtras({
  agent,
  performance,
  period,
}: {
  agent: Agent;
  performance: Perf | null;
  period: { from: string; to: string };
}) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const toast = useToast();
  const router = useRouter();
  const { call } = useApi();
  const P = { kind: 'platform' } as const;
  const manage = can('platform.agent.manage', P);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [payout, setPayout] = useState<string | null>(null);
  const target = performance?.targets.find((x) => x.metric === 'conversions');
  const [goal, setGoal] = useState<number | null>(target?.target ?? null);

  const act = async (key: string, fn: () => Promise<unknown>, message?: string) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      toast.success(message ?? t('common.saved'));
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Card eyebrow={t('growth.agents.performance')} variant="flat" padding="none">
        <div className="founder-kpis">
          <Figure
            label={t('growth.agents.perf.leads')}
            value={fmt.int(performance?.leads ?? agent.stats.openLeads)}
          />
          <Figure label={t('growth.agents.perf.demos')} value={fmt.int(performance?.demos ?? 0)} />
          <Figure
            label={t('growth.agents.perf.conversions')}
            value={
              target
                ? `${fmt.int(target.actual)} / ${fmt.int(target.target)}`
                : fmt.int(performance?.conversions ?? 0)
            }
          />
          <Figure label={t('growth.agents.perf.breaches')} value={fmt.int(performance?.slaBreaches ?? 0)} />
        </div>
      </Card>

      <Card eyebrow={t('growth.agents.demo')} variant="flat" padding="none">
        <div className="growth-toolbar">
          {agent.demo ? (
            <>
              <Pill tone={agent.demo.active ? 'ok' : 'line'}>
                {agent.demo.active ? t('growth.agents.demoActive') : t('growth.agents.demoNone')}
              </Pill>
              <span>{t('growth.agents.openDemo', { name: agent.demo.name })}</span>
              {can('platform.organization.read', P) && (
                <Button size="sm" variant="ghost" href={`/founder/clinicas/${agent.demo.organizationId}`}>
                  {t('growth.agents.seeDemo')}
                </Button>
              )}
            </>
          ) : (
            <>
              <span className="muted small">{t('growth.agents.demoHint')}</span>
              {manage && can('platform.organization.manage', P) && (
                <Button
                  size="sm"
                  variant="nacre"
                  loading={busy === 'demo'}
                  onClick={() =>
                    void act('demo', () =>
                      call((api) =>
                        api.POST('/founder/agents/{agentId}/demo', {
                          params: { path: { agentId: agent.id } },
                          body: {},
                        }),
                      ),
                    )
                  }
                >
                  {t('growth.agents.createDemo')}
                </Button>
              )}
            </>
          )}
        </div>
      </Card>

      <Card eyebrow={t('growth.agents.balance')} variant="flat" padding="none">
        {agent.stats.commission.length === 0 ? (
          <p className="muted small">{t('growth.agents.noCommission')}</p>
        ) : (
          <ul className="growth-history">
            {agent.stats.commission.map((c) => (
              <li key={c.currency}>
                <span className="growth-toolbar">
                  <strong>{fmt.money(c.availableCents, c.currency)}</strong>
                  <span className="muted small">
                    {t('growth.agents.accrued', { amount: fmt.money(c.accruedCents, c.currency) })}
                  </span>
                  {manage && c.availableCents > 0 && agent.payoutMethod === 'none' && <span className="muted small">{t('growth.payouts.method.none')}</span>}
                  {manage && c.availableCents > 0 && agent.payoutMethod !== 'none' && (
                    <span className="growth-toolbar__end">
                      <Button size="sm" variant="ghost" onClick={() => setPayout(c.currency)}>
                        {t('growth.agents.payout')}
                      </Button>
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <AgentMoneyCards agent={agent} />

      {manage && (
        <Card eyebrow={t('growth.agents.target')} variant="flat" padding="none">
          <form
            className="growth-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              if (!goal) return;
              void act('target', () =>
                call((api) =>
                  api.PUT('/founder/agents/{agentId}/targets', {
                    params: { path: { agentId: agent.id } },
                    body: {
                      periodStart: period.from,
                      periodEnd: period.to,
                      metric: 'conversions',
                      target: goal,
                    },
                  }),
                ),
              );
            }}
          >
            <Field label={t('growth.agents.target')} hideLabel>
              <NumberInput value={goal} min={1} max={10_000} onValueChange={setGoal} />
            </Field>
            <Button type="submit" size="sm" variant="ghost" loading={busy === 'target'} disabled={!goal}>
              {t('growth.agents.saveTarget')}
            </Button>
          </form>
        </Card>
      )}
      <ActionError error={error} />
      <ReasonModal
        open={payout !== null}
        onOpenChange={(o) => {
          if (!o) setPayout(null);
        }}
        title={t('growth.agents.payout')}
        description={t('growth.agents.payoutReason')}
        confirmLabel={t('growth.agents.payout')}
        onConfirm={async (reason) => {
          if (!payout) return;
          await call((api) =>
            api.POST('/founder/agents/{agentId}/payouts', {
              params: { path: { agentId: agent.id } },
              body: { currency: payout, reason },
            }),
          );
          toast.success(t('growth.agents.payoutCreated'));
          router.refresh();
        }}
      />
    </>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <span className="growth-figure">
      <span className="growth-figure__value">{value}</span>
      <span className="growth-figure__label">{label}</span>
    </span>
  );
}
