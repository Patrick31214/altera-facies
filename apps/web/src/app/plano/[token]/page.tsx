import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PublicPlanPage } from '@/features/beautyplan/PublicPlanPage';
import { SIGNING_TOKEN } from '@/features/documents/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  // No plan data in the metadata: link previews in messaging apps show only this title.
  return { title: (await getT())('beautyPlan.public.meta'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

/** The patient's Beauty Plan link (public: the unguessable token and a one-time code are the access). */
export default async function PlanLinkPage({ params }: PageProps<'/plano/[token]'>) {
  const { token } = await params;
  if (!SIGNING_TOKEN.test(token)) notFound();
  return <PublicPlanPage token={token} />;
}
