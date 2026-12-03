import type { KeyboardEvent } from 'react';

/** Marks the elements that take part in a roving-tabindex group (one tab stop, arrows move). */
export const ROVING_ATTR = 'data-roving-item';
/** Marks the group element (radiogroup, tablist, toggle group). */
export const ROVING_GROUP_ATTR = 'data-roving-group';

/**
 * Arrow-key navigation inside a composite widget (radio group, toggle group, tab list): ArrowLeft/
 * ArrowRight (and ArrowUp/ArrowDown when vertical keys apply), Home and End move focus between the
 * enabled items, looping at the ends. Returns the newly focused item, or null when the key is not a
 * navigation key.
 */
export function rovingKeyDown(
  event: KeyboardEvent<HTMLElement>,
  { vertical = true, loop = true }: { vertical?: boolean; loop?: boolean } = {},
): HTMLElement | null {
  // Called from an item: the group is the closest element holding the items.
  const container = event.currentTarget.parentElement?.closest<HTMLElement>(`[${ROVING_GROUP_ATTR}]`);
  const keys: Record<string, number | 'first' | 'last'> = { ArrowRight: 1, ArrowLeft: -1, Home: 'first', End: 'last' };
  if (vertical) Object.assign(keys, { ArrowDown: 1, ArrowUp: -1 });
  const move = keys[event.key];
  if (move === undefined || !container) return null;
  const items = Array.from(container.querySelectorAll<HTMLElement>(`[${ROVING_ATTR}]`)).filter(
    (el) => !(el as HTMLButtonElement).disabled,
  );
  if (items.length === 0) return null;
  const rtl = getComputedStyle(container).direction === 'rtl';
  const index = items.indexOf(document.activeElement as HTMLElement);
  let next: number;
  if (move === 'first') next = 0;
  else if (move === 'last') next = items.length - 1;
  else {
    const step = rtl && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') ? -move : move;
    next = index + step;
    if (next < 0) next = loop ? items.length - 1 : 0;
    if (next >= items.length) next = loop ? 0 : items.length - 1;
  }
  event.preventDefault();
  const target = items[next] ?? null;
  target?.focus();
  return target;
}
