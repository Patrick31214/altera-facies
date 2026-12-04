import type { Metadata } from 'next';
import { ReviewRoute } from '@/features/voice/routes/ReviewRoute';
import { VoicePage } from '@/features/voice/routes/VoicePage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('voice.reviewTitle') };
}

/** Opened directly: Voice Clinic with the review sheet over it. */
export default async function Page({ params, searchParams }: PageProps<'/voz/revisar/[dictationId]'>) {
  const [{ dictationId }, sp] = await Promise.all([params, searchParams]);
  return (
    <>
      <VoicePage searchParams={{ ...sp, ditado: dictationId }} />
      <ReviewRoute mode="page" dictationId={dictationId} searchParams={sp} />
    </>
  );
}
