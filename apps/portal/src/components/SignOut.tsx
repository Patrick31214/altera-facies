'use client';

import { usePwa } from '@af/pwa/react';
import { Button, useToast, type ButtonVariant } from '@af/ui';
import { useState } from 'react';
import { errorText, fullLoad, usePortal } from '@/lib/portal';

/**
 * Signs out of this device (or of every device): the API ends the session(s) and clears the
 * cookie; the offline copies of the portal on this device are removed before leaving.
 */
export function useSignOut() {
  const { t, call } = usePortal();
  const { clearUserData } = usePwa();
  const toast = useToast();
  const [busy, setBusy] = useState<'here' | 'everywhere' | null>(null);
  const run = async (scope: 'here' | 'everywhere') => {
    setBusy(scope);
    try {
      if (scope === 'here') await call((api, idem) => api.POST('/portal/auth/sign-out', { body: {}, headers: idem }));
      else await call((api, idem) => api.POST('/portal/auth/sign-out-everywhere', { body: {}, headers: idem }));
      clearUserData();
      await import('@af/pwa/offline-store').then((m) => m.clearOfflineData()).catch(() => undefined);
      fullLoad('/entrar');
    } catch (error) {
      toast.error(errorText(t, error));
      setBusy(null);
    }
  };
  return { busy, signOut: () => run('here'), signOutEverywhere: () => run('everywhere') };
}

export function SignOutButton({ variant = 'ghost', fullWidth = true }: { variant?: ButtonVariant; fullWidth?: boolean }) {
  const { t } = usePortal();
  const { busy, signOut } = useSignOut();
  return (
    <Button variant={variant} fullWidth={fullWidth} loading={busy === 'here'} onClick={() => void signOut()}>
      {t('profile.signOut')}
    </Button>
  );
}
