import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLE_TEMPLATES, permissionDefinition, splitPermissionKey } from './catalog';
import { UserPermissions } from './engine';
import { grantCovers, isWellFormedScope, targetOfGrantScope, type EffectiveGrant } from './scope';

const ORG = '01900000-0000-7000-8000-000000000001';
const ORG2 = '01900000-0000-7000-8000-000000000002';
const C1 = '01900000-0000-7000-8000-0000000000c1';
const C2 = '01900000-0000-7000-8000-0000000000c2';
const ME = '01900000-0000-7000-8000-0000000000aa';
const OTHER = '01900000-0000-7000-8000-0000000000bb';

let n = 0;
const g = (key: string, scopeType: EffectiveGrant['scopeType'], orgId: string | null = null, clinicId: string | null = null, expiresAt: Date | null = null): EffectiveGrant => ({
  id: `g${++n}`,
  key,
  scopeType,
  orgId,
  clinicId,
  expiresAt,
});

describe('catalog', () => {
  it('has well-formed, unique keys with valid scopes', () => {
    const keys = PERMISSIONS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const p of PERMISSIONS) {
      expect(p.key).toMatch(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
      expect(p.allowedScopes.length).toBeGreaterThan(0);
      if (p.selfService) expect(p.allowedScopes).toEqual(['own']);
      expect(p.label['pt-BR'] && p.label.en && p.label.es).toBeTruthy();
    }
    expect(splitPermissionKey('team.member.read')).toEqual({ module: 'team', resource: 'member', action: 'read' });
    expect(splitPermissionKey('x')).toEqual({ module: 'x', resource: '', action: '' });
    expect(permissionDefinition('nope.nope.nope')).toBeUndefined();
  });
  it('role templates only use scopes their permissions allow', () => {
    for (const t of ROLE_TEMPLATES) {
      for (const p of t.permissions) expect(permissionDefinition(p.key)?.allowedScopes).toContain(p.scope);
      if (t.space === 'platform') expect(t.permissions.every((p) => p.scope === 'platform')).toBe(true);
      else expect(t.permissions.every((p) => p.scope !== 'platform')).toBe(true);
    }
  });
});

