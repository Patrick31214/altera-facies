'use client';

import { Hourglass } from '@phosphor-icons/react';
import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useUiText } from '../provider/context';
import { Icon } from './Icon';

export interface SpinnerProps {
  size?: number;
  /** Accessible text; defaults to the catalog "Carregando". Pass `null` for a purely decorative spinner. */
  label?: string | null;
  className?: string;
}

/** For real waits only (never on every navigation). Announced politely. */
export function Spinner({ size = 16, label, className }: SpinnerProps) {
  const { t } = useUiText();
  const text = label === null ? null : (label ?? t.common.loading);
  return (
    <span className={cx('af-spinner', className)} role={text ? 'status' : undefined}>
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <circle
          cx="12"
          cy="12"
          r="9.5"
          fill="none"
          stroke="currentColor"
          strokeOpacity=".2"
          strokeWidth="2.5"
        />
        <path
          d="M21.5 12a9.5 9.5 0 0 0-9.5-9.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
      {text && <span className="af-visually-hidden">{text}</span>}
    </span>
  );
}

export interface SkeletonProps extends HTMLAttributes<HTMLSpanElement> {
  width?: number | string;
  height?: number | string;
  radius?: 'sm' | 'md' | 'pill' | 'circle';
}

/** A shimmering placeholder block. Decorative: wrap loading regions in `aria-busy` with a status text. */
export function Skeleton({
  width = '100%',
  height = 14,
  radius = 'sm',
  className,
  style,
  ...rest
}: SkeletonProps) {
  return (
    <span
      {...rest}
      aria-hidden="true"
      className={cx('af-skeleton', `af-skeleton--${radius}`, className)}
      style={{ width, height, ...style }}
    />
  );
}

export interface SkeletonTextProps {
  lines?: number;
  /** Width of the last line. */
  lastLineWidth?: string;
  className?: string;
}

export function SkeletonText({ lines = 3, lastLineWidth = '62%', className }: SkeletonTextProps) {
  return (
    <span className={cx('af-skeleton-text', className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} height={10} width={i === lines - 1 && lines > 1 ? lastLineWidth : '100%'} />
      ))}
    </span>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  /** Defaults to the catalog "Nenhum resultado". */
  title?: ReactNode;
  description?: ReactNode;
  /** A next step (e.g. a Button that goes straight to where the user can fix it). */
  action?: ReactNode;
  /** compact (default) stays small inside widgets; roomy for whole-page states. */
  size?: 'compact' | 'roomy';
  className?: string;
}

/** Empty widgets stay small and grow as they fill — never a huge empty box. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  size = 'compact',
  className,
}: EmptyStateProps) {
  const { t } = useUiText();
  return (
    <div className={cx('af-empty', `af-empty--${size}`, className)}>
      {icon && (
        <span className="af-empty__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="af-empty__body">
        <p className="af-empty__title">{title ?? t.common.noResults}</p>
        {description && <p className="af-empty__desc">{description}</p>}
      </div>
      {action && <div className="af-empty__action">{action}</div>}
    </div>
  );
}

export interface ComingSoonProps {
  /** Defaults to the catalog "Em breve". */
  label?: string;
  /** Optional one-line explanation (inline/card variants). */
  description?: ReactNode;
  /** pill: a small tag (e.g. beside a nav item); inline: icon + text; card: a compact bordered note. */
  variant?: 'pill' | 'inline' | 'card';
  className?: string;
}

/**
 * The "Em breve" state — only where the engine is not built yet (law 14), never for something that is built
 * but empty. Always compact.
 */
export function ComingSoon({ label, description, variant = 'pill', className }: ComingSoonProps) {
  const { t } = useUiText();
  const text = label ?? t.common.comingSoon;
  if (variant === 'pill') {
    return (
      <span className={cx('af-pill', 'af-pill--line', 'af-pill--sm', 'af-soon-pill', className)}>{text}</span>
    );
  }
  return (
    <div className={cx('af-soon', `af-soon--${variant}`, className)}>
      <Icon icon={Hourglass} size={16} className="af-soon__icon" />
      <div>
        <p className="af-soon__label">{text}</p>
        {description && <p className="af-soon__desc">{description}</p>}
      </div>
    </div>
  );
}
