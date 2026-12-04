import { LeadsScreen } from '@/features/growth/LeadsScreen/LeadsScreen';
import { MyEarningsLoader } from '@/features/growth/LeadsScreen/MyEarningsLoader';
import { leadsParamsOf } from '@/features/growth/LeadsScreen/leadsParamsOf';

/** The agent's earnings opened directly: the pipeline with the sheet over it. */
export default async function MyEarningsPage({ searchParams }: PageProps<'/founder/agentes/meus-ganhos'>) {
  const sp = await searchParams;
  return (
    <>
      <LeadsScreen params={leadsParamsOf(sp)} />
      <MyEarningsLoader mode="page" searchParams={sp} />
    </>
  );
}
