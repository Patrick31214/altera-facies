import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zBool } from './shared';

describe('zBool (boolean inputs that also arrive as query strings)', () => {
  it('reads booleans and the words true/false and 1/0', () => {
    expect(zBool().parse(true)).toBe(true);
    expect(zBool().parse(false)).toBe(false);
    expect(zBool().parse('true')).toBe(true);
    expect(zBool().parse('false')).toBe(false);
    expect(zBool().parse('1')).toBe(true);
    expect(zBool().parse('0')).toBe(false);
  });

  it('refuses anything else instead of guessing', () => {
    for (const v of ['yes', '', 'False', 2, null]) expect(zBool().safeParse(v).success).toBe(false);
  });

  it('works as an optional or defaulted query field', () => {
    const q = z.object({ archived: zBool().optional(), includeDeleted: zBool().default(false) });
    expect(q.parse({})).toEqual({ includeDeleted: false });
    expect(q.parse({ archived: 'false', includeDeleted: 'true' })).toEqual({ archived: false, includeDeleted: true });
  });
});
