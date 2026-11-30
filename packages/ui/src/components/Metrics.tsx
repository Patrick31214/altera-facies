'use client';

import * as ProgressPrimitive from '@radix-ui/react-progress';
import { useId, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useSvgId } from '../lib/useSvgId';
import { useUiText } from '../provider/context';

export type MetricTone = 'ink' | 'ok' | 'warn' | 'danger' | 'toxin' | 'filler' | 'pearl';

/* ------------------------------------------------------------------------------------------------
 * MetricRow
 * ----------------------------------------------------------------------------------------------*/

export interface MetricRowProps {
  label: ReactNode;
  /** The value as displayed ("32%", "1,8 mm", "1 : 1,5"). */
  value: ReactNode;
  /** Bar fill from 0 to 1. Omit for a row without a bar. */
  ratio?: number;
  tone?: MetricTone;
  /** Trailing note or delta ("+6%", "ref. 1 : 1,6"). */
  note?: ReactNode;
  noteTone?: 'muted' | 'ok' | 'warn' | 'danger';
  className?: string;
}

/** A metric line with a proportion bar (screen 3 "Terço superior 32% ▬▬"). */
export function MetricRow({
  label,
  value,
  ratio,
  tone = 'ink',
  note,
  noteTone = 'muted',
  className,
}: MetricRowProps) {
  const clamped = ratio === undefined ? undefined : Math.max(0, Math.min(1, ratio));
  return (
    <div className={cx('af-metric', className)}>
      <span className="af-metric__label">{label}</span>
      <span className="af-metric__value af-num">{value}</span>
      {clamped !== undefined && (
        <span className="af-metric__bar" aria-hidden="true">
          <span
            className={cx('af-metric__fill', `af-fill--${tone}`)}
            style={{ width: `${clamped * 100}%` }}
          />
        </span>
      )}
      {note !== undefined && (
        <span className={cx('af-metric__note', `af-metric__note--${noteTone}`)}>{note}</span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Sparkline
 * ----------------------------------------------------------------------------------------------*/

export interface SparklineProps {
  data: readonly number[];
  /** Height in px (width follows the container). */
  height?: number;
  tone?: 'ok' | 'ink' | 'pearl' | 'danger' | 'warn';
  /** Fill under the line. */
  area?: boolean;
  /** Accessible description; without it the sparkline is decorative. */
  label?: string;
  className?: string;
}

const VIEW_W = 200;

export function sparkPath(
  data: readonly number[],
  width: number,
  height: number,
  pad = 3,
): { line: string; area: string } {
  if (data.length === 0) return { line: '', area: '' };
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const step = data.length > 1 ? width / (data.length - 1) : 0;
  const points = data.map((v, i) => [i * step, pad + (height - pad * 2) * (1 - (v - min) / span)] as const);
  const line = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
  const last = points[points.length - 1];
  const area = `${line} L${(last?.[0] ?? 0).toFixed(2)} ${height} L0 ${height} Z`;
  return { line, area };
}

/** Inline SVG trend line (KPI tiles). Scales to its container without distorting the stroke. */
export function Sparkline({ data, height = 48, tone = 'ok', area = true, label, className }: SparklineProps) {
  const gradientId = useSvgId('af-spark');
  const { line, area: areaPath } = sparkPath(data, VIEW_W, height);
  return (
    <svg
      className={cx('af-spark', `af-spark--${tone}`, className)}
      viewBox={`0 0 ${VIEW_W} ${height}`}
      preserveAspectRatio="none"
      height={height}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity=".22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {area && <path d={areaPath} fill={`url(#${gradientId})`} />}
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/* ------------------------------------------------------------------------------------------------
 * KpiTile
 * ----------------------------------------------------------------------------------------------*/

export interface KpiTileProps {
  /** Small-caps label ("FATURAMENTO PREVISTO"). */
  label: ReactNode;
  icon?: ReactNode;
  /** The figure, already formatted ("R$ 7.840", "753", "1,9%"). Rendered in Inter Display. */
  value: ReactNode;
  /** Unit after the value ("/mês"). */
  unit?: ReactNode;
  /** Caption under the value ("+18% vs. média de domingo · margem 64%"). */
  caption?: ReactNode;
  /** Colour of the caption (ok for growth, danger for churn up…). */
  captionTone?: 'muted' | 'ok' | 'warn' | 'danger';
  sparkline?: readonly number[];
  sparklineTone?: SparklineProps['tone'];
  /** Accessible description of the sparkline trend. */
  sparklineLabel?: string;
  /** Right side of the header (pill, menu). */
  actions?: ReactNode;
  size?: 'md' | 'lg';
  className?: string;
}

/** KPI tile with an optional sparkline (screen 1 "Faturamento previsto", screen 19 tiles). */
export function KpiTile({
  label,
  icon,
  value,
  unit,
  caption,
  captionTone = 'muted',
  sparkline,
  sparklineTone = 'ok',
  sparklineLabel,
  actions,
  size = 'md',
  className,
}: KpiTileProps) {
  const id = useId();
  return (
    <div role="group" className={cx('af-kpi', `af-kpi--${size}`, className)} aria-labelledby={`${id}-l`}>
      <header className="af-kpi__header">
        <span className="af-eyebrow" id={`${id}-l`}>
          {icon && (
            <span className="af-eyebrow__icon" aria-hidden="true">
              {icon}
            </span>
          )}
          {label}
        </span>
        {actions}
      </header>
      <p className="af-kpi__value af-display">
        {value}
        {unit && <span className="af-kpi__unit">{unit}</span>}
      </p>
      {caption && <p className={cx('af-kpi__caption', `af-tone-text--${captionTone}`)}>{caption}</p>}
      {sparkline && sparkline.length > 1 && (
        <Sparkline
          data={sparkline}
          tone={sparklineTone}
          label={sparklineLabel}
          className="af-kpi__spark"
          height={56}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * ProgressBar / SpendBar
 * ----------------------------------------------------------------------------------------------*/

export interface ProgressBarProps {
  value: number;
  max?: number;
  /** Accessible name (visible label is up to the caller). */
  'aria-label'?: string;
  'aria-labelledby'?: string;
  /** Spoken value ("US$ 3,10 de US$ 5,00"). */
  valueText?: string;
  tone?: MetricTone;
  size?: 'sm' | 'md';
  className?: string;
}

export function ProgressBar({
  value,
  max = 100,
  valueText,
  tone = 'pearl',
  size = 'md',
  className,
  ...rest
}: ProgressBarProps) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <ProgressPrimitive.Root
      value={Math.min(Math.max(value, 0), max > 0 ? max : 1)}
      max={max > 0 ? max : 1}
      getValueLabel={valueText ? () => valueText : undefined}
      aria-label={rest['aria-label']}
      aria-labelledby={rest['aria-labelledby']}
      className={cx('af-progress', `af-progress--${size}`, className)}
    >
      <ProgressPrimitive.Indicator
        className={cx('af-progress__fill', `af-fill--${tone}`)}
        style={{ width: `${ratio * 100}%` }}
      />
    </ProgressPrimitive.Root>
  );
}

export interface SpendBarProps {
  /** "Hoje", "Mês". */
  label: ReactNode;
  /** Spent so far, in the currency's minor units or any unit `format` understands. */
  used: number;
  limit: number;
  /** Formats amounts for display ("US$ 3,10"). */
  format: (amount: number) => string;
  /** Ratio from which the bar turns amber (default 0.8). */
  warnAt?: number;
  className?: string;
}

/** Spend against a limit (screen 19 "Hoje US$ 3,10 de 5,00"); amber near the limit, red at it. */
export function SpendBar({
  label,
  used,
  limit,
  format: formatAmount,
  warnAt = 0.8,
  className,
}: SpendBarProps) {
  const { t, format } = useUiText();
  const id = useId();
  const ratio = limit > 0 ? used / limit : 1;
  const tone: MetricTone = ratio >= 1 ? 'danger' : ratio >= warnAt ? 'warn' : 'pearl';
  const text = format(t.progress.usedOfLimit, { used: formatAmount(used), limit: formatAmount(limit) });
  return (
    <div className={cx('af-spend', className)}>
      <div className="af-spend__row">
        <span className="af-spend__label" id={`${id}-l`}>
          {label}
        </span>
        <span className="af-spend__value af-num">
          {ratio >= 1 && <span className="af-spend__over">{t.progress.overLimit} · </span>}
          {text}
        </span>
      </div>
      <ProgressBar
        value={used}
        max={limit}
        valueText={text}
        tone={tone}
        aria-labelledby={`${id}-l`}
        size="sm"
      />
    </div>
  );
}
