import { and, eq, isNull, sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rolePermissions, roles, roleTemplateOffers, withContext } from '@af/db';
import { syncRoleTemplates } from '../src/permissions/sync';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, type Harness } from './harness';

let h: Harness;
let c: ClinicFixture;

beforeAll(async () => {
  h = await createHarness('roletpl');
  c = await clinicFixture(h);
});
afterAll(() => h.close());

const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);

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
