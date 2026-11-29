import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditCount, call, createHarness, expectCode, makeFounder, signIn, stepUp, STRONG_PASSWORD, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let orgId: string;
let unitA: string;
let unitB: string;
let ownerSession: Session;
let ownerRoleId: string;

function linkToken(link: string) {
  return /convite\/([\w-]+)/.exec(link)![1]!;
}

async function acceptNew(email: string, name: string, link: string): Promise<Session> {
  const token = linkToken(link);
  const info = await call<{ existingAccount: boolean; emailMasked: string }>(h, 'auth.invitation.get', { token });
  expect(info.existingAccount).toBe(false);
  expect(info.emailMasked).toMatch(/^.•+@/);
  await call(h, 'auth.invitation.accept', { token, displayName: name, password: STRONG_PASSWORD });
  return signIn(h, email);
}

beforeAll(async () => {
  h = await createHarness('team');
  founder = await makeFounder(h);
  const created = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(
    h,
    'platform.organization.create',
    { name: 'Clínica Aurora', clinics: [{ name: 'Aurora Centro', state: 'SP' }, { name: 'Aurora Jardins', state: 'SP' }], owner: { email: 'marina@aurora.com.br', displayName: 'Dra. Marina Alves' } },
    { session: founder },
  );
  orgId = created.organizationId;
  [unitA, unitB] = created.clinicIds as [string, string];
  ownerSession = await acceptNew('marina@aurora.com.br', 'Dra. Marina Alves', created.ownerInvitationLink);
  await stepUp(h, ownerSession);
  const roles = await call<{ items: { id: string; systemKey: string | null }[] }>(h, 'team.role.list', {}, { session: ownerSession, tenant: { orgId } });
  ownerRoleId = roles.items.find((r) => r.systemKey === 'owner')!.id;
});
afterAll(() => h.close());

describe('organization owner', () => {
  it('received the owner template grants, scoped to the organization', async () => {
    const me = await call<{ grants: { key: string; scopeType: string }[]; memberships: { clinics: unknown[] }[] }>(h, 'auth.session.get', {}, { session: ownerSession });
    expect(me.grants.some((g) => g.key === 'team.grant.manage' && g.scopeType === 'organization')).toBe(true);
    expect(me.grants.every((g) => g.scopeType !== 'platform')).toBe(true);
    expect(me.memberships[0]?.clinics).toHaveLength(2);
    expect(ownerRoleId).toBeTruthy();
  });

  it('cannot reach platform actions or another organization (default deny, audited)', async () => {
    const before = await auditCount(h, { action: 'platform.plan.list', outcome: 'denied' });
    await expectCode(call(h, 'platform.plan.list', {}, { session: ownerSession }), 'permission_denied');
    expect(await auditCount(h, { action: 'platform.plan.list', outcome: 'denied' })).toBe(before + 1);
    const other = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Outra Clínica', clinics: [{ name: 'Sede' }], owner: { email: 'dono@outra.com', displayName: 'Dono Outra' } }, { session: founder });
    await expectCode(call(h, 'team.member.list', {}, { session: ownerSession, tenant: { orgId: other.organizationId } }), 'permission_denied');
  });
});

