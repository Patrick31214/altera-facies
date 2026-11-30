import { ApiError } from '@af/sdk';
import { Button } from '@af/ui';
import type { Metadata } from 'next';
import { AuthCard, maskEmail } from '@/features/auth/AuthCard';
import {
  InvitationAcceptExisting,
  InvitationInvalid,
  InvitationNewAccount,
  InvitationSwitchAccount,
} from '@/features/auth/InvitationAccept';
import { getSession, serverApi, unwrap } from '@/lib/api/server';
import { getLocale, getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.invite.title') };
}

async function loadInvitation(token: string) {
  if (token.length < 20 || token.length > 200) return null;
  const [api, session] = await Promise.all([serverApi(), getSession()]);
  const headers = session ? { 'x-csrf-token': session.csrfToken } : undefined;
  try {
    return await unwrap(api.POST('/auth/invitations/info', { body: { token }, headers }));
  } catch (error) {
    if (error instanceof ApiError && error.status < 500 && error.code !== 'rate_limited') return null;
    throw error;
  }
}

/** Invitation acceptance: a new account (name + password, then 2FA) or an existing one (signed in). */
export default async function InvitationPage({ params }: PageProps<'/convite/[token]'>) {
  const { token } = await params;
  const [t, locale, session, info] = await Promise.all([
    getT(),
    getLocale(),
    getSession(),
    loadInvitation(token),
  ]);
  if (!info) {
    return (
      <AuthCard title={t('auth.invite.title')}>
        <InvitationInvalid />
      </AuthCard>
    );
  }
  const space = info.organizationName ?? t('auth.invite.platformTeam');
  const active = session?.state === 'active' ? session : null;
  const expires = new Intl.DateTimeFormat(locale, {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: active?.user.timeZone ?? 'America/Sao_Paulo',
  }).format(new Date(info.expiresAt));
  const here = `/convite/${encodeURIComponent(token)}`;
  const invited = active && maskEmail(active.user.email) === info.emailMasked ? active : null;

  return (
    <AuthCard
      wide
      title={t('auth.invite.heading', { space })}
      description={t('auth.invite.description', { inviter: info.inviterName, space })}
    >
      <dl className="auth-facts">
        <dt>{t('auth.invite.factSpace')}</dt>
        <dd>{space}</dd>
        <dt>{t('auth.invite.factInviter')}</dt>
        <dd>{info.inviterName}</dd>
        <dt>{t('auth.invite.factEmail')}</dt>
        <dd>{info.emailMasked}</dd>
        {info.title && (
          <>
            <dt>{t('auth.invite.factTitle')}</dt>
            <dd>{info.title}</dd>
          </>
        )}
        <dt>{t('auth.invite.factExpires')}</dt>
        <dd>{expires}</dd>
      </dl>
      {!info.existingAccount ? (
        <InvitationNewAccount
          token={token}
          defaultName={info.displayName}
          signedInAs={active?.user.email ?? null}
        />
      ) : invited ? (
        <div className="stack">
          <p className="small muted">
            {t('auth.invite.existingSignedIn', { name: invited.user.displayName })}
          </p>
          <InvitationAcceptExisting token={token} />
        </div>
      ) : active ? (
        <div className="stack">
          <p className="small muted">
            {t('auth.invite.otherAccount', { email: active.user.email, invited: info.emailMasked })}
          </p>
          <InvitationSwitchAccount token={token} />
        </div>
      ) : (
        <div className="stack">
          <p className="small muted">{t('auth.invite.existingSignIn', { email: info.emailMasked })}</p>
          <Button href={`/entrar?next=${encodeURIComponent(here)}`}>{t('auth.invite.signInToAccept')}</Button>
        </div>
      )}
    </AuthCard>
  );
}
