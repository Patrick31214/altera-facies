import { and, eq, isNull, sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grants, newId, rolePermissions, roles, roleTemplateOffers, withContext } from '@af/db';
import { holderPlace, syncRoleTemplates } from '../src/permissions/sync';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { STRONG_PASSWORD, call, createHarness, expectCode, signIn, type Harness, type Session } from './harness';

let h: Harness;
let c: ClinicFixture;

beforeAll(async () => {
  h = await createHarness('roletpl');
  c = await clinicFixture(h);
});
afterAll(() => h.close());

const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);

/** Plays an older release: the template permission was never offered to the role (and, unless kept, never granted to its holders). */
async function rewind(roleId: string, key: string, opts: { keepHolderGrants?: boolean } = {}) {
  const admin = new Client({ connectionString: h.adminUrl });
  await admin.connect();
  try {
    await admin.query('set session_replication_role = replica');
    await admin.query('delete from role_template_offers where role_id = $1 and permission_key = $2', [roleId, key]);
    await admin.query('delete from role_permissions where role_id = $1 and permission_key = $2', [roleId, key]);
    if (!opts.keepHolderGrants) await admin.query('delete from grants where source_role_id = $1 and permission_key = $2', [roleId, key]);
  } finally {
    await admin.end();
  }
}
const holderGrants = (userId: string, key: string) =>
  sys((tx) => tx.select({ scope: grants.scopeType, orgId: grants.organizationId, clinicId: grants.clinicId, note: grants.note }).from(grants).where(and(eq(grants.userId, userId), eq(grants.permissionKey, key), isNull(grants.deletedAt))));

async function ownerRole() {
  const [r] = await sys((tx) => tx.select().from(roles).where(and(eq(roles.organizationId, c.orgId), eq(roles.systemKey, 'owner'))));
  return r!;
}
const holds = (roleId: string, key: string) =>
  sys((tx) => tx.select({ id: rolePermissions.id }).from(rolePermissions).where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.permissionKey, key), isNull(rolePermissions.deletedAt)))).then((r) => r.length > 0);

describe('built-in roles follow their templates', () => {
  it('a new organization has every template permission recorded as offered', async () => {
    const role = await ownerRole();
    const offers = await sys((tx) => tx.select().from(roleTemplateOffers).where(eq(roleTemplateOffers.roleId, role.id)));
    const perms = await sys((tx) => tx.select().from(rolePermissions).where(and(eq(rolePermissions.roleId, role.id), isNull(rolePermissions.deletedAt))));
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.length).toBe(perms.length);
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 0, roles: 0 });
  });

  it('a permission a release adds to a template is granted once, with an audit event', async () => {
    const role = await ownerRole();
    const key = 'anamnesis.response.read';
    // As if the organization was created before the anamnesis module shipped.
    // (The application role can never delete rows; the owner connection plays the old release.)
    const admin = new Client({ connectionString: h.adminUrl });
    await admin.connect();
    try {
      // Triggers forbid hard deletes; replica mode is the superuser's way to rewind history in a test.
      await admin.query('set session_replication_role = replica');
      await admin.query('delete from role_template_offers where role_id = $1 and permission_key = $2', [role.id, key]);
      await admin.query('delete from role_permissions where role_id = $1 and permission_key = $2', [role.id, key]);
      await admin.query('delete from grants where source_role_id = $1 and permission_key = $2', [role.id, key]);
    } finally {
      await admin.end();
    }
    expect(await holds(role.id, key)).toBe(false);
    h.services.permissions.invalidate('*');
    const patient = await call<{ id: string }>(h, 'patients.create', { fullName: 'Paciente Template' }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'anamnesis.responses.by_patient', { patientId: patient.id }, { session: c.owner, tenant: c.tenant }), 'permission_denied');
    const r = await syncRoleTemplates(h.services.db);
    expect(r.granted).toBe(1);
    expect(await holds(role.id, key)).toBe(true);
    // …and the owner, who holds the role, can use it at once.
    h.services.permissions.invalidate('*');
    await call(h, 'anamnesis.responses.by_patient', { patientId: patient.id }, { session: c.owner, tenant: c.tenant });
    const audit = await sys((tx) => tx.execute(sql`select metadata from audit_events where action = 'roles.template_upgrade' and target_id = ${role.id}`));
    expect(JSON.stringify(audit.rows[0])).toContain(key);
  });

  it('a permission the organization removed is never added back', async () => {
    const role = await ownerRole();
    const key = 'anamnesis.response.read';
    await sys((tx) => tx.update(rolePermissions).set({ deletedAt: new Date(), deletionReason: 'removed by the owner' }).where(and(eq(rolePermissions.roleId, role.id), eq(rolePermissions.permissionKey, key))));
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 0, roles: 0 });
    expect(await holds(role.id, key)).toBe(false);
  });
});

