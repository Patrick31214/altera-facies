import { LeadsScreen } from '@/features/growth/LeadsScreen/LeadsScreen';
import { LeadImportLoader } from '@/features/growth/LeadsScreen/LeadImportLoader';
import { leadsParamsOf } from '@/features/growth/LeadsScreen/leadsParamsOf';

/** The lead import opened directly: the pipeline with the sheet over it. */
export default async function LeadImportPage({ searchParams }: PageProps<'/founder/agentes/leads/importar'>) {
  return (
    <>
      <LeadsScreen params={leadsParamsOf(await searchParams)} />
      <LeadImportLoader mode="page" />
    </>
  );
}
