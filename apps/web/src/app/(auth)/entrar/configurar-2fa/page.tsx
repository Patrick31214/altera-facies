import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthCard, safeNext } from '@/features/auth/AuthCard';
import { MfaSetup } from '@/features/auth/MfaSetup';
import { SignOutLink } from '@/features/auth/VerifyForm';
import { getSession } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.setup.title') };
}

/** Forced 2FA setup: only for sessions waiting for their first second factor. */
export default async function MfaSetupPage({ searchParams }: PageProps<'/entrar/configurar-2fa'>) {
  const raw = (await searchParams).next;
  const next = typeof raw === 'string' ? raw : null;
  const query = next ? `?next=${encodeURIComponent(next)}` : '';
  const session = await getSession();
  if (!session) redirect(`/entrar${query}`);
  if (session.state === 'active') redirect(safeNext(next));
  if (session.state === 'pending_mfa') redirect(`/entrar/verificacao${query}`);
  const t = await getT();
  return (
    <AuthCard
      wide
      title={t('auth.setup.title')}
      description={t('auth.setup.description', { name: session.user.displayName })}
      footer={<SignOutLink label={t('auth.verify.cancel')} />}
    >
      <MfaSetup next={next} email={session.user.email} />
    </AuthCard>
  );
}