describe('scope coverage', () => {
  const platform = { scopeType: 'platform' as const, orgId: null, clinicId: null };
  const org = { scopeType: 'organization' as const, orgId: ORG, clinicId: null };
  const clinic = { scopeType: 'clinic' as const, orgId: ORG, clinicId: C1 };
  const ownAny = { scopeType: 'own' as const, orgId: ORG, clinicId: null };
  const ownC1 = { scopeType: 'own' as const, orgId: ORG, clinicId: C1 };

  it('platform covers everything but the self target', () => {
    expect(grantCovers(platform, { kind: 'platform' }, ME)).toBe(true);
    expect(grantCovers(platform, { kind: 'organization', orgId: ORG }, ME)).toBe(true);
    expect(grantCovers(platform, { kind: 'clinic', orgId: ORG, clinicId: C1 }, ME)).toBe(true);
    expect(grantCovers(platform, { kind: 'own', orgId: ORG, ownerUserId: OTHER }, ME)).toBe(true);
    expect(grantCovers(platform, { kind: 'self' }, ME)).toBe(false);
  });
  it('organization covers its organization, its units and its records', () => {
    expect(grantCovers(org, { kind: 'platform' }, ME)).toBe(false);
    expect(grantCovers(org, { kind: 'organization', orgId: ORG }, ME)).toBe(true);
    expect(grantCovers(org, { kind: 'organization', orgId: ORG2 }, ME)).toBe(false);
    expect(grantCovers(org, { kind: 'clinic', orgId: ORG, clinicId: C2 }, ME)).toBe(true);
    expect(grantCovers(org, { kind: 'clinic', orgId: ORG2, clinicId: C2 }, ME)).toBe(false);
    expect(grantCovers(org, { kind: 'own', orgId: ORG, ownerUserId: OTHER }, ME)).toBe(true);
    expect(grantCovers(org, { kind: 'own', orgId: ORG2, ownerUserId: ME }, ME)).toBe(false);
  });
  it('clinic covers only its unit (and records in it)', () => {
    expect(grantCovers(clinic, { kind: 'organization', orgId: ORG }, ME)).toBe(false);
    expect(grantCovers(clinic, { kind: 'clinic', orgId: ORG, clinicId: C1 }, ME)).toBe(true);
    expect(grantCovers(clinic, { kind: 'clinic', orgId: ORG, clinicId: C2 }, ME)).toBe(false);
    expect(grantCovers(clinic, { kind: 'own', orgId: ORG, clinicId: C1, ownerUserId: OTHER }, ME)).toBe(true);
    expect(grantCovers(clinic, { kind: 'own', orgId: ORG, clinicId: null, ownerUserId: OTHER }, ME)).toBe(false);
    expect(grantCovers(clinic, { kind: 'own', orgId: ORG, ownerUserId: OTHER }, ME)).toBe(false);
  });
  it('own covers only the holder’s records, optionally inside one unit', () => {
    expect(grantCovers(ownAny, { kind: 'own', orgId: ORG, ownerUserId: ME }, ME)).toBe(true);
    expect(grantCovers(ownAny, { kind: 'own', orgId: ORG, clinicId: C2, ownerUserId: ME }, ME)).toBe(true);
    expect(grantCovers(ownAny, { kind: 'own', orgId: ORG, ownerUserId: OTHER }, ME)).toBe(false);
    expect(grantCovers(ownC1, { kind: 'own', orgId: ORG, clinicId: C1, ownerUserId: ME }, ME)).toBe(true);
    expect(grantCovers(ownC1, { kind: 'own', orgId: ORG, clinicId: C2, ownerUserId: ME }, ME)).toBe(false);
    expect(grantCovers(ownAny, { kind: 'organization', orgId: ORG }, ME)).toBe(false);
    expect(grantCovers(ownAny, { kind: 'clinic', orgId: ORG, clinicId: C1 }, ME)).toBe(false);
  });
  it('maps grant scopes to targets and validates their shape', () => {
    expect(targetOfGrantScope(platform)).toEqual({ kind: 'platform' });
    expect(targetOfGrantScope(org)).toEqual({ kind: 'organization', orgId: ORG });
    expect(targetOfGrantScope(clinic)).toEqual({ kind: 'clinic', orgId: ORG, clinicId: C1 });
    expect(targetOfGrantScope(ownAny)).toEqual({ kind: 'organization', orgId: ORG });
    expect(targetOfGrantScope(ownC1)).toEqual({ kind: 'clinic', orgId: ORG, clinicId: C1 });
    expect(() => targetOfGrantScope({ scopeType: 'organization', orgId: null, clinicId: null })).toThrow();
    expect(() => targetOfGrantScope({ scopeType: 'clinic', orgId: ORG, clinicId: null })).toThrow();
    expect(isWellFormedScope(platform)).toBe(true);
    expect(isWellFormedScope({ scopeType: 'platform', orgId: ORG, clinicId: null })).toBe(false);
    expect(isWellFormedScope({ scopeType: 'organization', orgId: ORG, clinicId: C1 })).toBe(false);
    expect(isWellFormedScope({ scopeType: 'clinic', orgId: ORG, clinicId: null })).toBe(false);
    expect(isWellFormedScope(ownAny)).toBe(true);
    expect(isWellFormedScope({ scopeType: 'own', orgId: null, clinicId: null })).toBe(false);
  });
});

