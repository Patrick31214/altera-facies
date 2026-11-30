'use client';

import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { SmartLink } from '../lib/SmartLink';

export interface TimelineItem {
  id: string;
  /** Time or date ("09:00", "26 nov"). */
  time?: ReactNode;
  title: ReactNode;
  /** Secondary line ("Toxina · retorno 14 dias · Sala 1"). */
  subtitle?: ReactNode;
  /** Status on the right (usually a Pill). */
  status?: ReactNode;
  /** Extra content under the subtitle (tags, notes). */
  children?: ReactNode;
  /** done = filled dot, current = ring with halo, upcoming = hollow ring, alert = signal ring. */
  state?: 'done' | 'current' | 'upcoming' | 'alert';
  /** Goes straight to the record (law 13). */
  href?: string;
  onClick?: () => void;
}

export interface TimelineProps {
  items: readonly TimelineItem[];
  /** Accessible name of the list. */
  'aria-label'?: string;
  density?: 'comfortable' | 'compact';
  className?: string;
}

/** Vertical timeline (screen 1 agenda, screen 4 sessions, screen 5 plan stages). */
export function Timeline({ items, density = 'comfortable', className, ...rest }: TimelineProps) {
  return (
    <ol className={cx('af-timeline', `af-timeline--${density}`, className)} aria-label={rest['aria-label']}>
      {items.map((item) => {
        const heading = (
          <>
            {item.time !== undefined && <span className="af-timeline__time af-num">{item.time}</span>}
            {item.time !== undefined && (
              <span className="af-timeline__sep" aria-hidden="true">
                ·
              </span>
            )}
            <span className="af-timeline__name">{item.title}</span>
          </>
        );
        return (
          <li
            key={item.id}
            className={cx('af-timeline__item', `af-timeline__item--${item.state ?? 'upcoming'}`)}
          >
            <span className="af-timeline__marker" aria-hidden="true" />
            <div className="af-timeline__body">
              <div className="af-timeline__head">
                {item.href ? (
                  <SmartLink href={item.href} className="af-timeline__title af-timeline__title--link">
                    {heading}
                  </SmartLink>
                ) : item.onClick ? (
                  <button
                    type="button"
                    className="af-timeline__title af-timeline__title--link"
                    onClick={item.onClick}
                  >
                    {heading}
                  </button>
                ) : (
                  <span className="af-timeline__title">{heading}</span>
                )}
                {item.status && <span className="af-timeline__status">{item.status}</span>}
              </div>
              {item.subtitle && <p className="af-timeline__sub">{item.subtitle}</p>}
              {item.children}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
