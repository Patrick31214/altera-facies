'use client';

import * as AvatarPrimitive from '@radix-ui/react-avatar';
import { cx } from '../lib/cx';

export interface AvatarProps {
  /** Full name: used for the initials and the accessible name. */
  name: string;
  /** Photo URL (falls back to initials while loading or on error). */
  src?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  /** Decorative when the name is printed next to it (default true: avoids reading the name twice). */
  decorative?: boolean;
  /** Ring in the pearl gradient (patient portraits). */
  ring?: boolean;
  className?: string;
}

/** Initials of a name: "Helena Duarte" → "HD", "+55 11 9…" → "+5". */
export function initialsOf(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => !/^(da|de|do|das|dos|e|del|la|van|von)$/i.test(w));
  if (words.length === 0) return '?';
  const first = words[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1] ?? '') : '';
  const a = Array.from(first)[0] ?? '';
  const b = last ? (Array.from(last)[0] ?? '') : (Array.from(first)[1] ?? '');
  return (a + b).toLocaleUpperCase('pt-BR');
}

const TINTS = 6;

function tintOf(name: string): number {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return hash % TINTS;
}

/** Avatar with photo support and a soft-tinted initials fallback (screens 10, 16). */
export function Avatar({ name, src, size = 'md', decorative = true, ring, className }: AvatarProps) {
  return (
    <AvatarPrimitive.Root
      className={cx(
        'af-avatar',
        `af-avatar--${size}`,
        `af-avatar--tint-${tintOf(name)}`,
        ring && 'af-avatar--ring',
        className,
      )}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative ? true : undefined}
    >
      {src && <AvatarPrimitive.Image className="af-avatar__img" src={src} alt="" />}
      <AvatarPrimitive.Fallback className="af-avatar__fallback" delayMs={src ? 400 : 0}>
        {initialsOf(name)}
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
}
