import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { AuthCard } from '@/features/auth/AuthCard';
import { SignInForm } from '@/features/auth/SignInForm';
import { getSession } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.signIn.title') };
}

export default async function SignInPage() {
  const session = await getSession();
  if (session?.state === 'active') redirect('/inicio');
  const t = await getT();
  return (
    <AuthCard title={t('auth.signIn.title')} description={t('auth.signIn.tagline')}>
      <Suspense>
        <SignInForm />
      </Suspense>
    </AuthCard>
  );
}
