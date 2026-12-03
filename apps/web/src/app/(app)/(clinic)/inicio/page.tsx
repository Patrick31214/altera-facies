import type { Metadata } from 'next';
import { BriefingPage } from '@/features/briefing/BriefingPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('home.title') };
}

/** Home · Daily Briefing (screen 1). */
export default function HomePage() {
  return <BriefingPage />;
}
