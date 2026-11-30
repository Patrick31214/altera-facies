import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '../src/client';
import { dbErrorCode } from '../src/errors';
import { newId } from '../src/ids';
import { clinics, memberships, organizations, users, grants, auditEvents, founder, mfaTotpFactors, sessions } from '../src/schema/index';
import { restoreRow, softDeleteRow } from '../src/soft-delete';
import { adminPool, appDatabase } from './helpers';

const database = appDatabase();
const { db } = database;
afterAll(() => database.close());

const orgA = newId();
const orgB = newId();
const userA = newId();
const userB = newId();
const clinicA = newId();
const clinicB = newId();

async function mkUser(id: string, tag: string) {
  await db.insert(users).values({
    id,
    emailCiphertext: `ct-${tag}`,
    emailBidx: Buffer.from(`bidx-${tag}-${id}`),
    displayName: `User ${tag}`,
  });
}

beforeAll(async () => {
  await withContext(db, { scope: 'system' }, async (tx) => {
    for (const [id, tag] of [[userA, 'a'], [userB, 'b']] as const) {
      await tx.insert(users).values({ id, emailCiphertext: `ct-${tag}`, emailBidx: Buffer.from(`bidx-${id}`), displayName: `User ${tag}` });
    }
    await tx.insert(organizations).values([
      { id: orgA, name: 'Org A', slug: `org-a-${orgA.slice(-6)}` },
      { id: orgB, name: 'Org B', slug: `org-b-${orgB.slice(-6)}` },
    ]);
    await tx.insert(clinics).values([
      { id: clinicA, organizationId: orgA, name: 'Unit A', slug: 'unit-a' },
      { id: clinicB, organizationId: orgB, name: 'Unit B', slug: 'unit-b' },
    ]);
    await tx.insert(memberships).values([
      { id: newId(), organizationId: orgA, userId: userA },
      { id: newId(), organizationId: orgB, userId: userB },
    ]);
  });
});

describe('row-level security', () => {
  it('shows nothing without a context (default deny)', async () => {
    const rows = await db.select().from(clinics);
    expect(rows).toEqual([]);
  });

  it('isolates each organization in tenant scope', async () => {
    const seen = await withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, (tx) =>
      tx.select({ id: clinics.id }).from(clinics),
    );
    expect(seen.map((r) => r.id)).toEqual([clinicA]);
  });

  it('lets a user see the organizations they belong to (switcher) but not others', async () => {
    const seen = await withContext(db, { scope: 'tenant', userId: userB }, (tx) =>
      tx.select({ id: organizations.id }).from(organizations),
    );
    expect(seen.map((r) => r.id)).toEqual([orgB]);
  });

  it('refuses writes into another organization', async () => {
    await expect(
      withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, (tx) =>
        tx.insert(clinics).values({ id: newId(), organizationId: orgB, name: 'Intruder', slug: 'intruder' }),
      ),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'insufficient_privilege');
  });

  it('cannot move a row to another organization', async () => {
    const updated = await withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, (tx) =>
      tx.update(clinics).set({ organizationId: orgB }).where(eq(clinics.id, clinicA)).returning(),
    ).catch((e: unknown) => e);
    expect(dbErrorCode(updated)).toBe('insufficient_privilege');
  });

  it('platform scope sees every organization', async () => {
    const seen = await withContext(db, { scope: 'platform', userId: userA }, (tx) =>
      tx.select({ id: clinics.id }).from(clinics),
    );
    expect(seen.map((r) => r.id).sort()).toEqual([clinicA, clinicB].sort());
  });

  it('a user always sees their own grants, but not other users grants, without org context', async () => {
    await withContext(db, { scope: 'system' }, async (tx) => {
      await tx.execute(sql`insert into permissions (key, module, resource, action, allowed_scopes)
        values ('test.thing.read', 'test', 'thing', 'read', array['organization'])`);
      await tx.insert(grants).values([
        { id: newId(), userId: userA, permissionKey: 'test.thing.read', scopeType: 'organization', organizationId: orgA },
        { id: newId(), userId: userB, permissionKey: 'test.thing.read', scopeType: 'organization', organizationId: orgB },
      ]);
    });
    const mine = await withContext(db, { scope: 'tenant', userId: userA }, (tx) => tx.select().from(grants));
    expect(mine.map((g) => g.userId)).toEqual([userA]);
  });
});

describe('soft delete', () => {
  it('forbids hard deletes: no DELETE privilege for the runtime role, and a trigger for owners', async () => {
    const err = await withContext(db, { scope: 'system' }, (tx) =>
      tx.delete(clinics).where(eq(clinics.id, clinicA)),
    ).catch((e: unknown) => e);
    expect(dbErrorCode(err)).toBe('insufficient_privilege');
    const admin = adminPool();
    try {
      const ownerErr = await admin.query('delete from clinics where id = $1', [clinicA]).catch((e: unknown) => e);
      expect(dbErrorCode(ownerErr)).toBe('hard_delete_forbidden');
      await admin.query(`insert into audit_events (actor_type, action, outcome) values ('system', 'owner.test', 'success')`);
      const auditErr = await admin.query(`update audit_events set action = 'x'`).catch((e: unknown) => e);
      expect(dbErrorCode(auditErr)).toBe('append_only');
    } finally {
      await admin.end();
    }
  });

  it('soft-deletes and restores with metadata stamped from the context', async () => {
    const res = await withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, (tx) =>
      softDeleteRow(tx, clinics, { id: clinicA, by: userA, reason: 'unit closed' }),
    );
    expect(res?.after.deletedAt).toBeInstanceOf(Date);
    expect(res?.after.deletedBy).toBe(userA);
    expect(res?.after.updatedBy).toBe(userA);
    const again = await withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, (tx) =>
      softDeleteRow(tx, clinics, { id: clinicA, by: userA, reason: 'twice' }),
    );
    expect(again).toBeNull();
    const restored = await withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, (tx) =>
      restoreRow(tx, clinics, { id: clinicA }),
    );
    expect(restored?.after.deletedAt).toBeNull();
    expect(restored?.after.deletionReason).toBeNull();
  });

  it('stamps created_by from the context and keeps it immutable', async () => {
    const id = newId();
    const row = await withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, async (tx) => {
      await tx.insert(clinics).values({ id, organizationId: orgA, name: 'Stamped', slug: 'stamped' });
      return tx.update(clinics).set({ createdBy: userB, name: 'Stamped 2' }).where(eq(clinics.id, id)).returning();
    });
    expect(row[0]?.createdBy).toBe(userA);
    expect(row[0]?.name).toBe('Stamped 2');
  });
});

