import { PayoutsLoader } from '@/features/partners/PartnersScreen/PayoutsLoader';
import { payoutStatusOf } from '@/features/partners/PartnersScreen/payoutStatusOf';

export default async function Intercepted({ searchParams }: PageProps<'/founder/afiliados/repasses'>) {
  return <PayoutsLoader mode="intercepted" status={payoutStatusOf((await searchParams).status)} />;
}
