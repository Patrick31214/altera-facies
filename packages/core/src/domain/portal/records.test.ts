import { describe, expect, it } from 'vitest';
import { decodeCursor } from '@af/db';
import { mergePages } from './records';

type Row = { at: Date; id: string };
const key = (r: Row) => [r.at, r.id] as const;
const row = (iso: string, id: string): Row => ({ at: new Date(iso), id });

describe('mergePages (keyset pages across organizations)', () => {
  it('merges newest first, ties by id descending, and cuts at the limit with a cursor', () => {
    const a = [row('2026-12-03T10:00:00Z', 'a2'), row('2026-12-01T10:00:00Z', 'a1')];
    const b = [row('2026-12-03T10:00:00Z', 'b9'), row('2026-12-02T10:00:00Z', 'b1')];
    const page = mergePages([a, b], key, 3);
    expect(page.items.map((r) => r.id)).toEqual(['b9', 'a2', 'b1']);
    expect(decodeCursor(page.nextCursor!, 2)).toEqual(['2026-12-02T10:00:00.000Z', 'b1']);
    const reversed = mergePages([b, a], key, 2);
    expect(reversed.items.map((r) => r.id)).toEqual(['b9', 'a2']);
  });

  it('keeps equal keys in place and has no cursor when everything fits', () => {
    const same = row('2026-12-03T10:00:00Z', 'x');
    expect(mergePages([[same], [same]], key, 5)).toEqual({ items: [same, same], nextCursor: null });
    expect(mergePages<Row>([[], []], key, 5)).toEqual({ items: [], nextCursor: null });
    expect(mergePages([[same, row('2026-12-01T00:00:00Z', 'y')]], key, 0)).toEqual({ items: [], nextCursor: null });
  });
});
