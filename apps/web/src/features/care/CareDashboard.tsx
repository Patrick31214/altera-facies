'use client';

import { Avatar, Button, Card, EmptyState, Icon, KpiTile, Pill, PillTabs, Skeleton, TopBar } from '@af/ui';
import { FirstAid, Heartbeat } from '@phosphor-icons/react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';
import { useWaited } from '../messaging/useRelativeTime';
import { PLAN_FILTERS, parsePlanFilter, type AlertItem, type Dashboard, type PlanItem } from './types';
import '../messaging/messaging.css';
import './care.css';

/**
 * Care AI follow-up, day 0 to day 5 (clinic side of screen 12; summary of screen 1's card):
 * who is being followed and on which day, the alerts waiting for a person (urgent first), and
 * every plan. Each item opens its follow-up over this page (`/cuidados/<id>`).
 */
export function CareDashboard() {
  const { t, selection, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const filter = parsePlanFilter(params.get('filtro'));
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [plans, setPlans] = useState<PlanItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const waited = useWaited();
  const qs = params.toString() ? `?${params.toString()}` : '';

  const load = useCallback(
    () =>
      Promise.all([
        call((api) => api.GET('/care/dashboard')),
        call((api) => api.GET('/care/plans', { params: { query: { filter, limit: 30 } } })),
      ]).then(
        ([d, p]) => {
          setDash(d);
          setPlans(p.items);
          setCursor(p.nextCursor);
        },
        () => {
          setDash(null);
          setPlans([]);
        },
      ),
    [call, filter],
  );

  // Reload when the filter changes and when a follow-up or the protocols sheet closes.
  const atDashboard = pathname === '/cuidados';
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!selection.clinicId || (!atDashboard && loadedOnce.current)) return;
    loadedOnce.current = true;
    void load();
  }, [load, selection.clinicId, atDashboard]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useChannel(
    selection.orgId && selection.clinicId ? `clinic:${selection.orgId}:${selection.clinicId}:care` : null,
    () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load(), 400);
    },
  );

  const actions = (
    <>
      {can('care.protocol.read') && (
        <Button href="/cuidados/protocolos" variant="ghost" size="sm">
          {t('care.protocols.open')}
        </Button>
      )}
      <ClinicTopActions />
    </>
  );

  if (!selection.clinicId) {
    return (
      <div className="page">
        <TopBar title={t('care.title')} actions={actions} />
        <EmptyState
          size="roomy"
          title={t('messaging.pickUnit.title')}
          description={t('messaging.pickUnit.body')}
        />
      </div>
    );
  }

  return (
    <div className="page care">
      <TopBar title={t('care.title')} subtitle={t('care.subtitle')} actions={actions} />
      {!dash ? (
        <Skeleton height={120} />
      ) : (
        <div className="care-kpis">
          <KpiTile
            label={t('care.kpi.active')}
            value={String(dash.active)}
            caption={
              dash.byDay.length
                ? dash.byDay.map((d) => `D${d.day}·${d.count}`).join('  ')
                : t('care.kpi.noneActive')
            }
          />
          <KpiTile
            label={t('care.kpi.urgent')}
            value={String(dash.alerts.urgent)}
            captionTone={dash.alerts.urgent > 0 ? 'danger' : 'muted'}
            caption={t('care.kpi.attention', { n: dash.alerts.attention })}
          />
          <KpiTile
            label={t('care.kpi.today')}
            value={`${dash.checkinsToday.sent + dash.checkinsToday.answered}/${dash.checkinsToday.scheduled + dash.checkinsToday.sent + dash.checkinsToday.answered + dash.checkinsToday.failed}`}
            caption={t('care.kpi.todayCaption', {
              answered: dash.checkinsToday.answered,
              failed: dash.checkinsToday.failed,
            })}
            captionTone={dash.checkinsToday.failed > 0 ? 'warn' : 'muted'}
          />
          <KpiTile
            label={t('care.kpi.pending')}
            value={String(dash.pendingSignature)}
            caption={
              dash.noConsent > 0
                ? t('care.kpi.noConsent', { n: dash.noConsent })
                : t('care.kpi.pendingCaption')
            }
            captionTone={dash.noConsent > 0 ? 'warn' : 'muted'}
          />
        </div>
      )}

      {dash && dash.openAlerts.length > 0 && (
        <Card eyebrow={t('care.alerts.title')} icon={<Icon icon={FirstAid} />} count={dash.openAlerts.length}>
          <ul className="care-alerts">
            {dash.openAlerts.map((a) => (
              <AlertRow key={a.id} a={a} qs={qs} waited={waited} />
            ))}
          </ul>
        </Card>
      )}

      <Card eyebrow={t('care.plans.title')} icon={<Icon icon={Heartbeat} />}>
        <PillTabs
          aria-label={t('care.plans.filter')}
          size="sm"
          value={filter}
          onValueChange={(v) => {
            const p = new URLSearchParams(params.toString());
            if (v === 'active') p.delete('filtro');
            else p.set('filtro', v);
            router.replace(`${pathname}${p.toString() ? `?${p.toString()}` : ''}`, { scroll: false });
          }}
          items={PLAN_FILTERS.map((f) => ({ value: f, label: t(`care.filter.${f}`) }))}
        />
        {plans === null && <Skeleton height={120} />}
        {plans?.length === 0 && (
          <EmptyState
            title={t('care.plans.empty')}
            description={filter === 'active' ? t('care.plans.emptyActive') : undefined}
          />
        )}
        <ul className="care-plans">
          {(plans ?? []).map((p) => (
            <li key={p.id}>
              <Link href={`/cuidados/${p.id}${qs}`} scroll={false} className="care-plan">
                <Avatar name={p.patient.name} size="md" />
                <span className="care-plan__main">
                  <span className="care-plan__name">{p.patient.name}</span>
                  <span className="conv-card__muted">
                    {p.protocol.name} · {p.responsible.name}
                  </span>
                </span>
                <span className="care-plan__side">
                  <DayDots day={p.day} status={p.status} />
                  <Pill
                    size="sm"
                    tone={
                      p.alertLevel === 'urgent'
                        ? 'err'
                        : p.alertLevel === 'attention'
                          ? 'warn'
                          : p.status === 'active'
                            ? 'ok'
                            : 'line'
                    }
                  >
                    {p.alertLevel !== 'none' ? t(`care.level.${p.alertLevel}`) : t(`care.status.${p.status}`)}
                  </Pill>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {cursor && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void call((api) =>
                api.GET('/care/plans', { params: { query: { filter, limit: 30, cursor } } }),
              ).then((r) => {
                setPlans((x) => [...(x ?? []), ...r.items]);
                setCursor(r.nextCursor);
              })
            }
          >
            {t('messaging.list.more')}
          </Button>
        )}
      </Card>
    </div>
  );
}

