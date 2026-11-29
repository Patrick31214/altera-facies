'use client';

import { Button, EmptyState } from '@af/ui';
import { useT } from '@/lib/app-context';

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT();
  return (
    <main className="auth-screen">
      <EmptyState title={t('common.errorTitle')} description={t('common.errorBody')} action={<Button onClick={reset}>{t('common.retry')}</Button>} />
    </main>
  );
}
