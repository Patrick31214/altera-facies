'use client';

import { Card, EmptyState, Logo } from '@af/ui';
import { usePortal } from '@/lib/portal';
import { SignOutButton } from './SignOut';

/** Signed in, but no clinic shares its portal with this person right now (all links revoked). */
export function NoClinic() {
  const { t } = usePortal();
  return (
    <main className="auth-screen">
      <Card className="auth-card" padding="lg">
        <div className="auth-brand">
          <Logo size={40} decorative />
        </div>
        <EmptyState size="compact" title={t('auth.title')} description={t('auth.noClinic')} />
        <SignOutButton />
      </Card>
    </main>
  );
}
