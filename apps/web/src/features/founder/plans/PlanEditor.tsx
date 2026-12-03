'use client';

import { Button, Card, Icon, Title, useToast } from '@af/ui';
import { Archive, ArrowCounterClockwise, Copy, FloppyDisk, Trash } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt } from '../shared';
import { PlanStatusPill } from '../PlanStatusPill';
import { ReasonModal } from '../ReasonModal';
import type { Plan, UsageMeter } from '../types';
import { IdentityFields, LimitsFields, ModulesGrid, PricingFields, PromoFields, WhatsappChoice } from './PlanFields';
import { bodyFromDraft, draftFromPlan, previewMarginBp, type PlanDraft } from './planDraft';

/**
 * After a change the plans screen moves to another URL (another view or plan) and must show fresh
 * server data. The refresh runs once that navigation has committed (see usePendingRefresh), never in
 * the same tick as the navigation. From an intercepted overlay, the overlay is closed first
 * (history back, so the @modal slot returns to its default) and the navigation follows.
 */
let refreshAfterNavigation = false;
let hrefAfterBack: string | null = null;

export function navigateAfterChange(router: ReturnType<typeof useRouter>, href: string): void {
  refreshAfterNavigation = true;
  router.replace(href, { scroll: false });
}

export function navigateAfterClosing(router: ReturnType<typeof useRouter>, href: string): void {
  hrefAfterBack = href;
  router.back();
}

/** Mounted by the plans screen: runs the pending navigation or refresh after the URL changed. */
export function usePendingRefresh(urlKey: string): void {
  const router = useRouter();
  useEffect(() => {
    if (hrefAfterBack) {
      const href = hrefAfterBack;
      hrefAfterBack = null;
      navigateAfterChange(router, href);
    } else if (refreshAfterNavigation) {
      refreshAfterNavigation = false;
      router.refresh();
    }
  }, [urlKey, router]);
}

export type PlansViewKey = 'atuais' | 'arquivados' | 'lixeira';

export function plansHref(view: PlansViewKey, planId?: string | null): string {
  const q = new URLSearchParams();
  if (view !== 'atuais') q.set('vista', view);
  if (planId) q.set('plano', planId);
  const s = q.toString();
  return s ? `/founder/planos?${s}` : '/founder/planos';
}

