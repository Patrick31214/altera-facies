import type { IconComponent as PhosphorIcon, IconGlyphProps as PhosphorIconProps } from '../icons/glyph';

export type { PhosphorIcon };

export interface IconProps extends Omit<PhosphorIconProps, 'weight'> {
  /** A Phosphor icon component, e.g. `House` from `@af/ui/icons`. */
  icon: PhosphorIcon;
  /** Accessible name. Without it the icon is decorative (aria-hidden). */
  label?: string;
  /** Light is the Nacre weight; `fill` is allowed for filled states only. */
  weight?: 'light' | 'fill' | 'bold';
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
