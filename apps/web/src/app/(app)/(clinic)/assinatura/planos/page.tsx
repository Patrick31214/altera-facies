import { PlansOverlayLoader } from '@/features/billing/BillingScreens/PlansOverlayLoader';
import { SubscriptionScreen } from '@/features/billing/BillingScreens/SubscriptionScreen';

export default async function PlansPage({ searchParams }: PageProps<'/assinatura/planos'>) {
  const ref = (await searchParams).ref;
  return (
    <>
      <SubscriptionScreen />
      <PlansOverlayLoader mode="page" referralCode={typeof ref === 'string' ? ref.slice(0, 80) : null} />
    </>
  );
}
