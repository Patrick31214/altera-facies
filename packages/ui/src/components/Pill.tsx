import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../lib/cx';

export type PillTone = 'ok' | 'warn' | 'err' | 'toxin' | 'filler' | 'ink' | 'line' | 'neutral';

export interface PillProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: PillTone;
  size?: 'md' | 'sm';
  icon?: ReactNode;
  /** A leading status dot in the tone colour. */
  dot?: boolean;
  children: ReactNode;
}

/** Status pill (non-interactive): ok, warn, err, toxin, filler, ink, line, neutral. */
export function Pill({ tone = 'line', size = 'md', icon, dot, className, children, ...rest }: PillProps) {
  return (
    <span {...rest} className={cx('af-pill', `af-pill--${tone}`, `af-pill--${size}`, className)}>
      {dot && <span className="af-pill__dot" aria-hidden="true" />}
      {icon && (
        <span className="af-pill__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {children}
    </span>
  );
}
