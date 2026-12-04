'use client';

import { Button, Emph, EmptyState, Icon, PillTabs, TopBar } from '@af/ui';
import { Gift, Plus, Ticket, Trash } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../shared';
import { PlanStatusPill } from '../PlanStatusPill';
import type { Plan, PromoCode, PromoLink, UsageMeter } from '../types';
import { lazyView } from '@/lib/lazy';
import { plansHref, usePendingRefresh, type PlansViewKey } from './planNav';
import { CodesCard, PromoPlansCard, ReferralCard } from './PlansSideDeferred';
import '../founder.css';

/* The plan editor: server-rendered, its code hydrates as its own chunk (first-load budget). */
const PlanEditor = lazyView(() => import('./PlanEditor').then((m) => m.PlanEditor));

export interface PlansViewProps {
  view: PlansViewKey;
  /** Every plan that is not in the trash (current and archived). */
  plans: readonly Plan[];
  /** The trash, loaded only on the "lixeira" view. */
  deleted: readonly Plan[] | null;
  selected: Plan | null;
  codes: readonly PromoCode[] | null;
  links: readonly PromoLink[];
  meters: readonly UsageMeter[];
}

/** Screen 15: Founder · plans and promotions builder. */
export function PlansView({ view, plans, deleted, selected, codes, links, meters }: PlansViewProps) {
  const { t, can } = useApp();
  const router = useRouter();
  const fmt = useFmt();
  usePendingRefresh(`${usePathname()}?${useSearchParams().toString()}`);
  const current = plans.filter((p) => p.status !== 'archived');
  const archived = plans.filter((p) => p.status === 'archived');
  const list = view === 'lixeira' ? (deleted ?? []) : view === 'arquivados' ? archived : current;
  const subscribers = plans.reduce((a, p) => a + p.liveSubscriptions, 0);
  const managePlans = can('platform.plan.manage', { kind: 'platform' });
  const managePromos = can('platform.promo.manage', { kind: 'platform' });

  return (
    <div className="page">
      <TopBar
        title={
          <>
            {t('founder.plans.titleA')} <Emph>{t('founder.plans.titleB')}</Emph>
          </>
        }
        subtitle={t('founder.plans.subtitle', { plans: fmt.int(current.length), clinics: fmt.int(subscribers) })}
        actions={
          <div className="topbar-actions">
            {managePromos && (
              <Button variant="ghost" leadingIcon={<Icon icon={Ticket} />} href="/founder/planos/codigos/novo">
                {t('founder.plans.newCode')}
              </Button>
            )}
            {managePlans && (
              <Button variant="ghost" leadingIcon={<Icon icon={Gift} />} href="/founder/planos/promocao/nova">
                {t('founder.plans.newPromotion')}
              </Button>
            )}
            {managePlans && (
              <Button leadingIcon={<Icon icon={Plus} />} href="/founder/planos/novo">
                {t('founder.plans.newPlan')}
              </Button>
            )}
            <FounderTopActions />
          </div>
        }
      />

      <div className="founder-plans">
        <nav className="stack" aria-label={t('founder.plans.listLabel')}>
          <PillTabs
            aria-label={t('founder.plans.views')}
            size="sm"
            value={view}
            onValueChange={(v) => router.push(plansHref(v as PlansViewKey), { scroll: false })}
            items={[
              { value: 'atuais', label: t('founder.plans.view.current'), count: current.length },
              { value: 'arquivados', label: t('founder.plans.view.archived'), count: archived.length },
              { value: 'lixeira', label: t('founder.plans.view.trash'), icon: <Icon icon={Trash} /> },
            ]}
          />
          {list.length === 0 ? (
            <EmptyState
              size="compact"
              title={view === 'lixeira' ? t('founder.plans.emptyTrash') : view === 'arquivados' ? t('founder.plans.emptyArchived') : t('founder.plans.empty')}
            />
          ) : (
            <ul className="founder-plan-list">
              {list.map((p) => (
                <li key={p.id}>
                  <Link
                    href={plansHref(view, p.id)}
                    scroll={false}
                    className="founder-plan-card"
                    aria-current={selected?.id === p.id ? 'page' : undefined}
                    data-plan-card={p.name}
                  >
                    <span className="founder-plan-card__head">
                      <span>{p.name}</span>
                      <PlanStatusPill plan={p} />
                    </span>
                    <span className="founder-plan-card__price">
                      {fmt.money(p.priceMonthlyCents)}
                      <small>{t('founder.plans.perMonthShort')}</small>
                    </span>
                    <span className="founder-plan-card__meta">
                      {[p.description, t(p.liveSubscriptions === 1 ? 'founder.plans.clinicsCountOne' : 'founder.plans.clinicsCount', { count: fmt.int(p.liveSubscriptions) })].filter(Boolean).join(' · ')}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">{t('common.trashNote')}</p>
        </nav>

        <div>
          {selected ? (
            <PlanEditor key={`${selected.id}:${selected.updatedAt}:${String(selected.deleted)}`} plan={selected} plans={plans} meters={meters} view={view} />
          ) : (
            <EmptyState
              title={t('founder.plans.noSelection')}
              description={t('founder.plans.noSelectionBody')}
              action={
                managePlans ? (
                  <Button leadingIcon={<Icon icon={Plus} />} href="/founder/planos/novo">
                    {t('founder.plans.newPlan')}
                  </Button>
                ) : undefined
              }
            />
          )}
        </div>

        <aside className="founder-plans__side stack" aria-label={t('founder.plans.sideLabel')}>
          {codes && <CodesCard codes={codes} links={links} newCodeHref="/founder/planos/codigos/novo" />}
          <PromoPlansCard plans={plans} view={view} />
          <ReferralCard />
        </aside>
      </div>
    </div>
  );
}