describe('audit log', () => {
  it('is append-only, even in system scope', async () => {
    const id = newId();
    await withContext(db, { scope: 'system' }, (tx) =>
      tx.insert(auditEvents).values({ id, actorType: 'system', action: 'test.event', outcome: 'success' }),
    );
    const upd = await withContext(db, { scope: 'system' }, (tx) =>
      tx.update(auditEvents).set({ action: 'tampered' }).where(eq(auditEvents.id, id)),
    ).catch((e: unknown) => e);
    expect(upd).toBeInstanceOf(Error); // no UPDATE privilege for af_app, and a trigger for owners
    const del = await withContext(db, { scope: 'system' }, (tx) => tx.delete(auditEvents).where(eq(auditEvents.id, id))).catch(
      (e: unknown) => e,
    );
    expect(del).toBeInstanceOf(Error);
  });

  it('hides other organizations events in tenant scope', async () => {
    await withContext(db, { scope: 'system' }, (tx) =>
      tx.insert(auditEvents).values([
        { id: newId(), organizationId: orgA, actorType: 'user', action: 'test.a', outcome: 'success' },
        { id: newId(), organizationId: orgB, actorType: 'user', action: 'test.b', outcome: 'success' },
      ]),
    );
    const seen = await withContext(db, { scope: 'tenant', userId: userA, orgId: orgA }, (tx) =>
      tx.select({ action: auditEvents.action }).from(auditEvents),
    );
    expect(seen.map((r) => r.action)).toEqual(['test.a']);
  });
});

describe('founder protection (database backstop)', () => {
  const founderUser = newId();
  beforeAll(async () => {
    await mkUser(founderUser, 'founder');
    await withContext(db, { scope: 'system' }, (tx) => tx.insert(founder).values({ userId: founderUser }));
  });

  it('the founder row can never change or disappear', async () => {
    const e1 = await withContext(db, { scope: 'system' }, (tx) => tx.update(founder).set({ userId: userA })).catch((e: unknown) => e);
    expect(dbErrorCode(e1)).toBe('founder_protected');
    const admin = adminPool();
    try {
      const e2 = await admin.query('delete from founder').catch((e: unknown) => e);
      expect(dbErrorCode(e2)).toBe('founder_protected');
    } finally {
      await admin.end();
    }
  });

  it('the founder cannot be a second time', async () => {
    const e = await withContext(db, { scope: 'system' }, (tx) => tx.insert(founder).values({ userId: userA })).catch((x: unknown) => x);
    expect(dbErrorCode(e)).toBe('unique_violation');
  });

  it('the founder user cannot be disabled, locked or deleted — by anyone', async () => {
    for (const patch of [{ status: 'disabled' as const }, { lockedUntil: new Date(Date.now() + 60_000) }, { deletedAt: new Date() }]) {
      const e = await withContext(db, { scope: 'system', userId: founderUser }, (tx) =>
        tx.update(users).set(patch).where(eq(users.id, founderUser)),
      ).catch((x: unknown) => x);
      expect(dbErrorCode(e)).toBe('founder_protected');
    }
  });

  it('nobody else can remove the founder second factor or end the founder sessions', async () => {
    const factor = newId();
    const session = newId();
    await withContext(db, { scope: 'system', userId: founderUser }, async (tx) => {
      await tx.insert(mfaTotpFactors).values({ id: factor, userId: founderUser, secretCiphertext: 'x', confirmedAt: new Date() });
      await tx.insert(sessions).values({
        id: session, userId: founderUser, kind: 'web', state: 'active',
        idleExpiresAt: new Date(Date.now() + 3600_000), absoluteExpiresAt: new Date(Date.now() + 7200_000),
      });
    });
    const e1 = await withContext(db, { scope: 'system', userId: userA }, (tx) =>
      tx.delete(mfaTotpFactors).where(eq(mfaTotpFactors.id, factor)),
    ).catch((x: unknown) => x);
    expect(dbErrorCode(e1)).toBe('founder_protected');
    const e2 = await withContext(db, { scope: 'system', userId: userA }, (tx) =>
      tx.update(sessions).set({ state: 'revoked' }).where(eq(sessions.id, session)),
    ).catch((x: unknown) => x);
    expect(dbErrorCode(e2)).toBe('founder_protected');
    // The Founder can manage their own factors and sessions.
    await withContext(db, { scope: 'system', userId: founderUser }, (tx) =>
      tx.update(sessions).set({ state: 'revoked' }).where(eq(sessions.id, session)),
    );
  });
});
