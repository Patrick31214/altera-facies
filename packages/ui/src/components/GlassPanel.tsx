'use client';

import { useId, type HTMLAttributes, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { ThemeContext } from '../provider/context';

export interface GlassPanelProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** Small-caps heading ("EXPRESSÃO", "PLANEJADO PELA DRA. MARINA"). */
  eyebrow?: ReactNode;
  actions?: ReactNode;
  padding?: 'sm' | 'md';
  /** Stronger blur and tint for busy backgrounds (live camera). */
  intensity?: 'soft' | 'strong';
  children?: ReactNode;
}

/**
 * Dark glass panel for AR and 3D (screens 2, 7, 13). Always theatre-themed, whatever the page theme, so its
 * content and any overlay opened from it use the dark tokens.
 */
export function GlassPanel({
  eyebrow,
  actions,
  padding = 'md',
  intensity = 'soft',
  className,
  children,
  ...rest
}: GlassPanelProps) {
  const id = useId();
  return (
    <ThemeContext.Provider value="theatre">
      <section
        {...rest}
        data-theme="theatre"
        aria-labelledby={eyebrow ? `${id}-h` : rest['aria-labelledby']}
        className={cx('af-glass', `af-glass--${intensity}`, `af-glass--pad-${padding}`, className)}
      >
        {(eyebrow || actions) && (
          <header className="af-glass__header">
            {eyebrow && (
              <span className="af-eyebrow" id={`${id}-h`}>
                {eyebrow}
              </span>
            )}
            {actions}
          </header>
        )}
        {children}
      </section>
    </ThemeContext.Provider>
  );
}
