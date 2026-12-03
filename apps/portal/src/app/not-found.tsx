import { Button, EmptyState } from '@af/ui';
import { getT } from '@/lib/locale';

export default async function NotFound() {
  const t = await getT();
  return (
    <main className="auth-screen">
      <EmptyState title={t('errors.notFound')} action={<Button href="/">{t('common.goHome')}</Button>} />
    </main>
  );
}
