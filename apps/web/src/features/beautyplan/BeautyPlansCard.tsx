'use client';

import { Button, Card, EmptyState, Pill, Skeleton } from '@af/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { PAYMENT_TONE, STATUS_TONE } from './logic';
import type { Plan } from './types';
import './beautyplan.css';

/**
 * The patient's Beauty Plans in the record: status, payment, value and the way to a new plan. Each
 * row opens the plan over the record (law 11). Archived plans are behind a switch (law 3).
 */
export function BeautyPlansCard({ patientId, archivedPatient }: { patientId: string; archivedPatient: boolean }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [failed, setFailed] = useState(false);
  // Loads again whenever an overlay over the record closes (a plan created, sent, archived…).
  const own = usePathname() === `/pacientes/${patientId}`;
  const loaded = useRef(false);

  useEffect(() => {
    if (loaded.current && !own) return;
    loaded.current = true;
    let live = true;
    call((api) => api.GET('/patients/{patientId}/beauty-plans', { params: { path: { patientId }, query: { limit: 20, ...(archived ? { archived: 'true' as const } : {}) } } })).then(
      (r) => live && setPlans(r.items),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [call, patientId, archived, own]);

  if (failed) return null;
  return (
    <Card
      eyebrow={t('beautyPlan.card.title')}
      count={plans?.length || undefined}
      actions={
        <span className="bp-row">
          <Button size="sm" variant="quiet" aria-pressed={archived} onClick={() => setArchived(!archived)}>
            {archived ? t('beautyPlan.card.showLive') : t('beautyPlan.card.showArchived')}
          </Button>
          {can('plans.plan.write') && !archivedPatient && (
            <Button size="sm" variant="ghost" href={`/pacientes/${patientId}/planos/novo`}>
              {t('beautyPlan.action.new')}
            </Button>
          )}
        </span>
      }
    >
      {plans === null ? (
        <Skeleton height={96} />
      ) : plans.length === 0 ? (
        <EmptyState size="compact" title={archived ? t('beautyPlan.card.noneArchived') : t('beautyPlan.card.none')} />
      ) : (
        <ul className="bp-list">
          {plans.map((p) => (
            <li key={p.id}>
              <Link className="bp-item" href={`/pacientes/${patientId}/planos/${p.id}`} scroll={false}>
                <span className="bp-item__main">
                  <span className="bp-item__title">{p.title}</span>
                  <span className="muted small">
                    {[fmt.money(p.investment.amountCents, p.investment.currency), t('beautyPlan.detail.version', { n: p.version }), fmt.date(p.updatedAt)].join(' · ')}
                  </span>
                </span>
                <span className="bp-item__aside">
                  <Pill size="sm" tone={STATUS_TONE[p.status]} dot>
                    {t(`beautyPlan.status.${p.status}`)}
                  </Pill>
                  {p.payment.status !== 'none' && (
                    <Pill size="sm" tone={PAYMENT_TONE[p.payment.status]}>
                      {t(`beautyPlan.payment.${p.payment.status}`)}
                    </Pill>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
