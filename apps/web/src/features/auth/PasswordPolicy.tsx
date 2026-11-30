'use client';

import { Icon } from '@af/ui';
import { CheckCircle, Circle } from '@phosphor-icons/react';
import { useT } from '@/lib/app-context';

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/**
 * Client-side preview of the password policy (the API is the authority: OWASP ASVS 2.1 —
 * 12+ characters, not a common password, no e-mail or name inside).
 */
export function passwordChecks(
  password: string,
  context: { name?: string | null; email?: string | null } = {},
) {
  const lower = password.toLowerCase();
  const local = context.email?.split('@')[0]?.toLowerCase() ?? '';
  const parts = (context.name ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p.length >= 4);
  const personal =
    password.length > 0 &&
    !(context.email && lower.includes(context.email.toLowerCase())) &&
    !(local.length >= 4 && lower.includes(local)) &&
    !parts.some((p) => lower.includes(p));
  return {
    length: password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX,
    personal,
  };
}

/** The policy, explained, with each rule ticking as the person types. */
export function PasswordPolicy({
  password,
  name,
  email,
  id,
}: {
  password: string;
  name?: string | null;
  email?: string | null;
  id?: string;
}) {
  const t = useT();
  const checks = passwordChecks(password, { name, email });
  const item = (ok: boolean, label: string) => (
    <li data-ok={ok}>
      <Icon icon={ok ? CheckCircle : Circle} size={16} />
      <span>
        {label}
        <span className="visually-hidden"> — {ok ? t('auth.policy.met') : t('auth.policy.notMet')}</span>
      </span>
    </li>
  );
  return (
    <ul className="policy-list" id={id} aria-label={t('auth.policy.title')}>
      {item(checks.length, t('auth.policy.length', { min: PASSWORD_MIN }))}
      {name || email ? (
        item(checks.personal, t('auth.policy.personal'))
      ) : (
        <li>
          <Icon icon={Circle} size={16} />
          <span>{t('auth.policy.personalUnknown')}</span>
        </li>
      )}
      <li>
        <Icon icon={Circle} size={16} />
        <span>{t('auth.policy.common')}</span>
      </li>
    </ul>
  );
}
