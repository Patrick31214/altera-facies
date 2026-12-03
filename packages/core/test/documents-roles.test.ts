import { and, eq, inArray, isNull } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grants, roles, roleTemplateOffers, withContext } from '@af/db';
import { syncRoleTemplates } from '../src/permissions/sync';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, type Harness, type Session } from './harness';

/**
 * The documents module reaches organizations created before it shipped: the built-in roles get
 * its permissions at the template's scopes (the professional's own-patients signature, the unit's
 * documents), their holders get the grants at the places they already hold the role, and a grant
 * someone already holds is left as it is.
 */
let h: Harness;
let c: ClinicFixture;
let pro: Session;
let rec: Session;

const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);
const KEYS = ['documents.document.read', 'documents.document.issue', 'documents.signature.professional', 'documents.evidence.read'];

beforeAll(async () => {
  h = await createHarness('docroles');
  c = await clinicFixture(h);
  pro = await c.member('professional', 'pro@docroles.test', 'Dra. Pro');
  rec = await c.member('reception', 'rec@docroles.test', 'Rita');
});
afterAll(() => h.close());

async function roleId(systemKey: string) {
  const [r] = await sys((tx) => tx.select({ id: roles.id }).from(roles).where(and(eq(roles.organizationId, c.orgId), eq(roles.systemKey, systemKey))));
  return r!.id;
}

/** As if the organization was created before the documents module shipped (the owner connection rewinds history). */
async function rewind(role: string, keys: string[], keepGrantOf: string | null = null) {
  const admin = new Client({ connectionString: h.adminUrl });
  await admin.connect();
  try {
    await admin.query('set session_replication_role = replica');
    await admin.query('delete from role_template_offers where role_id = $1 and permission_key = any($2)', [role, keys]);
    await admin.query('delete from role_permissions where role_id = $1 and permission_key = any($2)', [role, keys]);
    await admin.query('delete from grants where source_role_id = $1 and permission_key = any($2) and ($3::text is null or permission_key <> $3)', [role, keys, keepGrantOf]);
  } finally {
    await admin.end();
  }
  h.services.permissions.invalidate('*');
}

const grantsOf = (userId: string) =>
  sys((tx) =>
    tx
      .select({ key: grants.permissionKey, scope: grants.scopeType, clinicId: grants.clinicId, note: grants.note })
      .from(grants)
      .where(and(eq(grants.userId, userId), inArray(grants.permissionKey, KEYS), isNull(grants.deletedAt))),
  );

describe('documents permissions on existing organizations', () => {
  it('upgrades the built-in roles at their scopes and grants the holders where they hold the role', async () => {
    const professional = await roleId('professional');
    const reception = await roleId('reception');
    // The professional keeps a grant of one key (given by hand earlier): it is not duplicated.
    await rewind(professional, KEYS, 'documents.document.read');
    await rewind(reception, KEYS);
    const patient = await call<{ id: string }>(h, 'patients.create', { fullName: 'Paciente Antigo', responsibleProfessionalId: pro.userId }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'documents.list', { patientId: patient.id }, { session: rec, tenant: c.tenant }), 'permission_denied');

    const r = await syncRoleTemplates(h.services.db);
    expect(r.roles).toBeGreaterThanOrEqual(2);
    h.services.permissions.invalidate('*');

    const proGrants = await grantsOf(pro.userId);
    expect(proGrants.filter((g) => g.key === 'documents.document.read')).toHaveLength(1);
    expect(proGrants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'documents.document.issue', scope: 'clinic', clinicId: c.clinicId, note: 'role template upgrade' }),
        expect.objectContaining({ key: 'documents.signature.professional', scope: 'own', clinicId: null, note: 'role template upgrade' }),
        expect.objectContaining({ key: 'documents.evidence.read', scope: 'own', clinicId: null }),
      ]),
    );
    const recGrants = await grantsOf(rec.userId);
    expect(recGrants.map((g) => `${g.key}@${g.scope}`).sort()).toEqual(['documents.document.issue@clinic', 'documents.document.read@clinic']);

    // Both can use the module at once; a second run changes nothing.
    await call(h, 'documents.list', { patientId: patient.id }, { session: rec, tenant: c.tenant });
    await call(h, 'documents.list', { patientId: patient.id }, { session: pro, tenant: c.tenant });
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 0, roles: 0 });
  });

  it('leaves alone a built-in role whose template a release retired, and an organization role named like a platform one', async () => {
    // Rows an older release left behind (the owner connection plays it): neither has a template in this space.
    const admin = new Client({ connectionString: h.adminUrl });
    await admin.connect();
    let retired = '';
    let misplaced = '';
    try {
      retired = (await admin.query<{ id: string }>(`insert into roles (organization_id, name, system_key) values ($1, 'Recepção antiga', 'front_desk_v0') returning id`, [c.orgId])).rows[0]!.id;
      misplaced = (await admin.query<{ id: string }>(`insert into roles (organization_id, name, system_key) values ($1, 'Suporte antigo', 'platform_support') returning id`, [c.orgId])).rows[0]!.id;
    } finally {
      await admin.end();
    }
    expect(await syncRoleTemplates(h.services.db)).toEqual({ granted: 0, roles: 0 });
    const offers = await sys((tx) => tx.select({ id: roleTemplateOffers.id }).from(roleTemplateOffers).where(inArray(roleTemplateOffers.roleId, [retired, misplaced])));
    expect(offers).toHaveLength(0);
  });
});
