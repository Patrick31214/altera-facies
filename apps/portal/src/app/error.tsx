'use client';

import { Button, EmptyState } from '@af/ui';
import { usePortal } from '@/lib/portal';

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = usePortal();
  return (
    <main className="auth-screen">
      <EmptyState title={t('common.errorTitle')} description={t('errors.generic')} action={<Button onClick={reset}>{t('common.retry')}</Button>} />
    </main>
  );
}
