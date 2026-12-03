import { PayoutsLoader, payoutStatusOf } from '@/features/partners/PartnersScreen';

export default async function Intercepted({ searchParams }: PageProps<'/founder/afiliados/repasses'>) {
  return <PayoutsLoader mode="intercepted" status={payoutStatusOf((await searchParams).status)} />;
}
