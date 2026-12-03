import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { BriefingPage } from '@/features/briefing/BriefingPage';
import { mayBePartnerOnly } from '@/features/partners/portal/home';
import { getSession, load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('home.title') };
}

/** Home · Daily Briefing (screen 1). A partner-only account (no clinic) goes to its portal instead. */
export default async function HomePage() {
  const session = await getSession();
  if (session && mayBePartnerOnly(session) && (await load((await serverApi()).GET('/partner/me')))) redirect('/parceiro');
  return <BriefingPage />;
}
