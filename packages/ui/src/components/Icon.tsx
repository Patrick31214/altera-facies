import type { Icon as PhosphorIcon, IconProps as PhosphorIconProps } from '@phosphor-icons/react';

export type { PhosphorIcon };

export interface IconProps extends Omit<PhosphorIconProps, 'weight'> {
  /** A Phosphor icon component, e.g. `House` from `@phosphor-icons/react`. */
  icon: PhosphorIcon;
  /** Accessible name. Without it the icon is decorative (aria-hidden). */
  label?: string;
  /** Light is the Nacre weight; `fill` is allowed for filled states only. */
  weight?: 'light' | 'fill';
}

/** A Phosphor icon in the Nacre Light weight. Decorative unless `label` is given. */
export function Icon({ icon: Glyph, label, size = 18, weight = 'light', ...rest }: IconProps) {
  return (
    <Glyph
      {...rest}
      size={size}
      weight={weight}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      focusable="false"
      className={rest.className ? `af-icon ${rest.className}` : 'af-icon'}
    />
  );
}
