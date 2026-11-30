import { PlansOverlayLoader, SubscriptionScreen } from '@/features/billing/BillingScreens';

export default async function PlansPage({ searchParams }: PageProps<'/assinatura/planos'>) {
  const ref = (await searchParams).ref;
  return (
    <>
      <SubscriptionScreen />
      <PlansOverlayLoader mode="page" referralCode={typeof ref === 'string' ? ref.slice(0, 80) : null} />
    </>
  );
}
