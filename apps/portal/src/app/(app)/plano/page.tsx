import type { Metadata } from 'next';
import { PlanList } from '@/components/plan/PlanList';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('plan.title') };
}

/** "Meu plano" (tab 20): the Beauty Plans of every clinic the patient is linked to. */
export default async function PlanPage() {
  const api = await serverApi();
  const [list, t] = await Promise.all([load(api.GET('/portal/beauty-plans', { params: { query: {} } })), getT()]);
  return (
    <div className="page">
      <div>
        <h1 className="portal-title">{t('plan.title')}</h1>
        <p className="muted">{t('plan.subtitle')}</p>
      </div>
      <PlanList plans={list?.items ?? []} />
    </div>
  );
}