describe('invitations and grants (law 6)', () => {
  let managerSession: Session;
  let managerId: string;
  let proId: string;

  it('the owner invites a unit manager with the template for unit A only', async () => {
    const roles = await call<{ items: { id: string; systemKey: string | null }[] }>(h, 'team.role.list', {}, { session: ownerSession, tenant: { orgId } });
    const mgrRole = roles.items.find((r) => r.systemKey === 'unit_manager')!;
    const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'carla@aurora.com.br', displayName: 'Carla Nunes', roleId: mgrRole.id, clinicIds: [unitA] }, { session: ownerSession, tenant: { orgId } });
    expect(h.mailer.last('invitation')?.to).toBe('carla@aurora.com.br');
    managerSession = await acceptNew('carla@aurora.com.br', 'Carla Nunes', inv.link);
    managerId = managerSession.userId;
    const me = await call<{ grants: { key: string; scopeType: string; clinicId: string | null }[] }>(h, 'auth.session.get', {}, { session: managerSession });
    expect(me.grants.every((g) => g.scopeType === 'clinic' && g.clinicId === unitA)).toBe(true);
    await expectCode(call(h, 'auth.invitation.get', { token: linkToken(inv.link) }), 'invitation_invalid');
  });

  it('the unit manager sees only unit A and can only grant what they hold, there', async () => {
    await stepUp(h, managerSession);
    const list = await call<{ items: { userId: string }[] }>(h, 'team.member.list', {}, { session: managerSession, tenant: { orgId, clinicId: unitA } });
    expect(list.items.map((m) => m.userId)).toContain(managerId);
    await expectCode(call(h, 'team.member.list', {}, { session: managerSession, tenant: { orgId } }), 'permission_denied');
    await expectCode(call(h, 'team.member.list', {}, { session: managerSession, tenant: { orgId, clinicId: unitB } }), 'permission_denied');

    // Invite a professional into unit A with a grant the manager holds there: allowed.
    const ok = await call<{ link: string }>(
      h,
      'team.invitation.create',
      { email: 'pro@aurora.com.br', displayName: 'Paula Siqueira', clinicIds: [unitA], grants: [{ permissionKey: 'org.clinic.read', scopeType: 'clinic', clinicId: unitA }] },
      { session: managerSession, tenant: { orgId, clinicId: unitA } },
    );
    const pro = await acceptNew('pro@aurora.com.br', 'Paula Siqueira', ok.link);
    proId = pro.userId;

    // Grant something the manager does not hold (billing) — refused and audited.
    await expectCode(
      call(h, 'team.grant.create', { userId: proId, permissionKey: 'billing.subscription.read', scopeType: 'organization' }, { session: managerSession, tenant: { orgId, clinicId: unitA } }),
      'cannot_grant',
    );
    // Grant at organization scope (outside the manager's scope) — refused.
    await expectCode(
      call(h, 'team.grant.create', { userId: proId, permissionKey: 'org.clinic.read', scopeType: 'organization' }, { session: managerSession, tenant: { orgId, clinicId: unitA } }),
      'cannot_grant',
    );
    // In unit B — refused.
    await expectCode(
      call(h, 'team.grant.create', { userId: proId, permissionKey: 'org.clinic.read', scopeType: 'clinic', clinicId: unitB }, { session: managerSession, tenant: { orgId, clinicId: unitA } }),
      'cannot_grant',
    );
    // Within unit A — allowed.
    const g = await call<{ id: string; created: boolean }>(h, 'team.grant.create', { userId: proId, permissionKey: 'team.member.read', scopeType: 'clinic', clinicId: unitA }, { session: managerSession, tenant: { orgId, clinicId: unitA } });
    expect(g.created).toBe(true);
    expect(await auditCount(h, { action: 'team.grant.create', outcome: 'denied' })).toBeGreaterThanOrEqual(3);
  });

  it('a unit manager only changes units within their own scope', async () => {
    // rafael-like member: the professional invited into unit A, then given unit B by the owner.
    await call(h, 'team.member.update', { userId: proId, clinicIds: [unitA, unitB] }, { session: ownerSession, tenant: { orgId } });
    const e = await expectCode(
      call(h, 'team.member.update', { userId: proId, clinicIds: [unitA] }, { session: managerSession, tenant: { orgId, clinicId: unitA } }),
      'permission_denied',
    );
    expect(e.details).toMatchObject({ reason: 'unit_outside_scope', clinicId: unitB });
    await call(h, 'team.member.update', { userId: proId, title: 'Biomédica' }, { session: managerSession, tenant: { orgId, clinicId: unitA } });
    await expectCode(
      call(h, 'team.member.update', { userId: proId, title: 'x' }, { session: managerSession, tenant: { orgId, clinicId: unitB } }),
      'permission_denied',
    );
    await call(h, 'team.member.update', { userId: proId, clinicIds: [unitA] }, { session: ownerSession, tenant: { orgId } });
  });

  it('nobody can change their own permissions', async () => {
    await expectCode(
      call(h, 'team.grant.create', { userId: managerId, permissionKey: 'org.clinic.read', scopeType: 'clinic', clinicId: unitA }, { session: managerSession, tenant: { orgId, clinicId: unitA } }),
      'cannot_grant_self',
    );
  });

  it('an invitation with a grant the inviter does not hold is refused up front', async () => {
    await expectCode(
      call(h, 'team.invitation.create', { email: 'x@aurora.com.br', clinicIds: [unitA], grants: [{ permissionKey: 'org.audit.read', scopeType: 'organization' }] }, { session: managerSession, tenant: { orgId, clinicId: unitA } }),
      'cannot_grant',
    );
    await expectCode(
      call(h, 'team.invitation.create', { email: 'y@aurora.com.br', clinicIds: [unitB] }, { session: managerSession, tenant: { orgId, clinicId: unitA } }),
      'permission_denied',
    );
  });

  it('the per-permission editor applies a full set atomically, and only within law 6', async () => {
    const cat = await call<{ items: { key: string; grantableScopes: string[] }[] }>(h, 'team.permission.catalog', {}, { session: ownerSession, tenant: { orgId } });
    expect(cat.items.find((i) => i.key === 'team.grant.manage')?.grantableScopes).toContain('organization');
    expect(cat.items.some((i) => i.key.startsWith('platform.'))).toBe(false);
    const r = await call<{ added: number; removed: number }>(
      h,
      'team.grant.set',
      { userId: proId, grants: [{ permissionKey: 'org.clinic.read', scopeType: 'clinic', clinicId: unitA }, { permissionKey: 'billing.entitlement.read', scopeType: 'organization' }] },
      { session: ownerSession, tenant: { orgId } },
    );
    expect(r).toMatchObject({ added: 1, removed: 1 });
    const member = await call<{ grants: { id: string; key: string }[] }>(h, 'team.member.get', { userId: proId }, { session: ownerSession, tenant: { orgId } });
    expect(member.grants.map((g) => g.key).sort()).toEqual(['billing.entitlement.read', 'org.clinic.read']);
    // Revoke and restore one grant.
    const target = member.grants.find((g) => g.key === 'billing.entitlement.read')!;
    await call(h, 'team.grant.revoke', { grantId: target.id, reason: 'not needed now' }, { session: ownerSession, tenant: { orgId } });
    await call(h, 'team.grant.restore', { grantId: target.id }, { session: ownerSession, tenant: { orgId } });
    // The manager cannot revoke an organization-level grant (they could not grant it).
    await stepUp(h, managerSession);
    await expectCode(call(h, 'team.grant.revoke', { grantId: target.id, reason: 'trying' }, { session: managerSession, tenant: { orgId, clinicId: unitA } }), 'cannot_grant');
  });

  it('permission changes take effect immediately (cache invalidated)', async () => {
    const pro = await signIn(h, 'pro@aurora.com.br', STRONG_PASSWORD, { totpSecret: (await signInSecret('pro@aurora.com.br')) });
    await call(h, 'billing.entitlement.get', {}, { session: pro, tenant: { orgId } });
    const member = await call<{ grants: { id: string; key: string }[] }>(h, 'team.member.get', { userId: proId }, { session: ownerSession, tenant: { orgId } });
    const g = member.grants.find((x) => x.key === 'billing.entitlement.read')!;
    await call(h, 'team.grant.revoke', { grantId: g.id, reason: 'removing access' }, { session: ownerSession, tenant: { orgId } });
    await expectCode(call(h, 'billing.entitlement.get', {}, { session: pro, tenant: { orgId } }), 'permission_denied');
  });

  it('removes a member (soft) and restores them with their grants', async () => {
    await call(h, 'team.member.remove', { userId: proId, reason: 'left the clinic' }, { session: ownerSession, tenant: { orgId } });
    const removed = await call<{ items: { userId: string; status: string }[] }>(h, 'team.member.list', { status: 'removed' }, { session: ownerSession, tenant: { orgId } });
    expect(removed.items.find((m) => m.userId === proId)?.status).toBe('removed');
    const r = await call<{ restoredGrants: number }>(h, 'team.member.restore', { userId: proId }, { session: ownerSession, tenant: { orgId } });
    expect(r.restoredGrants).toBeGreaterThan(0);
    const active = await call<{ items: { userId: string }[] }>(h, 'team.member.list', {}, { session: ownerSession, tenant: { orgId } });
    expect(active.items.map((m) => m.userId)).toContain(proId);
    await call(h, 'team.member.update', { userId: proId, title: 'Biomédica', clinicIds: [unitA, unitB] }, { session: ownerSession, tenant: { orgId } });
    const got = await call<{ title: string; clinicIds: string[] }>(h, 'team.member.get', { userId: proId }, { session: ownerSession, tenant: { orgId } });
    expect(got.title).toBe('Biomédica');
    expect(got.clinicIds.sort()).toEqual([unitA, unitB].sort());
  });

  it('manages invitations: list, resend, revoke', async () => {
    const inv = await call<{ id: string; link: string }>(h, 'team.invitation.create', { email: 'late@aurora.com.br', clinicIds: [unitB], roleId: ownerRoleId }, { session: ownerSession, tenant: { orgId } });
    const list = await call<{ items: { id: string; status: string }[] }>(h, 'team.invitation.list', {}, { session: ownerSession, tenant: { orgId } });
    expect(list.items.find((i) => i.id === inv.id)?.status).toBe('pending');
    const again = await call<{ link: string }>(h, 'team.invitation.resend', { invitationId: inv.id }, { session: ownerSession, tenant: { orgId } });
    await expectCode(call(h, 'auth.invitation.get', { token: linkToken(inv.link) }), 'invitation_invalid');
    await call(h, 'team.invitation.revoke', { invitationId: inv.id }, { session: ownerSession, tenant: { orgId } });
    await expectCode(call(h, 'auth.invitation.get', { token: linkToken(again.link) }), 'invitation_invalid');
    await expectCode(call(h, 'team.invitation.create', { email: 'marina@aurora.com.br', clinicIds: [] }, { session: ownerSession, tenant: { orgId } }), 'already_exists');
  });

  it('roles are editable templates with soft delete and restore', async () => {
    const created = await call<{ id: string }>(h, 'team.role.create', { name: 'Secretária noturna', permissions: [{ permissionKey: 'team.member.read', scopeType: 'clinic' }] }, { session: ownerSession, tenant: { orgId } });
    await expectCode(call(h, 'team.role.create', { name: 'Bad', permissions: [{ permissionKey: 'platform.plan.read', scopeType: 'platform' }] }, { session: ownerSession, tenant: { orgId } }), 'validation_failed');
    await call(h, 'team.role.update', { roleId: created.id, name: 'Secretária', permissions: [{ permissionKey: 'org.clinic.read', scopeType: 'clinic' }] }, { session: ownerSession, tenant: { orgId } });
    await call(h, 'team.role.delete', { roleId: created.id, reason: 'merged' }, { session: ownerSession, tenant: { orgId } });
    const withDeleted = await call<{ items: { id: string; deleted: boolean; permissions: unknown[] }[] }>(h, 'team.role.list', { includeDeleted: true }, { session: ownerSession, tenant: { orgId } });
    expect(withDeleted.items.find((r) => r.id === created.id)).toMatchObject({ deleted: true, permissions: [{ permissionKey: 'org.clinic.read', scopeType: 'clinic' }] });
    await call(h, 'team.role.restore', { roleId: created.id }, { session: ownerSession, tenant: { orgId } });
  });
});

