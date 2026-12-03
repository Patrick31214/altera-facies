import { LeadOverlayLoader, LeadsScreen, leadsParamsOf } from '@/features/growth/LeadsScreen';

/** A lead opened directly (shared link, notification): the pipeline with the lead's sheet over it. */
export default async function FounderLeadPage({
  params,
  searchParams,
}: PageProps<'/founder/agentes/leads/[leadId]'>) {
  const { leadId } = await params;
  return (
    <>
      <LeadsScreen params={leadsParamsOf(await searchParams)} />
      <LeadOverlayLoader mode="page" leadId={leadId} />
    </>
  );
}
