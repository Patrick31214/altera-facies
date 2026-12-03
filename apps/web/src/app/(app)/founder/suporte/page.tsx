import type { Metadata } from 'next';
import { DeskScreen } from '@/features/support/desk/DeskScreen/DeskScreen';
import { deskParamsOf } from '@/features/support/desk/params';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('support.desk.title') };
}

/** Build 4 — the Founder's support center (screen 18); view, channel, search and open ticket live in the URL. */
export default async function FounderSupportPage({ searchParams }: PageProps<'/founder/suporte'>) {
  return <DeskScreen params={deskParamsOf(await searchParams)} />;
}
