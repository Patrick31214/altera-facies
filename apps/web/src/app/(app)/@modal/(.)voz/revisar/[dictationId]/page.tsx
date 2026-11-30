import { ReviewRoute } from '@/features/voice/routes';

export default async function Page({ params, searchParams }: PageProps<'/voz/revisar/[dictationId]'>) {
  const [{ dictationId }, sp] = await Promise.all([params, searchParams]);
  return <ReviewRoute mode="intercepted" dictationId={dictationId} searchParams={sp} />;
}
