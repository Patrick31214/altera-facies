import { asc, desc, sql, type AnyColumn, type SQL } from 'drizzle-orm';

/**
 * Keyset (cursor) pagination. Offsets are never used: every page is an index range scan,
 * whatever the depth. A cursor is the opaque base64url encoding of the sort-key values of
 * the last row of the previous page.
 */
export type CursorValue = string | number | boolean | null;

export class InvalidCursorError extends Error {
  constructor() {
    super('invalid cursor');
    this.name = 'InvalidCursorError';
  }
}

export function encodeCursor(values: readonly CursorValue[]): string {
  return Buffer.from(JSON.stringify(values), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string, expectedLength: number): CursorValue[] {
  try {
    if (cursor.length > 1024) throw new InvalidCursorError();
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== expectedLength) throw new InvalidCursorError();
    for (const v of parsed) {
      if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) throw new InvalidCursorError();
    }
    return parsed as CursorValue[];
  } catch {
    throw new InvalidCursorError();
  }
}

export type Direction = 'asc' | 'desc';

/** `(c1, c2, …) < (v1, v2, …)` for desc, `>` for asc. The last column must be unique (the id). */
export function keysetAfter(columns: readonly AnyColumn[], direction: Direction, values: readonly CursorValue[]): SQL {
  const cols = sql.join(
    columns.map((c) => sql`${c}`),
    sql`, `,
  );
  const vals = sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
  return direction === 'desc' ? sql`(${cols}) < (${vals})` : sql`(${cols}) > (${vals})`;
}

export function keysetOrderBy(columns: readonly AnyColumn[], direction: Direction): SQL[] {
  return columns.map((c) => (direction === 'desc' ? desc(c) : asc(c)));
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** Turns `limit + 1` fetched rows into a page and the cursor for the next one. */
export function toPage<T>(rows: T[], limit: number, cursorOf: (row: T) => readonly CursorValue[]): Page<T> {
  if (rows.length <= limit) return { items: rows, nextCursor: null };
  const items = rows.slice(0, limit);
  const last = items[items.length - 1] as T;
  return { items, nextCursor: encodeCursor(cursorOf(last)) };
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_PAGE_SIZE;
  return Math.max(1, Math.min(MAX_PAGE_SIZE, Math.trunc(limit)));
}

/** Dates in cursors are ISO strings with microsecond-safe precision (PostgreSQL compares them as timestamptz). */
export function dateCursor(d: Date): string {
  return d.toISOString();
}
