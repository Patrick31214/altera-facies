import { ApiError } from '@af/sdk';
import { Button } from '@af/ui';
import type { Metadata } from 'next';
import { AuthCard } from '@/features/auth/AuthCard';
import { PasswordResetComplete, ResetLinkInvalid } from '@/features/auth/PasswordResetComplete';
import { getSession, serverApi, unwrap } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.reset.newTitle') };
}

async function loadInfo(token: string) {
  const [api, session] = await Promise.all([serverApi(), getSession()]);
  // A signed-in visitor's cookie makes this a session request: send its CSRF token too.
  const headers = session ? { 'x-csrf-token': session.csrfToken } : undefined;
  return unwrap(api.POST('/auth/password-reset/info', { body: { token }, headers }));
}

type Outcome =
  | { kind: 'ok'; info: Awaited<ReturnType<typeof loadInfo>> }
  | { kind: 'invalid' }
  | { kind: 'error'; message: string };

async function check(token: string): Promise<Outcome> {
  if (token.length < 20 || token.length > 200) return { kind: 'invalid' };
  try {
    return { kind: 'ok', info: await loadInfo(token) };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    if (error.code === 'rate_limited') return { kind: 'error', message: error.message };
    return { kind: 'invalid' };
  }
}

/** Opens a reset link: checks it (and prepares a passkey challenge), then the new password form. */
export default async function PasswordResetPage({ params }: PageProps<'/redefinir-senha/[token]'>) {
  const { token } = await params;
  const [t, outcome] = await Promise.all([getT(), check(token)]);
  if (outcome.kind === 'ok') {
    return (
      <AuthCard title={t('auth.reset.newTitle')} description={t('auth.reset.newDescription')}>
        <PasswordResetComplete
          token={token}
          methods={outcome.info.methods}
          passkeyOptions={outcome.info.passkeyOptions}
        />
      </AuthCard>
    );
  }
  return (
    <AuthCard title={t('auth.reset.title')}>
      {outcome.kind === 'invalid' ? (
        <ResetLinkInvalid />
      ) : (
        <div className="stack">
          <p role="alert" className="af-error-text">
            {outcome.message}
          </p>
          <Button href={`/redefinir-senha/${encodeURIComponent(token)}`} variant="ghost">
            {t('common.retry')}
          </Button>
        </div>
      )}
    </AuthCard>
  );
}