/** The centre panel of screen 15: everything about one plan, saved in place ("Alterações salvas"). */
export function PlanEditor({ plan, plans, meters, view }: { plan: Plan; plans: readonly Plan[]; meters: readonly UsageMeter[]; view: PlansViewKey }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const fmt = useFmt();
  const initial = useMemo(() => draftFromPlan(plan), [plan]);
  const [d, setD] = useState<PlanDraft>(initial);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const manage = can('platform.plan.manage', { kind: 'platform' });
  const go = (href: string) => navigateAfterChange(router, href);
  const ro = !manage || plan.deleted;
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);
  const margin = dirty ? previewMarginBp(d, meters) : plan.estimatedMarginBp;

  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run('save', async () => {
      const body = bodyFromDraft(d);
      await call((api) => api.PATCH('/founder/plans/{planId}', { params: { path: { planId: plan.id } }, body }));
      toast.success();
      router.refresh();
    });

  const duplicate = () =>
    run('duplicate', async () => {
      const copy = await call((api) => api.POST('/founder/plans/{planId}/duplicate', { params: { path: { planId: plan.id } }, body: {} }));
      toast.success(t('founder.plan.duplicated', { name: copy.name }));
      go(plansHref('atuais', copy.id));
    });

  const archive = () =>
    run('archive', async () => {
      await call((api) => api.POST('/founder/plans/{planId}/archive', { params: { path: { planId: plan.id } }, body: {} }));
      toast.success(t('founder.plan.archived'));
      go(plansHref('arquivados', plan.id));
    });

  const unarchive = () =>
    run('unarchive', async () => {
      await call((api) => api.POST('/founder/plans/{planId}/unarchive', { params: { path: { planId: plan.id } }, body: {} }));
      toast.success(t('founder.plan.unarchived'));
      go(plansHref('atuais', plan.id));
    });

  const restore = (id: string) =>
    call((api) => api.POST('/founder/plans/{planId}/restore', { params: { path: { planId: id } }, body: {} }));

  const remove = async (reason: string) => {
    await call((api) => api.POST('/founder/plans/{planId}/delete', { params: { path: { planId: plan.id } }, body: { reason } }));
    toast.success(t('founder.plan.deleted'), {
      action: {
        label: t('common.restore'),
        altText: t('founder.plan.restoreAlt', { name: plan.name }),
        onClick: () => {
          void restore(plan.id)
            .then(() => {
              toast.success(t('founder.plan.restored'));
              go(plansHref('atuais', plan.id));
            })
            .catch((e: unknown) => setError(e));
        },
      },
    });
    go(plansHref(view));
  };

  return (
    <Card padding="lg" aria-label={t('founder.plan.editorLabel', { name: plan.name })}>
      <form
        className="founder-editor"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ro && dirty) void save();
        }}
      >
        <div className="founder-editor__head">
          <Title level={2} size="lg" className="founder-editor__title">
            {plan.name} <PlanStatusPill plan={plan} />
          </Title>
          {manage && (
            <div className="row">
              {plan.deleted ? (
                <Button
                  variant="primary"
                  size="sm"
                  leadingIcon={<Icon icon={ArrowCounterClockwise} />}
                  loading={busy === 'restore'}
                  onClick={() =>
                    void run('restore', async () => {
                      await restore(plan.id);
                      toast.success(t('founder.plan.restored'));
                      go(plansHref('atuais', plan.id));
                    })
                  }
                >
                  {t('common.restore')}
                </Button>
              ) : (
                <>
                  <Button variant="ghost" size="sm" leadingIcon={<Icon icon={Copy} />} loading={busy === 'duplicate'} onClick={() => void duplicate()}>
                    {t('founder.plan.duplicate')}
                  </Button>
                  {plan.status === 'archived' ? (
                    <Button variant="ghost" size="sm" leadingIcon={<Icon icon={ArrowCounterClockwise} />} loading={busy === 'unarchive'} onClick={() => void unarchive()}>
                      {t('founder.plan.unarchive')}
                    </Button>
                  ) : (
                    <Button variant="ghost" size="sm" leadingIcon={<Icon icon={Archive} />} loading={busy === 'archive'} onClick={() => void archive()}>
                      {t('founder.plan.archive')}
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" leadingIcon={<Icon icon={Trash} />} onClick={() => setDeleting(true)}>
                    {t('common.delete')}
                  </Button>
                  <Button type="submit" size="sm" leadingIcon={<Icon icon={FloppyDisk} />} loading={busy === 'save'} disabled={!dirty}>
                    {t('common.save')}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>

        <ActionError error={error} />

        <IdentityFields d={d} set={setD} ro={ro} error={error} />
        <PricingFields d={d} set={setD} ro={ro} error={error} archived={plan.status === 'archived'} />
        {d.visibility === 'promotional' && <PromoFields d={d} set={setD} ro={ro} error={error} plans={plans.filter((p) => p.id !== plan.id)} />}
        <ModulesGrid d={d} set={setD} ro={ro} />
        <LimitsFields d={d} set={setD} ro={ro} error={error} />
        <WhatsappChoice d={d} set={setD} ro={ro} meters={meters} />

        <div className="founder-editor__foot">
          <p className="muted small">
            {t(plan.liveSubscriptions === 1 ? 'founder.plan.subscribersOne' : 'founder.plan.subscribers', { count: fmt.int(plan.liveSubscriptions) })} ·{' '}
            {t('founder.plan.marginLabel')}{' '}
            <span className={margin === null ? undefined : margin < 0 ? 'founder-margin founder-margin--negative' : margin < 3000 ? 'founder-margin founder-margin--low' : 'founder-margin'}>
              {margin === null ? t('founder.plan.marginUnknown') : fmt.pct(margin, 0)}
            </span>
            {dirty && margin !== null ? ` (${t('founder.plan.marginPreview')})` : ''}
          </p>
          <p className="muted small">{plan.deleted ? t('founder.plan.inTrash') : t('common.trashNote')}</p>
        </div>
      </form>

      <ReasonModal
        open={deleting}
        onOpenChange={setDeleting}
        danger
        title={t('founder.plan.deleteTitle', { name: plan.name })}
        description={t('common.trashNote')}
        note={plan.liveSubscriptions > 0 ? t('founder.err.hasLiveSubscriptions', { count: plan.liveSubscriptions }) : undefined}
        confirmLabel={t('common.delete')}
        onConfirm={remove}
      />
    </Card>
  );
}
