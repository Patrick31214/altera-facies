'use client';

import { brand, wordmarkOf } from '@af/config/brand';
import { cx } from '../lib/cx';
import { useSvgId } from '../lib/useSvgId';
import { useTheme } from '../provider/context';

/** The profile curve of the logo (from docs/design/brand/logo.svg); the right half is its mirror. */
const PROFILE =
  'M7 3.5C12.2 4.6 16.6 8.2 17.6 13.2C17.9 14.7 16.9 15.6 17.2 16.7C18.1 19.5 21.3 21.9 21.6 23.8C21.8 25.1 19.7 25.6 18.7 26.4C19.4 27.6 20.6 28.5 20.2 29.8C19.9 30.8 18.6 30.9 18.6 31.6C18.6 32.4 20.3 32.9 20 34.1C19.7 35.3 17.8 35.7 17.8 36.9C17.8 38.3 19.4 39.7 18.6 41.7C17.6 43.9 13 44.7 7.5 45.1';

export interface LogoProps {
  size?: number;
  /** light = ink profile (light surfaces); dark = pale profile (dark surfaces); auto follows the theme. */
  variant?: 'light' | 'dark' | 'auto';
  /** Decorative when the brand name is printed beside it (default). Otherwise it is labelled with the brand name. */
  decorative?: boolean;
  /** Accessible name when not decorative (defaults to the brand name). */
  label?: string;
  className?: string;
}

/** The logo: two facing profiles forming a vase — left in ink, right in the pearl gradient. */
export function Logo({ size = 32, variant = 'auto', decorative = true, label, className }: LogoProps) {
  const theme = useTheme();
  const gradientId = useSvgId('af-logo');
  const dark = variant === 'dark' || (variant === 'auto' && theme === 'theatre');
  const stroke = variant === 'auto' && theme === undefined ? 'var(--af-text)' : dark ? '#ECE9F3' : '#16171C';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={cx('af-logo', className)}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : (label ?? brand.name)}
      aria-hidden={decorative ? true : undefined}
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#EBA3BB" />
          <stop offset=".5" stopColor="#B6A3F2" />
          <stop offset="1" stopColor="#86D3C1" />
        </linearGradient>
      </defs>
      <path d={PROFILE} stroke={stroke} strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" />
      <path
        d={PROFILE}
        transform="matrix(-1 0 0 1 48 0)"
        stroke={`url(#${gradientId})`}
        strokeWidth="2.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface WordmarkProps {
  /** Override the brand name (tests, previews). Defaults to BRAND_NAME from @af/config/brand. */
  name?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Show the logo before the name. */
  withLogo?: boolean;
  /** Line under the name ("Anatomia, inteligência e cuidado…"). */
  tagline?: string;
  /** Rendered as the page's main heading (sign-in screens) instead of a span. */
  as?: 'span' | 'h1' | 'p';
  className?: string;
}

/** The wordmark: the brand name in Cardo, first word upright and the rest in italic. */
export function Wordmark({
  name,
  size = 'md',
  withLogo,
  tagline,
  as: Tag = 'span',
  className,
}: WordmarkProps) {
  const parts = name === undefined ? brand.wordmark : wordmarkOf(name);
  const logoSize = { sm: 22, md: 28, lg: 40, xl: 56 }[size];
  return (
    <span className={cx('af-wordmark', `af-wordmark--${size}`, className)}>
      {withLogo && <Logo size={logoSize} />}
      <span className="af-wordmark__text">
        <Tag className="af-wordmark__name">
          <span className="af-wordmark__upright">{parts.upright}</span>
          {parts.italic && (
            <>
              {' '}
              <span className="af-wordmark__italic">{parts.italic}</span>
            </>
          )}
        </Tag>
        {tagline && <span className="af-wordmark__tagline">{tagline}</span>}
      </span>
    </span>
  );
}