describe('UserPermissions', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  const clock = () => now;

  it('denies by default and for unknown permissions', () => {
    const p = new UserPermissions(ME, false, [], clock);
    expect(p.can('team.member.read', { kind: 'organization', orgId: ORG })).toBe(false);
    expect(p.can('unknown.thing.do', { kind: 'platform' })).toBe(false);
    expect(p.holdsAnywhere('team.member.read')).toBe(false);
    expect(p.holdsAnywhere('unknown.thing.do')).toBe(false);
  });

  it('self-service permissions apply only to the self target', () => {
    const p = new UserPermissions(ME, false, [], clock);
    expect(p.authorizingGrant('account.security.manage', { kind: 'self' })).toBe('self_service');
    expect(p.can('account.security.manage', { kind: 'organization', orgId: ORG })).toBe(false);
    expect(p.can('team.member.read', { kind: 'self' })).toBe(false);
    expect(p.holdsAnywhere('account.profile.read')).toBe(true);
  });

  it('the Founder passes every check by code, but self-service stays self-only', () => {
    const f = new UserPermissions(ME, true, [], clock);
    expect(f.authorizingGrant('platform.kill_switch.manage', { kind: 'platform' })).toBe('founder');
    expect(f.can('team.grant.manage', { kind: 'clinic', orgId: ORG, clinicId: C1 })).toBe(true);
    expect(f.can('account.session.manage', { kind: 'organization', orgId: ORG })).toBe(false);
    expect(f.holdsAnywhere('platform.plan.manage')).toBe(true);
    expect(f.reach('team.member.read').platform).toBe(true);
    expect(f.canGrant({ key: 'platform.plan.manage', scopeType: 'platform', orgId: null, clinicId: null, expiresAt: null })).toEqual({ ok: true });
  });

  it('ignores expired grants', () => {
    const p = new UserPermissions(ME, false, [g('team.member.read', 'organization', ORG, null, new Date('2026-11-01'))], clock);
    expect(p.can('team.member.read', { kind: 'organization', orgId: ORG })).toBe(false);
    const q = new UserPermissions(ME, false, [g('team.member.read', 'organization', ORG, null, new Date('2026-12-31'))], clock);
    expect(q.can('team.member.read', { kind: 'organization', orgId: ORG })).toBe(true);
  });

  it('computes the reach of a permission for list filtering', () => {
    const p = new UserPermissions(
      ME,
      false,
      [
        g('team.member.read', 'organization', ORG),
        g('team.member.read', 'clinic', ORG2, C2),
        g('team.member.read', 'own', ORG2),
        g('team.member.read', 'platform'),
        g('org.clinic.read', 'organization', ORG2),
      ],
      clock,
    );
    const r = p.reach('team.member.read');
    expect(r.platform).toBe(true);
    expect([...r.orgIds]).toEqual([ORG]);
    expect([...r.clinics]).toEqual([C2]);
    expect([...r.ownOrgIds]).toEqual([ORG2]);
  });

  describe('canGrant (law 6)', () => {
    const spec = (key: string, scopeType: EffectiveGrant['scopeType'], orgId: string | null, clinicId: string | null = null, expiresAt: Date | null = null) => ({ key, scopeType, orgId, clinicId, expiresAt });

    it('refuses unknown, self-service, out-of-scope and malformed specs', () => {
      const p = new UserPermissions(ME, true, [], clock);
      expect(p.canGrant(spec('nope.nope.nope', 'organization', ORG))).toMatchObject({ reason: 'unknown_permission' });
      expect(p.canGrant(spec('account.profile.read', 'own', ORG))).toMatchObject({ reason: 'self_service' });
      expect(p.canGrant(spec('platform.plan.read', 'organization', ORG))).toMatchObject({ reason: 'scope_not_allowed' });
      expect(p.canGrant(spec('team.member.read', 'clinic', ORG, null))).toMatchObject({ reason: 'malformed_scope' });
    });

    it('requires team.grant.manage over the target', () => {
      const p = new UserPermissions(ME, false, [g('team.member.read', 'organization', ORG)], clock);
      expect(p.canGrant(spec('team.member.read', 'organization', ORG))).toMatchObject({ reason: 'no_manage_permission' });
    });

    it('requires holding the permission within the target scope', () => {
      const p = new UserPermissions(ME, false, [g('team.grant.manage', 'organization', ORG), g('team.member.read', 'clinic', ORG, C1), g('ai.proposal.read', 'clinic', ORG, C1)], clock);
      expect(p.canGrant(spec('team.member.read', 'clinic', ORG, C1))).toEqual({ ok: true });
      expect(p.canGrant(spec('team.member.read', 'clinic', ORG, C2))).toMatchObject({ reason: 'not_held' });
      expect(p.canGrant(spec('team.member.read', 'organization', ORG))).toMatchObject({ reason: 'not_held' });
      expect(p.canGrant(spec('ai.proposal.read', 'own', ORG, C1))).toEqual({ ok: true });
      expect(p.canGrant(spec('team.member.invite', 'clinic', ORG, C1))).toMatchObject({ reason: 'not_held' });
    });

    it('a unit-level manager cannot grant at organization level or in another organization', () => {
      const p = new UserPermissions(ME, false, [g('team.grant.manage', 'clinic', ORG, C1), g('team.member.read', 'organization', ORG), g('ai.proposal.read', 'organization', ORG)], clock);
      expect(p.canGrant(spec('team.member.read', 'clinic', ORG, C1))).toEqual({ ok: true });
      expect(p.canGrant(spec('team.member.read', 'organization', ORG))).toMatchObject({ reason: 'no_manage_permission' });
      expect(p.canGrant(spec('team.member.read', 'organization', ORG2))).toMatchObject({ reason: 'no_manage_permission' });
      expect(p.canGrant(spec('ai.proposal.read', 'own', ORG, null))).toMatchObject({ reason: 'no_manage_permission' });
    });

    it('an own-scope holder cannot grant own scope to others', () => {
      const p = new UserPermissions(ME, false, [g('team.grant.manage', 'organization', ORG), g('ai.proposal.read', 'own', ORG)], clock);
      expect(p.canGrant(spec('ai.proposal.read', 'own', ORG))).toMatchObject({ reason: 'not_held' });
    });

    it('platform grants need platform power', () => {
      const p = new UserPermissions(ME, false, [g('team.grant.manage', 'platform'), g('platform.plan.read', 'platform')], clock);
      expect(p.canGrant(spec('platform.plan.read', 'platform', null))).toEqual({ ok: true });
      expect(p.canGrant(spec('platform.plan.manage', 'platform', null))).toMatchObject({ reason: 'not_held' });
      const q = new UserPermissions(ME, false, [g('team.grant.manage', 'organization', ORG), g('platform.plan.read', 'platform')], clock);
      expect(q.canGrant(spec('platform.plan.read', 'platform', null))).toMatchObject({ reason: 'no_manage_permission' });
    });

    it('cannot pass on an expiring grant for longer than it lasts', () => {
      const until = new Date('2026-12-15T00:00:00Z');
      const p = new UserPermissions(ME, false, [g('team.grant.manage', 'organization', ORG), g('org.audit.read', 'organization', ORG, null, until)], clock);
      expect(p.canGrant(spec('org.audit.read', 'organization', ORG, null, null))).toMatchObject({ reason: 'expiry_exceeds_own' });
      expect(p.canGrant(spec('org.audit.read', 'organization', ORG, null, new Date('2026-12-31')))).toMatchObject({ reason: 'expiry_exceeds_own' });
      expect(p.canGrant(spec('org.audit.read', 'organization', ORG, null, new Date('2026-12-10')))).toEqual({ ok: true });
      const q = new UserPermissions(ME, false, [g('team.grant.manage', 'organization', ORG), g('org.audit.read', 'organization', ORG, null, until), g('org.audit.read', 'platform')], clock);
      expect(q.canGrant(spec('org.audit.read', 'organization', ORG, null, null))).toEqual({ ok: true });
    });
  });
});
