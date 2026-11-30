import type { Ref } from 'react';

/** Writes a DOM node into a callback or object ref (used to merge a forwarded ref with an internal one). */
export function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}
