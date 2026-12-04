import { Card, Logo } from '@af/ui';
import type { ReactNode } from 'react';

/** The frame of the public screens (sign-in, invitation): brand, a card, the privacy note. */
export function AuthFrame({ title, subtitle, note, children }: { title: ReactNode; subtitle?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <main className="auth-screen">
      <Card className="auth-card" padding="lg">
        <div className="auth-brand">
          <Logo size={40} decorative />
        </div>
        <div className="auth-heading">
          <h1 className="portal-title">{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
        </div>
        {children}
        {note && <p className="muted small auth-note">{note}</p>}
      </Card>
    </main>
  );
}
