import type { Metadata } from 'next';
import { VoicePage } from '@/features/voice/routes/VoicePage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('voice.title') };
}

/** Voice Clinic (screen 8): dictation becomes a structured record after a person confirms it. */
export default async function Page({ searchParams }: PageProps<'/voz'>) {
  return <VoicePage searchParams={await searchParams} />;
}
