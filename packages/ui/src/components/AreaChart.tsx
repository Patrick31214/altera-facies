'use client';

import { useState, type PointerEvent, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useSvgId } from '../lib/useSvgId';
import { useUiText } from '../provider/context';

export interface AreaChartPoint {
  /** Axis label ("dez", "jan"…). */
  label: string;
  value: number;
}

export interface AreaChartProps {
  data: readonly AreaChartPoint[];
  /** What the series is ("Receita recorrente · 12 meses"); used in the accessible summary. */
  title: string;
  /** Formats values for the summary, tooltip and data table ("R$ 214,6 mil"). */
  formatValue?: (value: number) => string;
  /** Unit hint on the top right ("R$ mil"). */
  unit?: ReactNode;
  height?: number;
  /** Number of horizontal grid lines. */
  gridLines?: number;
  /** Show every axis label instead of only the first and last. */
  showAllLabels?: boolean;
  className?: string;
}

const W = 600;
const PAD_TOP = 10;
const PAD_BOTTOM = 4;

/**
 * Responsive SVG area chart (screen 19 "Receita recorrente · 12 meses"). Screen readers get a summary and the
 * full data as a table; pointer users get a value read-out.
 */
export function AreaChart({
  data,
  title,
  formatValue = (v) => String(v),
  unit,
  height = 220,
  gridLines = 4,
  showAllLabels = false,
  className,
}: AreaChartProps) {
  const { t, format } = useUiText();
  const id = useSvgId('af-chart');
  const [hover, setHover] = useState<number | null>(null);
  const values = data.map((d) => d.value);
  const min = values.length ? Math.min(0, ...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  const span = max - min || 1;
  const step = data.length > 1 ? W / (data.length - 1) : 0;
  const plotH = height - PAD_TOP - PAD_BOTTOM;
  const x = (i: number) => i * step;
  const y = (v: number) => PAD_TOP + plotH * (1 - (v - min) / span);
  const line = data
    .map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)} ${y(d.value).toFixed(2)}`)
    .join(' ');
  const area = data.length ? `${line} L${x(data.length - 1).toFixed(2)} ${height} L0 ${height} Z` : '';
  const first = data[0];
  const last = data[data.length - 1];

  const summary =
    first && last
      ? format(t.chart.summary, {
          label: title,
          count: data.length,
          first: `${first.label} ${formatValue(first.value)}`,
          last: `${last.label} ${formatValue(last.value)}`,
          min: formatValue(Math.min(...values)),
          max: formatValue(Math.max(...values)),
        })
      : title;

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (data.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
    setHover(Math.max(0, Math.min(data.length - 1, Math.round(ratio * (data.length - 1)))));
  };

  const hovered = hover === null ? undefined : data[hover];

  return (
    <figure className={cx('af-chart', className)} aria-labelledby={`${id}-s`}>
      <figcaption id={`${id}-s`} className="af-visually-hidden">
        {summary}
      </figcaption>
      {unit && (
        <div className="af-chart__unit" aria-hidden="true">
          {unit}
        </div>
      )}
      <div
        className="af-chart__plot"
        style={{ height }}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHover(null)}
        aria-hidden="true"
      >
        <svg
          viewBox={`0 0 ${W} ${height}`}
          preserveAspectRatio="none"
          width="100%"
          height={height}
          focusable="false"
        >
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--af-chart-line)" stopOpacity=".34" />
              <stop offset="1" stopColor="var(--af-chart-line)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${id}-stroke`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="var(--af-pearl-strong-1)" />
              <stop offset=".55" stopColor="var(--af-pearl-strong-2)" />
              <stop offset="1" stopColor="var(--af-pearl-strong-2)" />
            </linearGradient>
          </defs>
          {Array.from({ length: gridLines }, (_, i) => {
            const gy = PAD_TOP + (plotH / gridLines) * i;
            return (
              <line
                key={i}
                x1="0"
                x2={W}
                y1={gy}
                y2={gy}
                className="af-chart__grid"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
          <path d={area} fill={`url(#${id}-fill)`} />
          <path
            d={line}
            fill="none"
            stroke={`url(#${id}-stroke)`}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          {hovered && hover !== null && (
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={PAD_TOP}
              y2={height}
              className="af-chart__cursor"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {hovered && hover !== null && (
          <>
            <span
              className="af-chart__dot"
              style={{ left: `${(x(hover) / W) * 100}%`, top: y(hovered.value) }}
            />
            <span
              className={cx('af-chart__tip', hover > data.length / 2 && 'af-chart__tip--left')}
              style={{ left: `${(x(hover) / W) * 100}%`, top: y(hovered.value) }}
            >
              <span className="af-chart__tip-label">{hovered.label}</span>
              <span className="af-num">{formatValue(hovered.value)}</span>
            </span>
          </>
        )}
      </div>
      <div className="af-chart__axis" aria-hidden="true">
        {showAllLabels
          ? data.map((d, i) => <span key={`${i}-${d.label}`}>{d.label}</span>)
          : first &&
            last && (
              <>
                <span>{first.label}</span>
                <span>{last.label}</span>
              </>
            )}
      </div>
      <table className="af-visually-hidden">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{t.chart.period}</th>
            <th scope="col">{t.chart.value}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d, i) => (
            <tr key={`${i}-${d.label}`}>
              <th scope="row">{d.label}</th>
              <td>{formatValue(d.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
