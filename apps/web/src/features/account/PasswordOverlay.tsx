'use client';

import { ApiError } from '@af/sdk';
import { Field, PasswordInput, ToggleRow } from '@af/ui';
import { useId, useState } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { PasswordPolicy, passwordChecks } from '@/features/auth/PasswordPolicy';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { OverlayFooter } from './OverlayFooter';
import { plural } from './plural';

/** "Trocar senha" (/conta/seguranca/senha): current and new password, optionally ending the other sessions. */
export function PasswordOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  return (
    <RouteSheet
      mode={mode}
      parentHref="/conta#senha"
      eyebrow={t('account.security.title')}
      title={t('account.password.title')}
      description={t('account.password.description')}
      footer={
        <OverlayFooter
          formId={formId}
          busy={busy}
          disabled={!ready}
          submitLabel={t('account.password.submit')}
        />
      }
    >
      <PasswordForm formId={formId} onBusy={setBusy} onReady={setReady} />
    </RouteSheet>
  );
}

function PasswordForm({
  formId,
  onBusy,
  onReady,
}: {
  formId: string;
  onBusy: (b: boolean) => void;
  onReady: (r: boolean) => void;
}) {
  const { t, session } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const policyId = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [signOut, setSignOut] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const context = { name: session?.user.displayName, email: session?.user.email };

  const update = (c: string, n: string) => {
    const checks = passwordChecks(n, context);
    onReady(c.length > 0 && checks.length && checks.personal);
  };

  const submit = async () => {
    onBusy(true);
    setError(null);
    try {
      const r = await call((api) =>
        api.POST('/account/security/password', {
          body: { currentPassword: current, newPassword: next, signOutOtherSessions: signOut },
        }),
      );
      overlay.closeAfterSave(
        r.signedOutSessions > 0
          ? plural(
              t,
              r.signedOutSessions,
              'account.password.savedSignedOut.one',
              'account.password.savedSignedOut.other',
            )
          : undefined,
      );
    } catch (e) {
      setError(e);
      onBusy(false);
    }
  };

  const fields = fieldErrors(error);
  // A wrong current password is shown on its field, in words that fit this form.
  const wrongCurrent = error instanceof ApiError && error.code === 'invalid_credentials';
  return (
    <form
      id={formId}
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {/* Lets password managers attach the new password to the right account. */}
      <input
        type="email"
        name="username"
        autoComplete="username"
        value={session?.user.email ?? ''}
        readOnly
        hidden
      />
      <Field
        label={t('account.password.current')}
        error={wrongCurrent ? t('account.password.wrongCurrent') : fields.currentPassword}
      >
        <PasswordInput
          value={current}
          onChange={(e) => {
            setCurrent(e.target.value);
            update(e.target.value, next);
          }}
          autoComplete="current-password"
          required
        />
      </Field>
      <div className="stack">
        <Field label={t('account.password.new')} error={fields.newPassword}>
          <PasswordInput
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              update(current, e.target.value);
            }}
            autoComplete="new-password"
            aria-describedby={policyId}
            required
          />
        </Field>
        <PasswordPolicy id={policyId} password={next} name={context.name} email={context.email} />
      </div>
      <ToggleRow
        checked={signOut}
        onCheckedChange={setSignOut}
        label={t('account.password.signOutOthers')}
        description={t('account.password.signOutOthersHint')}
        togglePosition="end"
      />
      {!wrongCurrent && <ErrorText error={error} />}
    </form>
  );
}
