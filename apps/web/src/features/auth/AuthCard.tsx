import './auth.css';
import { Card, Wordmark } from '@af/ui';
import type { ReactNode } from 'react';

/** The frame of every authentication step: brand on top, one focused card. */
export function AuthCard({
  title,
  description,
  children,
  footer,
  wide = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Wider card for steps with more content (2FA setup, recovery codes). */
  wide?: boolean;
}) {
  return (
    <div className={wide ? 'auth-card auth-card--wide' : 'auth-card'}>
      <h1 className="visually-hidden">{title}</h1>
      <div className="auth-brand">
        <Wordmark size="lg" withLogo as="p" />
      </div>
      <Card variant="raised" padding="lg" title={title}>
        <div className="stack stack--lg">
          {description ? <p className="muted">{description}</p> : null}
          {children}
        </div>
      </Card>
      {footer ? <div className="auth-footer-links">{footer}</div> : null}
    </div>
  );
}

/** After sign-in: the next screen for the returned state. */
export function nextStepFor(
  state: 'active' | 'mfa_required' | 'mfa_setup_required',
  next?: string | null,
): string {
  if (state === 'mfa_required')
    return `/entrar/verificacao${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  if (state === 'mfa_setup_required')
    return `/entrar/configurar-2fa${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  return safeNext(next);
}

/** Only same-site relative paths are followed after sign-in. */
export function safeNext(next?: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/inicio';
}

/** Masks an e-mail exactly like the API does for invitations ("b•••••@aurora.local"). */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(1, Math.min(6, local.length - 1)))}@${domain}`;
}
