'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, PasswordInput, TextInput } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { setTenantCookies, useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { AuthState } from './AuthState';
import { PasswordPolicy, passwordChecks } from './PasswordPolicy';

/** An invitation that cannot be used (expired, revoked, already accepted). */
export function InvitationInvalid() {
  const t = useT();
  return (
    <AuthState
      icon="broken"
      tone="warn"
      action={
        <Button href="/entrar" variant="ghost">
          {t('auth.invite.goSignIn')}
        </Button>
      }
    >
      <p>
        <strong>{t('auth.invite.invalidTitle')}</strong>
      </p>
      <p className="muted small">{t('auth.invite.invalidBody')}</p>
    </AuthState>
  );
}

/** New account: name and password; the response opens a session that must set up 2FA next. */
export function InvitationNewAccount({
  token,
  defaultName,
  signedInAs,
}: {
  token: string;
  defaultName: string | null;
  signedInAs: string | null;
}) {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const policyId = useId();
  const [name, setName] = useState(defaultName ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [gone, setGone] = useState(false);

  if (gone) return <InvitationInvalid />;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await call((api) =>
        api.POST('/auth/invitations/accept', {
          body: { token, displayName: name.trim(), password, client: 'web' },
        }),
      );
      setTenantCookies(r.organizationId, null);
      router.replace('/entrar/configurar-2fa');
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invitation_invalid') setGone(true);
      setError(e);
      setBusy(false);
    }
  };

  const fields = fieldErrors(error);
  return (
    <form
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {signedInAs && (
        <p className="small muted">{t('auth.invite.newWhileSignedIn', { email: signedInAs })}</p>
      )}
      <Field label={t('auth.invite.name')} hint={t('auth.invite.nameHint')} error={fields.displayName}>
        <TextInput
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          minLength={2}
          maxLength={120}
          required
        />
      </Field>
      <div className="stack">
        <Field label={t('auth.invite.password')} error={fields.password}>
          <PasswordInput
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            aria-describedby={policyId}
            required
          />
        </Field>
        <PasswordPolicy id={policyId} password={password} name={name} />
      </div>
      <ErrorText error={error} />
      <Button
        type="submit"
        loading={busy}
        disabled={name.trim().length < 2 || !passwordChecks(password, { name }).length}
      >
        {t('auth.invite.create')}
      </Button>
      <p className="small muted">{t('auth.invite.nextStep')}</p>
    </form>
  );
}

/** Existing account, signed in as the invited person: one click joins the organization. */
export function InvitationAcceptExisting({ token }: { token: string }) {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [gone, setGone] = useState(false);
  if (gone) return <InvitationInvalid />;
  return (
    <div className="stack">
      <ErrorText error={error} />
      <Button
        loading={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          void call((api) => api.POST('/auth/invitations/accept', { body: { token, client: 'web' } }))
            .then((r) => {
              if (r.organizationId) setTenantCookies(r.organizationId, null);
              router.replace('/inicio');
              router.refresh();
            })
            .catch((e: unknown) => {
              if (e instanceof ApiError && e.code === 'invitation_invalid') setGone(true);
              setError(e);
              setBusy(false);
            });
        }}
      >
        {t('auth.invite.accept')}
      </Button>
    </div>
  );
}

/** Signed in as someone else: sign out, then sign in with the invited account and come back. */
export function InvitationSwitchAccount({ token }: { token: string }) {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="ghost"
      loading={busy}
      onClick={() => {
        setBusy(true);
        void call((api) => api.POST('/auth/sign-out', { body: {} }))
          .catch(() => undefined)
          .finally(() => {
            router.replace(`/entrar?next=${encodeURIComponent(`/convite/${token}`)}`);
            router.refresh();
          });
      }}
    >
      {t('auth.invite.switchAccount')}
    </Button>
  );
}
