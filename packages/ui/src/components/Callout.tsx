'use client';

import type { CSSProperties, ReactNode } from 'react';
import { cx } from '../lib/cx';

export interface CalloutSpec {
  id: string;
  /** Point on the face, in % of the layer (0–100). */
  anchor: { x: number; y: number };
  /** Where the label's near edge sits, in % of the layer. */
  label: { x: number; y: number };
  title: ReactNode;
  detail?: ReactNode;
  /** Line and dot colour (e.g. an anatomy legend colour). */
  color?: string;
  /** Opens the structure's details (name, depth, care). */
  onSelect?: () => void;
  /** Accessible name when `onSelect` is set and the title is not plain text. */
  selectLabel?: string;
}

export interface CalloutLayerProps {
  callouts: readonly CalloutSpec[];
  /** The id of the selected callout (highlighted). */
  activeId?: string;
  className?: string;
  /** Usually the 3D canvas / photo the callouts point at. */
  children?: ReactNode;
}

/**
 * Labels with leader lines over a face (screen 2, screen 7). Positions are percentages so the layer scales
 * with the image. Labels on the left half align their text to the right, towards the line.
 */
export function CalloutLayer({ callouts, activeId, className, children }: CalloutLayerProps) {
  return (
    <div className={cx('af-callouts', className)}>
      {children}
      <svg
        className="af-callouts__lines"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        {callouts.map((c) => (
          <line
            key={c.id}
            x1={c.label.x}
            y1={c.label.y}
            x2={c.anchor.x}
            y2={c.anchor.y}
            stroke={c.color ?? 'currentColor'}
            className={cx('af-callouts__line', activeId === c.id && 'af-callouts__line--active')}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      {callouts.map((c) => (
        <Callout key={c.id} spec={c} active={activeId === c.id} />
      ))}
    </div>
  );
}

function Callout({ spec, active }: { spec: CalloutSpec; active: boolean }) {
  const side = spec.label.x <= spec.anchor.x ? 'left' : 'right';
  const style = {
    left: `${spec.label.x}%`,
    top: `${spec.label.y}%`,
    '--af-callout-color': spec.color ?? 'currentColor',
  } as CSSProperties;
  const body = (
    <>
      <span className="af-callout__title">{spec.title}</span>
      {spec.detail && <span className="af-callout__detail">{spec.detail}</span>}
    </>
  );
  return (
    <>
      <span
        className="af-callout__dot"
        aria-hidden="true"
        style={{
          left: `${spec.anchor.x}%`,
          top: `${spec.anchor.y}%`,
          background: spec.color ?? 'currentColor',
        }}
      />
      {spec.onSelect ? (
        <button
          type="button"
          className={cx('af-callout', `af-callout--${side}`, active && 'af-callout--active')}
          style={style}
          aria-label={spec.selectLabel}
          aria-pressed={active}
          onClick={spec.onSelect}
        >
          {body}
        </button>
      ) : (
        <span
          className={cx('af-callout', `af-callout--${side}`, active && 'af-callout--active')}
          style={style}
        >
          {body}
        </span>
      )}
    </>
  );
}
