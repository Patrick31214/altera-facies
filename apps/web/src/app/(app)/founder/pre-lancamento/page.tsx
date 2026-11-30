import type { Metadata } from 'next';
import { PrelaunchScreen, prelaunchParamsOf } from '@/features/growth/PrelaunchScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('growth.prelaunch.title') };
}

/** Build 4 — the Founder's Pré-lançamento (tab, country, language and filters live in the URL). */
export default async function FounderPrelaunchPage({ searchParams }: PageProps<'/founder/pre-lancamento'>) {
  return <PrelaunchScreen params={prelaunchParamsOf(await searchParams)} />;
}
