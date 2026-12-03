import type { Metadata } from 'next';
import { HelpScreen, helpParamsOf } from '@/features/support/help/HelpScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('support.help.title') };
}

/** Build 4 — the clinic's help page: help center, guided tour and tickets (search lives in the URL). */
export default async function HelpPage({ searchParams }: PageProps<'/ajuda'>) {
  return <HelpScreen params={helpParamsOf(await searchParams)} />;
}
