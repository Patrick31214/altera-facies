import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SignIn } from '@/components/auth/SignIn';
import { getPortalSession, serverApi, unwrap } from '@/lib/api/server';
import { safeNext } from '@/lib/auth-flow';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.title') };
}

/** Sign-in: a one-time code by WhatsApp or e-mail, or a passkey (law 7). */
export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  if (await getPortalSession()) redirect(next);
  const api = await serverApi();
  const options = await unwrap(api.GET('/portal/auth/options'));
  return <SignIn options={options} next={next} />;
}
