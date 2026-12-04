import { QueueSettingsLoader, QueuesScreen, queuesParamsOf } from '@/features/growth/QueuesScreen';

/** The queues' deadlines opened directly: the queues with the sheet over them. */
export default async function QueueSettingsPage({ searchParams }: PageProps<'/founder/agentes/filas/prazos'>) {
  return (
    <>
      <QueuesScreen params={queuesParamsOf(await searchParams)} />
      <QueueSettingsLoader mode="page" />
    </>
  );
}