describe('the Founder is untouchable (law 5)', () => {
  it('nobody can act on the Founder; every attempt is refused and audited', async () => {
    // Make the Founder a member so org admins could try.
    const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'founder@example.com', clinicIds: [unitA] }, { session: ownerSession, tenant: { orgId } });
    await call(h, 'auth.invitation.accept', { token: linkToken(inv.link) }, { session: founder });
    const before = await auditCount(h, { action: 'team.member.remove', outcome: 'denied' });
    await expectCode(call(h, 'team.member.remove', { userId: founder.userId, reason: 'attempt' }, { session: ownerSession, tenant: { orgId } }), 'founder_protected');
    await expectCode(call(h, 'team.member.update', { userId: founder.userId, status: 'suspended' }, { session: ownerSession, tenant: { orgId } }), 'founder_protected');
    await expectCode(call(h, 'team.member.sign_out', { userId: founder.userId, reason: 'attempt' }, { session: ownerSession, tenant: { orgId } }), 'founder_protected');
    await expectCode(call(h, 'team.grant.create', { userId: founder.userId, permissionKey: 'org.clinic.read', scopeType: 'organization' }, { session: ownerSession, tenant: { orgId } }), 'founder_protected');
    expect(await auditCount(h, { action: 'team.member.remove', outcome: 'denied' })).toBe(before + 1);
  });

  it('a platform admin cannot lock, disable or reset the Founder’s 2FA', async () => {
    const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'ops@platform.dev', grants: [{ permissionKey: 'platform.user.manage', scopeType: 'platform' }, { permissionKey: 'platform.user.read', scopeType: 'platform' }] }, { session: founder });
    const ops = await acceptNew('ops@platform.dev', 'Ops Admin', inv.link);
    await stepUp(h, ops);
    for (const operation of ['lock', 'disable'] as const) {
      await expectCode(call(h, 'platform.user.manage', { userId: founder.userId, operation, reason: 'attempt' }, { session: ops }), 'founder_protected');
    }
    await expectCode(call(h, 'platform.user.reset_mfa', { userId: founder.userId, reason: 'attempt' }, { session: ops }), 'founder_protected');
    expect(await auditCount(h, { action: 'platform.user.reset_mfa', outcome: 'denied' })).toBe(1);
    // … but can lock a normal account, which ends its sessions.
    const pro = await call<{ items: { id: string; email: string }[] }>(h, 'platform.user.list', { email: 'pro@aurora.com.br' }, { session: ops });
    await call(h, 'platform.user.manage', { userId: pro.items[0]!.id, operation: 'lock', minutes: 5, reason: 'suspicious activity' }, { session: ops });
    await expectCode(call(h, 'auth.sign_in', { email: 'pro@aurora.com.br', password: STRONG_PASSWORD }), 'account_locked');
    await call(h, 'platform.user.manage', { userId: pro.items[0]!.id, operation: 'unlock', reason: 'verified' }, { session: ops });
  });

  it('the platform team list includes the Founder and the platform member', async () => {
    const team = await call<{ items: { userId: string; isFounder: boolean }[] }>(h, 'team.member.list', {}, { session: founder });
    expect(team.items.find((m) => m.isFounder)?.userId).toBe(founder.userId);
    expect(team.items.length).toBe(2);
  });
});

const secrets = new Map<string, string>();
async function signInSecret(email: string): Promise<string> {
  const { withContext, users, mfaTotpFactors } = await import('@af/db');
  const { eq, isNotNull, and } = await import('drizzle-orm');
  const { aadFor } = await import('../src/index');
  if (secrets.has(email)) return secrets.get(email)!;
  const row = await withContext(h.services.db, { scope: 'system' }, async (tx) => {
    const id = (await tx.select({ id: users.id, bidx: users.emailBidx }).from(users)).find((u) => u.bidx.equals(h.services.crypto.blindIndex('email', email)))!.id;
    const [f] = await tx.select().from(mfaTotpFactors).where(and(eq(mfaTotpFactors.userId, id), isNotNull(mfaTotpFactors.confirmedAt)));
    return f!;
  });
  const secret = await h.services.crypto.decrypt(row.secretCiphertext, aadFor('mfa_totp_factors', 'secret', row.id));
  secrets.set(email, secret);
  return secret;
}
