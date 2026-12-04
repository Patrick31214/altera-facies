import { describe, expect, it } from 'vitest';
import { UserPermissions } from '../permissions/engine';
import type { EffectiveGrant } from '../permissions/scope';
import type { Actor } from '../actions/types';
import { assertRecordAccess, holdsUnitWide, inClinic, ownInClinic, ownOrPlatform } from './access';

const ORG = '0193a5f2-0000-7000-8000-00000000000a';
const OTHER_ORG = '0193a5f2-0000-7000-8000-00000000000b';
const UNIT = '0193a5f2-0000-7000-8000-0000000000c1';
const UNIT2 = '0193a5f2-0000-7000-8000-0000000000c2';
const ME = '0193a5f2-0000-7000-8000-0000000000d1';
const SOMEONE = '0193a5f2-0000-7000-8000-0000000000d2';

const actor = (userId = ME, isFounder = false): Actor => ({ userId, isFounder, sessionId: 's', sessionKind: 'web', sessionState: 'active', stepUpAt: null, locale: 'pt-BR', deviceId: null });
let seq = 0;
const grant = (key: string, scopeType: EffectiveGrant['scopeType'], orgId: string | null, clinicId: string | null): EffectiveGrant => ({ id: `g${++seq}`, key, scopeType, orgId, clinicId, expiresAt: null });
const ctx = (grants: EffectiveGrant[], tenant: { orgId: string | null; clinicId: string | null } = { orgId: ORG, clinicId: UNIT }, founder = false) => ({
  actor: actor(ME, founder),
  perms: new UserPermissions(ME, founder, grants),
  tenant,
});
const READ = 'face3d.reconstruction.read';
const mine = { organizationId: ORG, clinicId: UNIT, ownerUserId: ME };
const theirs = { organizationId: ORG, clinicId: UNIT, ownerUserId: SOMEONE };

describe('3D record access (law 4)', () => {
  it('own-scope holders see only what they requested', () => {
    const c = ctx([grant(READ, 'own', ORG, UNIT)]);
    expect(() => assertRecordAccess(c, READ, mine)).not.toThrow();
    expect(() => assertRecordAccess(c, READ, theirs)).toThrow('not_found');
    expect(() => assertRecordAccess(c, READ, { ...theirs, ownerUserId: null })).toThrow('not_found');
    expect(holdsUnitWide(c, READ)).toBe(false);
  });

  it('unit holders see every record of their unit, organisation holders every unit', () => {
    const unit = ctx([grant(READ, 'clinic', ORG, UNIT)]);
    expect(() => assertRecordAccess(unit, READ, theirs)).not.toThrow();
    expect(holdsUnitWide(unit, READ)).toBe(true);
    const org = ctx([grant(READ, 'organization', ORG, null)], { orgId: ORG, clinicId: null });
    expect(() => assertRecordAccess(org, READ, { ...theirs, clinicId: UNIT2 })).not.toThrow();
    expect(holdsUnitWide(org, READ)).toBe(false);
  });

  it('never crosses organisations or units, and a missing grant hides the record', () => {
    const c = ctx([grant(READ, 'organization', ORG, null)]);
    expect(() => assertRecordAccess(c, READ, { ...mine, organizationId: OTHER_ORG })).toThrow('not_found');
    expect(() => assertRecordAccess(c, READ, { ...mine, clinicId: UNIT2 })).toThrow('not_found');
    expect(() => assertRecordAccess(ctx([]), READ, mine)).toThrow('not_found');
    expect(() => assertRecordAccess(ctx([grant('face3d.map.read', 'organization', ORG, null)]), READ, mine)).toThrow('not_found');
  });

  it('the built-in heads need the built-in permission anywhere; the Founder passes everything', () => {
    const builtin = { organizationId: null, clinicId: null, ownerUserId: null };
    expect(() => assertRecordAccess(ctx([grant('face3d.builtin.read', 'clinic', ORG, UNIT)]), READ, builtin)).not.toThrow();
    expect(() => assertRecordAccess(ctx([grant(READ, 'clinic', ORG, UNIT)]), READ, builtin)).toThrow('not_found');
    const founder = ctx([], { orgId: ORG, clinicId: UNIT }, true);
    expect(() => assertRecordAccess(founder, READ, builtin)).not.toThrow();
    expect(() => assertRecordAccess(founder, READ, theirs)).not.toThrow();
  });

  it('refuses anonymous callers', () => {
    expect(() => assertRecordAccess({ actor: null, perms: null, tenant: { orgId: ORG, clinicId: UNIT } }, READ, mine)).toThrow('unauthenticated');
    expect(holdsUnitWide({ actor: null, perms: null, tenant: { orgId: ORG, clinicId: UNIT } }, READ)).toBe(false);
  });

  it('builds the executor pre-check targets', () => {
    const t = { orgId: ORG, clinicId: UNIT };
    expect(ownInClinic({}, { tenant: t, actor: actor() })).toEqual({ kind: 'own', orgId: ORG, clinicId: UNIT, ownerUserId: ME });
    expect(ownInClinic({}, { tenant: t, actor: null })).toMatchObject({ ownerUserId: '' });
    expect(inClinic({}, { tenant: t, actor: null })).toEqual({ kind: 'clinic', orgId: ORG, clinicId: UNIT });
    expect(ownOrPlatform({}, { tenant: { orgId: null, clinicId: null }, actor: actor() })).toEqual({ kind: 'platform' });
    expect(ownOrPlatform({}, { tenant: { orgId: ORG, clinicId: null }, actor: null })).toEqual({ kind: 'own', orgId: ORG, clinicId: null, ownerUserId: '' });
  });
});
