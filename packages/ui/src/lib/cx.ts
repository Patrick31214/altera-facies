/** Joins class names, skipping falsy values. */
export function cx(...parts: ReadonlyArray<string | false | null | undefined>): string {
  let out = '';
  for (const part of parts) {
    if (part) out = out ? `${out} ${part}` : part;
  }
  return out;
}
