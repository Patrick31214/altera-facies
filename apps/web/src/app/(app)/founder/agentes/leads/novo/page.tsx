import { LeadsScreen, NewLeadLoader, leadsParamsOf } from '@/features/growth/LeadsScreen';

/** The new-lead sheet opened directly: the pipeline with the sheet over it. */
export default async function FounderNewLeadPage({ searchParams }: PageProps<'/founder/agentes/leads/novo'>) {
  return (
    <>
      <LeadsScreen params={leadsParamsOf(await searchParams)} />
      <NewLeadLoader mode="page" />
    </>
  );
}
