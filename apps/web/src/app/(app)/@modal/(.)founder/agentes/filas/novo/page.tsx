import { NewQueueItemLoader } from '@/features/growth/QueuesScreen';

export default function InterceptedNewQueueItem() {
  return <NewQueueItemLoader mode="intercepted" />;
}