describe('holders of a built-in role receive what the template added, at the places they hold it', () => {
  let reception: Session;
  let receptionRoleId: string;
  beforeAll(async () => {
    reception = await c.member('reception', 'recepcao@roletpl.test', 'Recepção');
    const [r] = await sys((tx) => tx.select().from(roles).where(and(eq(roles.organizationId, c.orgId), eq(roles.systemKey, 'reception'))));
    receptionRoleId = r!.id;
  });

  it('a unit-scoped permission reaches the member at the unit they hold the role in', async () => {
    await rewind(receptionRoleId, 'org.clinic.read');
    expect(await holderGrants(reception.userId, 'org.clinic.read')).toEqual([]);
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 1, roles: 1 });
    expect(await holderGrants(reception.userId, 'org.clinic.read')).toEqual([{ scope: 'clinic', orgId: c.orgId, clinicId: c.clinicId, note: 'role template upgrade' }]);
  });

  it('an own-scoped permission reaches the member in the organization', async () => {
    await rewind(receptionRoleId, 'ai.proposal.read');
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 1, roles: 1 });
    expect(await holderGrants(reception.userId, 'ai.proposal.read')).toEqual([{ scope: 'own', orgId: c.orgId, clinicId: null, note: 'role template upgrade' }]);
  });

  it('a member who already holds the permission at that place is left as is', async () => {
    await rewind(receptionRoleId, 'team.member.read', { keepHolderGrants: true });
    const before = await holderGrants(reception.userId, 'team.member.read');
    expect(before).toHaveLength(1);
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 1, roles: 1 });
    expect(await holderGrants(reception.userId, 'team.member.read')).toEqual(before);
    expect(await holds(receptionRoleId, 'team.member.read')).toBe(true);
  });

  it('platform roles reach the platform team members who hold them', async () => {
    const platformRoles = await call<{ items: { id: string; systemKey: string | null }[] }>(h, 'team.role.list', {}, { session: c.founder });
    const supportRole = platformRoles.items.find((r) => r.systemKey === 'platform_support')!;
    const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'suporte@roletpl.test', displayName: 'Suporte', roleId: supportRole.id }, { session: c.founder });
    await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(inv.link)![1]!, displayName: 'Suporte', password: STRONG_PASSWORD });
    const support = await signIn(h, 'suporte@roletpl.test');
    expect(await holderGrants(support.userId, 'platform.audit.read')).toHaveLength(1);
    await rewind(supportRole.id, 'platform.audit.read');
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 1, roles: 1 });
    expect(await holderGrants(support.userId, 'platform.audit.read')).toEqual([{ scope: 'platform', orgId: null, clinicId: null, note: 'role template upgrade' }]);
  });

  it('roles whose template is gone, or that sit in the wrong space, are skipped', async () => {
    await sys(async (tx) => {
      await tx.insert(roles).values({ id: newId(), organizationId: c.orgId, name: 'Antigo', systemKey: 'retired_template' });
      await tx.insert(roles).values({ id: newId(), organizationId: null, name: 'Fora do lugar', systemKey: 'owner' });
      await tx.insert(roles).values({ id: newId(), organizationId: c.orgId, name: 'Fora do lugar', systemKey: 'platform_support' });
    });
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 0, roles: 0 });
  });
});

describe('where a role holder receives a permission', () => {
  const at = (scope: string, orgId: string | null, clinicId: string | null) => ({ userId: 'u', orgId, clinicId, scope });
  it('maps each permission scope to the places that can carry it', () => {
    expect(holderPlace('platform', at('platform', null, null))).toEqual({ userId: 'u', orgId: null, clinicId: null });
    expect(holderPlace('platform', at('organization', 'o', null))).toBeNull();
    expect(holderPlace('clinic', at('clinic', 'o', 'c'))).toEqual({ userId: 'u', orgId: 'o', clinicId: 'c' });
    expect(holderPlace('clinic', at('organization', 'o', null))).toBeNull();
    expect(holderPlace('organization', at('clinic', 'o', 'c'))).toEqual({ userId: 'u', orgId: 'o', clinicId: null });
    expect(holderPlace('own', at('platform', null, null))).toBeNull();
  });
});

describe('an offer lost while the role kept the permission', () => {
  it('is recorded again without granting anything twice', async () => {
    const role = await ownerRole();
    const admin = new Client({ connectionString: h.adminUrl });
    await admin.connect();
    try {
      await admin.query('set session_replication_role = replica');
      await admin.query("delete from role_template_offers where role_id = $1 and permission_key = 'org.clinic.read'", [role.id]);
    } finally {
      await admin.end();
    }
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 0, roles: 0 });
    const offers = await sys((tx) => tx.select().from(roleTemplateOffers).where(and(eq(roleTemplateOffers.roleId, role.id), eq(roleTemplateOffers.permissionKey, 'org.clinic.read'))));
    expect(offers.length).toBeGreaterThan(0);
  });
});
