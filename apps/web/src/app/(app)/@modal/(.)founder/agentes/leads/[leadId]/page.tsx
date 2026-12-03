import { LeadOverlayLoader } from '@/features/growth/LeadsScreen/LeadOverlayLoader';

export default async function InterceptedFounderLead({
  params,
}: PageProps<'/founder/agentes/leads/[leadId]'>) {
  const { leadId } = await params;
  return <LeadOverlayLoader mode="intercepted" leadId={leadId} />;
}
