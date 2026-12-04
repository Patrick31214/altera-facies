import { NewQueueItemLoader, QueuesScreen, queuesParamsOf } from '@/features/growth/QueuesScreen';

/** A new work item opened directly: the queues with the sheet over them. */
export default async function NewQueueItemPage({ searchParams }: PageProps<'/founder/agentes/filas/novo'>) {
  return (
    <>
      <QueuesScreen params={queuesParamsOf(await searchParams)} />
      <NewQueueItemLoader mode="page" />
    </>
  );
}
