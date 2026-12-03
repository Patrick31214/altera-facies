'use client';

import { Button, EmptyState } from '@af/ui';
import { useState } from 'react';
import { formatDate } from '@/lib/format';
import { usePortal } from '@/lib/portal';
import { AuthFrame } from './AuthFrame';
import { CodeStep, useSignInError, type Challenge } from './CodeStep';

interface InvitationView {
  readonly clinicName: string;
  readonly contactKind: 'phone' | 'email';
  readonly hint: string;
  readonly expiresAt: string;
}

/** Accepting a clinic's invitation: a code to the invited contact proves it is the patient's. */
export function Invitation({ token, invitation, problem }: { token: string; invitation: InvitationView | null; problem?: string }) {
  const { t, locale, call } = usePortal();
  const errorOf = useSignInError();
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!invitation) {
    return (
      <AuthFrame title={t('auth.title')}>
        <EmptyState size="compact" description={problem ?? t('invite.invalid')} action={<Button href="/entrar">{t('invite.signIn')}</Button>} />
      </AuthFrame>
    );
  }

  const requestCode = (): Promise<Challenge> => call((api) => api.POST('/portal/invitations/{token}/code', { params: { path: { token } }, body: {} }));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setChallenge(await requestCode());
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <AuthFrame title={t('invite.title', { clinic: invitation.clinicName })} note={t('auth.privacy')}>
      {challenge ? (
        <CodeStep challenge={challenge} onResend={requestCode} next="/" />
      ) : (
        <div className="stack">
          <p>{t('invite.body', { hint: invitation.hint })}</p>
          <p className="muted small">{t('invite.expiresAt', { date: formatDate(invitation.expiresAt, locale, zone) })}</p>
          {error && (
            <p className="af-error-text" role="alert">
              {error}
            </p>
          )}
          <Button fullWidth loading={busy} onClick={() => void start()}>
            {t('invite.sendCode')}
          </Button>
          <Button variant="quiet" fullWidth href="/entrar">
            {t('invite.signIn')}
          </Button>
        </div>
      )}
    </AuthFrame>
  );
}
