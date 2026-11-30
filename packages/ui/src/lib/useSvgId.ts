import { useId } from 'react';

/** A unique id safe inside SVG `url(#…)` references (React ids may contain characters such as « or :). */
export function useSvgId(prefix: string): string {
  return `${prefix}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
}
