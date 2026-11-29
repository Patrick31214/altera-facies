import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '../src/client';
import { newId } from '../src/ids';
import { clampLimit, decodeCursor, encodeCursor, InvalidCursorError, keysetAfter, keysetOrderBy, toPage, type CursorValue } from '../src/keyset';
import { organizations } from '../src/schema/index';
import { listen } from '../src/listen';
import { appDatabase } from './helpers';
import { inject } from 'vitest';

const database = appDatabase();
const { db } = database;
afterAll(() => database.close());

describe('keyset pagination', () => {
  const ids: string[] = [];
  beforeAll(async () => {
    await withContext(db, { scope: 'system' }, async (tx) => {
      const base = Date.UTC(2026, 0, 1);
      for (let i = 0; i < 37; i++) {
        const id = newId();
        ids.push(id);
        // Several rows share a timestamp to prove the id tie-breaker works.
        await tx.insert(organizations).values({
          id, name: `Keyset ${i}`, slug: `keyset-${i}`, legalName: 'keyset', createdAt: new Date(base + Math.floor(i / 3) * 1000),
        });
      }
    });
  });

  it('walks every row exactly once in order, whatever the page size', async () => {
    for (const limit of [1, 5, 10, 50]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const values: CursorValue[] | null = cursor ? decodeCursor(cursor, 2) : null;
        const rows: { id: string; createdAt: Date }[] = await withContext(db, { scope: 'system' }, (tx) =>
          tx
            .select({ id: organizations.id, createdAt: organizations.createdAt })
            .from(organizations)
            .where(and(eq(organizations.legalName, 'keyset'), values ? keysetAfter([organizations.createdAt, organizations.id], 'desc', values) : undefined))
            .orderBy(...keysetOrderBy([organizations.createdAt, organizations.id], 'desc'))
            .limit(limit + 1),
        );
        const page: { items: { id: string }[]; nextCursor: string | null } = toPage(rows, limit, (r) => [r.createdAt.toISOString(), r.id]);
        seen.push(...page.items.map((r) => r.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen.length).toBe(37);
      expect(new Set(seen).size).toBe(37);
    }
  });

  it('rejects malformed cursors', () => {
    expect(() => decodeCursor('not-json', 2)).toThrow(InvalidCursorError);
    expect(() => decodeCursor(encodeCursor(['a']), 2)).toThrow(InvalidCursorError);
    expect(() => decodeCursor(Buffer.from('[{"x":1},2]').toString('base64url'), 2)).toThrow(InvalidCursorError);
    expect(clampLimit(undefined)).toBe(50);
    expect(clampLimit(10_000)).toBe(200);
    expect(clampLimit(0)).toBe(1);
  });

  it('uses an index for the organization listing', async () => {
    const plan = await withContext(db, { scope: 'system' }, (tx) =>
      tx.execute(sql`explain select id from organizations where (created_at, id) < (now(), ${ids[0]}) order by created_at desc, id desc limit 51`),
    );
    expect(JSON.stringify(plan.rows)).toMatch(/Index/);
  });
});

describe('permission invalidation channel', () => {
  it('notifies listeners when grants change', async () => {
    const received: string[] = [];
    const l = listen(inject('appDatabaseUrl'), 'af_perm_invalidate', (p) => received.push(p));
    await new Promise((r) => setTimeout(r, 300));
    const userId = newId();
    await withContext(db, { scope: 'system' }, async (tx) => {
      await tx.execute(sql`insert into users (id, email_ciphertext, email_bidx, display_name) values (${userId}, 'x', ${Buffer.from(userId)}, 'N')`);
      await tx.execute(sql`update users set status = 'disabled' where id = ${userId}`);
    });
    for (let i = 0; i < 50 && !received.includes(userId); i++) await new Promise((r) => setTimeout(r, 50));
    await l.close();
    expect(received).toContain(userId);
  });
});
