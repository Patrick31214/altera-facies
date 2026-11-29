'use client';

import { Icon } from '@af/ui';
import { CheckCircle, EnvelopeSimple, LinkBreak, ShieldCheck } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

const ICONS = { ok: CheckCircle, mail: EnvelopeSimple, broken: LinkBreak, shield: ShieldCheck } as const;

/** A centred result inside an auth card: success, "check your e-mail", or an invalid link. */
export function AuthState({
  icon,
  tone = 'ok',
  children,
  action,
}: {
  icon: keyof typeof ICONS;
  tone?: 'ok' | 'warn';
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="auth-state" role="status">
      <span className={`auth-state__icon auth-state__icon--${tone}`}>
        <Icon icon={ICONS[icon]} size={24} />
      </span>
      {children}
      {action}
    </div>
  );
}

/** "Why is 2FA mandatory": one short paragraph with a shield. */
export function WhyTwoFactor({ children }: { children: ReactNode }) {
  return (
    <div className="auth-why">
      <span className="auth-why__icon">
        <Icon icon={ShieldCheck} size={18} />
      </span>
      <p>{children}</p>
    </div>
  );
}
