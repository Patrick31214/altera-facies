import type { ChecklistPhase, TemplateItem } from './types';

/** A template item while it is being edited: `uid` stays stable when its key, text or position change. */
export type EditableItem = TemplateItem & { uid: string };

const KEY_MAX = 60;

/** A key for a clinic's own item, derived from its text and unique in the template (`custom_<slug>[_n]`). */
export function templateItemKey(label: string, taken: ReadonlySet<string>): string {
  const slug = label
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/, '');
  const base = `custom_${slug || 'item'}`.slice(0, KEY_MAX);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `_${n}`;
    const candidate = `${base.slice(0, KEY_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Adds a clinic's own item at the end of a phase. */
export function addTemplateItem(items: readonly EditableItem[], phase: ChecklistPhase, label: string): EditableItem[] {
  const key = templateItemKey(label, new Set(items.map((i) => i.key)));
  return [...items, { key, phase, label: label.trim(), required: false, position: items.length, builtin: false, uid: `${phase}:${key}` }];
}

/**
 * Moves an item one place up (-1) or down (+1) among the items of its own phase; the other phases keep
 * their order. Moving past either end changes nothing.
 */
export function moveTemplateItem(items: readonly EditableItem[], uid: string, dir: -1 | 1): EditableItem[] {
  const from = items.findIndex((i) => i.uid === uid);
  if (from < 0) return [...items];
  const phase = items[from]!.phase;
  let to = from + dir;
  while (to >= 0 && to < items.length && items[to]!.phase !== phase) to += dir;
  if (to < 0 || to >= items.length) return [...items];
  const next = [...items];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next.map((i, position) => ({ ...i, position }));
}
