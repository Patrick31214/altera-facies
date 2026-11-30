import { DunningOverlayLoader } from '@/features/founder/billing/FounderBillingScreen';

export default async function InterceptedDunningRule({ params }: PageProps<'/founder/cobranca/regras/[country]'>) {
  const { country } = await params;
  return <DunningOverlayLoader mode="intercepted" country={country} />;
}