function AlertRow({ a, qs, waited }: { a: AlertItem; qs: string; waited: (iso: string) => string }) {
  const { t } = useApp();
  const sep = qs ? '&' : '?';
  return (
    <li>
      <Link
        href={`/cuidados/${a.planId}${qs}${sep}alerta=${a.id}`}
        scroll={false}
        className="care-alert"
        data-level={a.level}
      >
        <span className="care-alert__main">
          <span className="care-plan__name">{a.patient.name}</span>
          <span>
            {t('care.alert.line', { day: a.day, since: waited(a.createdAt) })}
            {a.categories.length > 0 &&
              ` · ${a.categories.map((c) => t(`care.category.${c}` as never)).join(', ')}`}
          </span>
          <span className="conv-card__muted">
            {a.status === 'acknowledged'
              ? t('care.alert.takenBy', { name: a.assignedTo?.name ?? '' })
              : a.escalationLevel > 0
                ? t('care.alert.escalated', { name: a.assignedTo?.name ?? '' })
                : t('care.alert.forwardedTo', { name: a.assignedTo?.name ?? '' })}
          </span>
        </span>
        <Pill size="sm" tone={a.level === 'urgent' ? 'err' : 'warn'}>
          {t(`care.level.${a.level}`)}
        </Pill>
      </Link>
    </li>
  );
}

/** D0 … D5 progress dots (the day the patient is on is highlighted). */
export function DayDots({ day, status }: { day: number; status: string }) {
  const { t } = useApp();
  const days = [0, 1, 2, 3, 4, 5];
  return (
    <span className="care-days" aria-label={t('care.dayOf', { day: Math.min(day, 5) })}>
      {days.map((d) => (
        <span
          key={d}
          className="care-days__dot"
          data-state={
            status !== 'active' && status !== 'starting'
              ? 'off'
              : d < day
                ? 'done'
                : d === day
                  ? 'now'
                  : 'next'
          }
          aria-hidden
        >
          {d === day ? `D${d}` : ''}
        </span>
      ))}
    </span>
  );
}
