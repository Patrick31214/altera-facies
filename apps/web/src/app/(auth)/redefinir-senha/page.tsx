import type { Metadata } from 'next';
import { AuthCard } from '@/features/auth/AuthCard';
import { PasswordResetRequest } from '@/features/auth/PasswordResetRequest';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.reset.title') };
}

export default async function PasswordResetRequestPage({ searchParams }: PageProps<'/redefinir-senha'>) {
  const raw = (await searchParams).email;
  const t = await getT();
  return (
    <AuthCard title={t('auth.reset.title')} description={t('auth.reset.description')}>
      <PasswordResetRequest initialEmail={typeof raw === 'string' ? raw.slice(0, 320) : ''} />
    </AuthCard>
  );
}
