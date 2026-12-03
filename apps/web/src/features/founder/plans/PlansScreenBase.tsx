import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import type { PlansViewKey } from './PlanEditor';
import type { ComponentType } from 'react';
import type { PlansViewProps } from './PlansView';

export function plansViewOf(v: string | string[] | undefined): PlansViewKey {
  return v === 'arquivados' || v === 'lixeira' ? v : 'atuais';
}

/** Loads screen 15 (plans, codes, links, usage prices) and renders it with the given view (see PlansPage and PlansBackdrop). */
export async function renderPlansScreen(PlansView: ComponentType<PlansViewProps>, { view = 'atuais', planId }: { view?: PlansViewKey; planId?: string | null } = {}) {
  const api = await serverApi();
  const [all, deleted, codes, links, prices] = await Promise.all([
    load(api.GET('/founder/plans', { params: { query: { view: 'all' } } })),
    view === 'lixeira' ? load(api.GET('/founder/plans', { params: { query: { view: 'deleted' } } })) : Promise.resolve(null),
    load(api.GET('/founder/promo-codes', { params: { query: { limit: 50 } } })),
    load(api.GET('/founder/promo-links')),
    load(api.GET('/founder/usage-prices')),
  ]);
  if (!all) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('founder.plans.meta')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  const plans = all.items;
  const trash = deleted?.items ?? null;
  const visible = view === 'lixeira' ? (trash ?? []) : view === 'arquivados' ? plans.filter((p) => p.status === 'archived') : plans.filter((p) => p.status !== 'archived');
  let selected = planId ? ([...plans, ...(trash ?? [])].find((p) => p.id === planId) ?? null) : (visible[0] ?? null);
  if (planId && !selected && /^[0-9a-f-]{36}$/i.test(planId)) {
    selected = await load(api.GET('/founder/plans/{planId}', { params: { path: { planId } } }));
  }
  return (
    <PlansView
      view={view}
      plans={plans}
      deleted={trash}
      selected={selected}
      codes={codes?.items ?? null}
      links={links?.items ?? []}
      meters={prices?.meters ?? []}
    />
  );
}
