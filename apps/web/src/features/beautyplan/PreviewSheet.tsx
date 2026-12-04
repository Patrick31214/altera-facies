'use client';

import { Button, Skeleton } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { PlanView } from './PlanView';
import type { PatientPlan } from './types';

/**
 * The patient's view of the plan, with the clinic's identity (`/pacientes/<id>/planos/<planId>/previa`,
 * `?versao=<n>` for a version already sent): the same component the patient's link renders, with
 * the buttons shown but inactive.
 */
export function PreviewSheet({ mode, patientId, planId }: { mode: 'intercepted' | 'page'; patientId: string; planId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref={`/pacientes/${patientId}/planos/${planId}`} size="xl" title={t('beautyPlan.preview.title')} description={t('beautyPlan.preview.hint')}>
      <PreviewBody planId={planId} />
    </RouteSheet>
  );
}

function PreviewBody({ planId }: { planId: string }) {
  const { t } = useApp();
  const { call } = useApi();
  const params = useSearchParams();
  const raw = Number(params.get('versao'));
  const version = Number.isInteger(raw) && raw > 0 ? raw : undefined;
  const [plan, setPlan] = useState<PatientPlan | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let live = true;
    call((api) => api.GET('/beauty-plans/{planId}/preview', { params: { path: { planId }, query: version ? { version } : {} } })).then(
      (p) => live && setPlan(p),
      (e: unknown) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [call, planId, version]);

  if (error) return <ActionError error={error} />;
  if (!plan) return <Skeleton height={520} />;
  return (
    <div className="bp-detail">
      {version && <p className="bp-note">{t('beautyPlan.preview.version', { n: version })}</p>}
      <PlanView
        plan={plan}
        actions={
          <>
            <Button variant="nacre" fullWidth disabled>
              {t('beautyPlan.public.approve')}
            </Button>
            <p className="muted small">{t('beautyPlan.preview.inactive')}</p>
          </>
        }
      />
    </div>
  );
}
