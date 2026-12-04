import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { UnsubscribePage } from '@/features/marketing/UnsubscribePage';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('marketing.unsub.meta'), robots: { index: false, follow: false } };
}

/** The unsubscribe link of a marketing e-mail (no sign-in: the signed token is the access). */
export default async function Page({ params }: PageProps<'/descadastro/[token]'>) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) notFound();
  const api = await serverApi();
  const state = await load(api.GET('/public/marketing/unsubscribe/{token}', { params: { path: { token } } }));
  if (!state) notFound();
  return <UnsubscribePage token={token} state={state} />;
}
