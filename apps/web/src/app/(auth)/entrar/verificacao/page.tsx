import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { AuthCard } from '@/features/auth/AuthCard';
import { SignOutLink, VerifyForm } from '@/features/auth/VerifyForm';
import { getSession } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.verify.title') };
}

export default async function VerifyPage() {
  const session = await getSession();
  if (!session) redirect('/entrar');
  if (session.state === 'active') redirect('/inicio');
  if (session.state === 'pending_mfa_setup') redirect('/entrar/configurar-2fa');
  const t = await getT();
  return (
    <AuthCard title={t('auth.verify.title')} description={t('auth.verify.description')} footer={<SignOutLink label={t('auth.verify.cancel')} />}>
      <Suspense>
        <VerifyForm methods={session.mfaMethods} />
      </Suspense>
    </AuthCard>
  );
}
