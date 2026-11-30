import type { ReactNode } from 'react';
import './network.css';

/** An inline notice (ok, warn, danger or neutral) with an optional title — Build 4 screens. */
export function Notice({ tone = 'neutral', title, children, role }: { tone?: 'ok' | 'warn' | 'danger' | 'neutral'; title?: ReactNode; children?: ReactNode; role?: 'status' | 'alert' }) {
  return (
    <div className={`nw-notice nw-notice--${tone}`} role={role ?? (tone === 'danger' ? 'alert' : 'status')}>
      {title ? <strong className="nw-notice__title">{title}</strong> : null}
      {children ? <div className="nw-notice__body">{children}</div> : null}
    </div>
  );
}
