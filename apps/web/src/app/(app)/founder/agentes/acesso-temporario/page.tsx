import { AgentsScreen, TemporaryAccessLoader, agentsParamsOf } from '@/features/growth/AgentsScreen';

/** Temporary access opened directly: the agents page with the sheet over it. */
export default async function FounderTemporaryAccessPage({
  searchParams,
}: PageProps<'/founder/agentes/acesso-temporario'>) {
  return (
    <>
      <AgentsScreen params={agentsParamsOf(await searchParams)} />
      <TemporaryAccessLoader mode="page" />
    </>
  );
}
