import { useId, type HTMLAttributes, type ReactNode } from 'react';
import { cx } from '../lib/cx';

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** Small-caps header label ("AGENDA DE HOJE"). Names the card region for assistive tech. */
  eyebrow?: ReactNode;
  /** Icon before the eyebrow. */
  icon?: ReactNode;
  /** Count badge beside the eyebrow (e.g. 6 appointments). */
  count?: ReactNode;
  /** Right-aligned header actions (buttons, a "ver tudo" link, a pill). */
  actions?: ReactNode;
  /** Optional Cardo title under the eyebrow. */
  title?: ReactNode;
  footer?: ReactNode;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /** raised adds the warm shadow; flat drops the border (inside another surface). */
  variant?: 'default' | 'raised' | 'flat';
  as?: 'section' | 'article' | 'div';
  children?: ReactNode;
}

/** The Nacre card: white surface, 14 px radius, small-caps eyebrow header with icon, count and actions. */
export function Card({
  eyebrow,
  icon,
  count,
  actions,
  title,
  footer,
  padding = 'md',
  variant = 'default',
  as: Tag = 'section',
  className,
  children,
  ...rest
}: CardProps) {
  const id = useId();
  const headingId = eyebrow || title ? `${id}-h` : undefined;
  const hasHeader = Boolean(eyebrow || icon || count !== undefined || actions || title);
  return (
    <Tag
      {...rest}
      aria-labelledby={Tag === 'div' ? rest['aria-labelledby'] : (rest['aria-labelledby'] ?? headingId)}
      className={cx('af-card', `af-card--${variant}`, `af-card--pad-${padding}`, className)}
    >
      {hasHeader && (
        <header className="af-card__header">
          <div className="af-card__heading">
            {(eyebrow || icon) && (
              <span className="af-eyebrow" id={title ? undefined : headingId}>
                {icon && (
                  <span className="af-eyebrow__icon" aria-hidden="true">
                    {icon}
                  </span>
                )}
                {eyebrow}
              </span>
            )}
            {title && (
              <h3 className="af-card__title" id={headingId}>
                {title}
              </h3>
            )}
          </div>
          {(count !== undefined || actions) && (
            <div className="af-card__aside">
              {count !== undefined && <span className="af-count">{count}</span>}
              {actions}
            </div>
          )}
        </header>
      )}
      {children}
      {footer && <footer className="af-card__footer">{footer}</footer>}
    </Tag>
  );
}
