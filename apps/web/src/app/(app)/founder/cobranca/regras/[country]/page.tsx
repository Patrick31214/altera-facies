import { DunningOverlayLoader, FounderBillingScreen } from '@/features/founder/billing/FounderBillingScreen';

export default async function DunningRulePage({ params }: PageProps<'/founder/cobranca/regras/[country]'>) {
  const { country } = await params;
  return (
    <>
      <FounderBillingScreen tab="regras" />
      <DunningOverlayLoader mode="page" country={country} />
    </>
  );
}
