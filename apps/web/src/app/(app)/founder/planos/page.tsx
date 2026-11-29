import type { Metadata } from 'next';
import { PlansScreen, plansViewOf } from '@/features/founder/plans/PlansScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.plans.meta') };
}

/** Screen 15: Founder · plans and promotions (view and selected plan live in the URL). */
export default async function FounderPlansPage({ searchParams }: PageProps<'/founder/planos'>) {
  const sp = await searchParams;
  return <PlansScreen view={plansViewOf(sp.vista)} planId={typeof sp.plano === 'string' ? sp.plano : null} />;
}
