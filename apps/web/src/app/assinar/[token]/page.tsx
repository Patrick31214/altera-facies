import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SigningPage } from '@/features/documents/SigningPage';
import { SIGNING_TOKEN } from '@/features/documents/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  // No document data in the metadata: link previews in messaging apps show only this title.
  return {
    title: (await getT())('signing.meta'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

/** The patient's signing link (public: the unguessable token and a one-time code are the access). */
export default async function SignPage({ params }: PageProps<'/assinar/[token]'>) {
  const { token } = await params;
  if (!SIGNING_TOKEN.test(token)) notFound();
  return <SigningPage token={token} />;
}
