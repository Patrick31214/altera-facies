import { PlansOverlayLoader } from '@/features/billing/BillingScreens/PlansOverlayLoader';

export default async function InterceptedPlans({ searchParams }: PageProps<'/assinatura/planos'>) {
  const ref = (await searchParams).ref;
  return <PlansOverlayLoader mode="intercepted" referralCode={typeof ref === 'string' ? ref.slice(0, 80) : null} />;
}
