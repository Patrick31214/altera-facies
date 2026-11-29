import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../lib/cx';

export interface TitleProps extends HTMLAttributes<HTMLHeadingElement> {
  level?: 1 | 2 | 3 | 4;
  /** Visual size, independent of the heading level. */
  size?: 'xl' | 'lg' | 'md' | 'sm';
  children: ReactNode;
}

/** A Cardo title. Wrap emphasis words in `<Emph>` ("Bom dia, <Emph>Dra. Marina</Emph>"). */
export function Title({ level = 2, size, className, children, ...rest }: TitleProps) {
  const Tag = `h${level}` as const;
  const visual = size ?? (level === 1 ? 'lg' : level === 2 ? 'md' : 'sm');
  return (
    <Tag {...rest} className={cx('af-title', `af-title--${visual}`, className)}>
      {children}
    </Tag>
  );
}

/** Italic emphasis words in a Cardo title (visual emphasis, no change in meaning). */
export function Emph({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx('af-emph', className)}>{children}</span>;
}

/** Small-caps section label ("AGENDA DE HOJE"). */
export function Eyebrow({
  children,
  className,
  icon,
}: {
  children: ReactNode;
  className?: string;
  icon?: ReactNode;
}) {
  return (
    <span className={cx('af-eyebrow', className)}>
      {icon && (
        <span className="af-eyebrow__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {children}
    </span>
  );
}

/** "Inter Display" figures for numbers and KPIs (Inter at optical size 32, tabular). */
export function Figure({
  children,
  className,
  size = 'md',
}: {
  children: ReactNode;
  className?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  return <span className={cx('af-display', `af-figure--${size}`, className)}>{children}</span>;
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cx('af-kbd', className)}>{children}</kbd>;
}

export interface DividerProps {
  orientation?: 'horizontal' | 'vertical';
  /** Optional centred label ("ou"). */
  label?: ReactNode;
  className?: string;
}

export function Divider({ orientation = 'horizontal', label, className }: DividerProps) {
  if (label && orientation === 'horizontal') {
    return (
      <div className={cx('af-divider', 'af-divider--label', className)} role="separator">
        <span>{label}</span>
      </div>
    );
  }
  return (
    <div
      className={cx('af-divider', `af-divider--${orientation}`, className)}
      role="separator"
      aria-orientation={orientation}
    />
  );
}
