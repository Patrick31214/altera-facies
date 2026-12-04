import { createElement, forwardRef, type ForwardRefExoticComponent, type ReactNode, type RefAttributes, type SVGProps } from 'react';

export type IconWeight = 'light' | 'fill' | 'bold';
type Element = [tag: string, attrs: Record<string, string>];

export interface IconGlyphProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  /** Width and height (px or CSS length). Default 18. */
  size?: number | string;
  /** Stroke/fill colour. Default currentColor. */
  color?: string;
  /** Light is the Nacre weight; other weights exist only where the design uses them (else Light). */
  weight?: IconWeight;
  /** Mirrors the glyph horizontally (right-to-left layouts). */
  mirrored?: boolean;
  /** Accessible title inside the SVG. */
  alt?: string;
  children?: ReactNode;
}

export type IconComponent = ForwardRefExoticComponent<IconGlyphProps & RefAttributes<SVGSVGElement>>;

/** A Phosphor glyph (MIT) as a React component: the same props and markup as @phosphor-icons/react. */
export function glyph(name: string, weights: Partial<Record<IconWeight, Element[]>> & { light: Element[] }): IconComponent {
  const Glyph = forwardRef<SVGSVGElement, IconGlyphProps>(function Glyph({ size = 18, color = 'currentColor', weight = 'light', mirrored = false, alt, children, ...rest }, ref) {
    const elements = weights[weight] ?? weights.light;
    return createElement(
      'svg',
      { ref, xmlns: 'http://www.w3.org/2000/svg', width: size, height: size, fill: color, viewBox: '0 0 256 256', transform: mirrored ? 'scale(-1, 1)' : undefined, ...rest },
      alt ? createElement('title', null, alt) : null,
      children,
      ...elements.map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs })),
    );
  });
  Glyph.displayName = `${name}Icon`;
  return Glyph;
}
