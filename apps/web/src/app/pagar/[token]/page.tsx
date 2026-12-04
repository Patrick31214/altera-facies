import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PayPage } from '@/features/payments/PayPage';
import { load, serverApi } from '@/lib/api/server';
import { getLocale, getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('pay.meta'), robots: { index: false, follow: false } };
}

/** Build 4 — the public payment page of a charge (no sign-in: the unguessable token is the access). */
export default async function PublicPayPage({ params, searchParams }: PageProps<'/pagar/[token]'>) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) notFound();
  const api = await serverApi();
  const charge = await load(api.GET('/public/pay/{token}', { params: { path: { token } } }));
  if (!charge) notFound();
  const sp = await searchParams;
  return <PayPage token={token} charge={charge} locale={await getLocale()} returned={sp.status === 'concluido'} />;
}
