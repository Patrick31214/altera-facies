import { PartnersScreen, PayoutsLoader, payoutStatusOf } from '@/features/partners/PartnersScreen';

/** Payouts to affiliates and partners (the status filter lives in the URL). */
export default async function Page({ searchParams }: PageProps<'/founder/afiliados/repasses'>) {
  const sp = await searchParams;
  return (
    <>
      <PartnersScreen kind="affiliate" />
      <PayoutsLoader mode="page" status={payoutStatusOf(sp.status)} />
    </>
  );
}
