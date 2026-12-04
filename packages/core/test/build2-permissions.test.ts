import { describe, expect, it } from 'vitest';
import { UserPermissions, authorizeChannel, defineRealtimeTopic, clinicChannel, orgChannel, recordChannel, userChannel } from '../src/index';
import type { ActionContext } from '../src/index';
import { age, assertPatientAccess, canOn, clinicOf, orgOf, ownScope, requireOn, unitScope, wide } from '../src/domain/clinical/shared';

const ORG = '01900000-0000-7000-8000-00000000000a';
const OTHER_ORG = '01900000-0000-7000-8000-00000000000b';
const C1 = '01900000-0000-7000-8000-0000000000c1';
const C2 = '01900000-0000-7000-8000-0000000000c2';
const ME = '01900000-0000-7000-8000-0000000000e1';
const YOU = '01900000-0000-7000-8000-0000000000e2';

const grant = (key: string, scopeType: 'organization' | 'clinic' | 'own', clinicId: string | null = null, orgId = ORG) => ({ id: `${key}:${scopeType}:${clinicId ?? ''}`, key, scopeType, orgId, clinicId, expiresAt: null });
const perms = (...grants: ReturnType<typeof grant>[]) => new UserPermissions(ME, false, grants);
const ctxOf = (p: UserPermissions | null, tenant: { orgId: string | null; clinicId: string | null }, ownRows = 0) =>
  ({ perms: p, tenant, actor: { userId: ME }, tx: { execute: () => Promise.resolve({ rows: Array.from({ length: ownRows }, () => ({})) }) } }) as unknown as ActionContext;

describe('clinical scope helpers (law 4: default deny)', () => {
  it('ownScope/unitScope/orgOf/clinicOf require the tenant headers', () => {
    expect(ownScope({}, { tenant: { orgId: ORG, clinicId: C1 }, actor: { userId: ME } as never })).toEqual({ kind: 'own', orgId: ORG, clinicId: C1, ownerUserId: ME });
    expect(ownScope({}, { tenant: { orgId: ORG, clinicId: null }, actor: null })).toEqual({ kind: 'own', orgId: ORG, clinicId: null, ownerUserId: '' });
    expect(() => ownScope({}, { tenant: { orgId: null, clinicId: null }, actor: null })).toThrow();
    expect(unitScope({}, { tenant: { orgId: ORG, clinicId: C1 } })).toEqual({ kind: 'clinic', orgId: ORG, clinicId: C1 });
    expect(unitScope({}, { tenant: { orgId: ORG, clinicId: null } })).toEqual({ kind: 'organization', orgId: ORG });
    expect(() => unitScope({}, { tenant: { orgId: null, clinicId: C1 } })).toThrow();
    expect(orgOf({ tenant: { orgId: ORG, clinicId: null } })).toBe(ORG);
    expect(() => orgOf({ tenant: { orgId: null, clinicId: null } })).toThrow();
    expect(clinicOf({ tenant: { orgId: ORG, clinicId: C1 } })).toBe(C1);
    expect(() => clinicOf({ tenant: { orgId: ORG, clinicId: null } })).toThrow();
  });

  it('wide: organization or unit grants, never own grants', () => {
    const k = 'patients.patient.read';
    expect(wide(ctxOf(perms(grant(k, 'organization')), { orgId: ORG, clinicId: C1 }), k)).toBe(true);
    expect(wide(ctxOf(perms(grant(k, 'organization')), { orgId: ORG, clinicId: null }), k)).toBe(true);
    expect(wide(ctxOf(perms(grant(k, 'clinic', C1)), { orgId: ORG, clinicId: C1 }), k)).toBe(true);
    expect(wide(ctxOf(perms(grant(k, 'clinic', C1)), { orgId: ORG, clinicId: C2 }), k)).toBe(false);
    expect(wide(ctxOf(perms(grant(k, 'clinic', C1)), { orgId: ORG, clinicId: null }), k)).toBe(false);
    expect(wide(ctxOf(perms(grant(k, 'own')), { orgId: ORG, clinicId: C1 }), k)).toBe(false);
    expect(wide(ctxOf(perms(grant(k, 'organization', null, OTHER_ORG)), { orgId: ORG, clinicId: C1 }), k)).toBe(false);
    expect(wide(ctxOf(null, { orgId: ORG, clinicId: C1 }), k)).toBe(false);
    expect(wide(ctxOf(new UserPermissions(ME, true, []), { orgId: ORG, clinicId: C1 }), k)).toBe(true);
  });

  it('canOn/requireOn: own grants cover only the holder’s records', () => {
    const k = 'clinical.record.read';
    const own = ctxOf(perms(grant(k, 'own')), { orgId: ORG, clinicId: C1 });
    expect(canOn(own, k, C1, ME)).toBe(true);
    expect(canOn(own, k, C1, YOU)).toBe(false);
    expect(canOn(own, k, C1, null)).toBe(false);
    expect(canOn(own, k, null, ME)).toBe(true);
    const ownUnit = ctxOf(perms({ ...grant(k, 'own'), clinicId: C1 }), { orgId: ORG, clinicId: C1 });
    expect(canOn(ownUnit, k, C2, ME)).toBe(false);
    const unit = ctxOf(perms(grant(k, 'clinic', C1)), { orgId: ORG, clinicId: C1 });
    expect(canOn(unit, k, C1, YOU)).toBe(true);
    expect(canOn(unit, k, C2, YOU)).toBe(false);
    expect(canOn(unit, k, null, YOU)).toBe(false);
    expect(canOn(ctxOf(perms(grant(k, 'organization')), { orgId: ORG, clinicId: null }), k, null, YOU)).toBe(true);
    expect(canOn(ctxOf(null, { orgId: ORG, clinicId: C1 }), k, C1, ME)).toBe(false);
    expect(() => requireOn(unit, k, C2, YOU)).toThrow('permission_denied');
    expect(() => requireOn(unit, k, C1, YOU)).not.toThrow();
  });

  it('assertPatientAccess: wide grants, the patient’s unit, or the person’s own patients', async () => {
    const k = 'patients.patient.read';
    const patient = { id: 'p', primaryClinicId: C2 } as never;
    await expect(assertPatientAccess(ctxOf(perms(grant(k, 'organization')), { orgId: ORG, clinicId: null }), k, patient)).resolves.toBeUndefined();
    await expect(assertPatientAccess(ctxOf(perms(grant(k, 'clinic', C2)), { orgId: ORG, clinicId: null }), k, patient)).resolves.toBeUndefined();
    await expect(assertPatientAccess(ctxOf(perms(grant(k, 'clinic', C1)), { orgId: ORG, clinicId: C1 }), k, patient)).resolves.toBeUndefined();
    await expect(assertPatientAccess(ctxOf(perms(grant(k, 'own')), { orgId: ORG, clinicId: C1 }, 1), k, patient)).resolves.toBeUndefined();
    await expect(assertPatientAccess(ctxOf(perms(grant(k, 'own')), { orgId: ORG, clinicId: C1 }, 0), k, patient)).rejects.toThrow('permission_denied');
    await expect(assertPatientAccess(ctxOf(perms(grant(k, 'own')), { orgId: ORG, clinicId: null }, 0), k, { id: 'p', primaryClinicId: null } as never)).rejects.toThrow('permission_denied');
    const noActor = { ...ctxOf(perms(), { orgId: ORG, clinicId: null }), actor: null } as unknown as ActionContext;
    await expect(assertPatientAccess(noActor, k, patient)).rejects.toThrow('unauthenticated');
  });
});

describe('age', () => {
  it('counts full years in UTC dates', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    expect(age(null, now)).toBeNull();
    expect(age('garbage', now)).toBeNull();
    expect(age('1990-06-15', now)).toBe(36);
    expect(age('1990-06-16', now)).toBe(35);
    expect(age('1990-07-01', now)).toBe(35);
    expect(age('1990-05-30', now)).toBe(36);
  });
});

describe('realtime channels (tenant-scoped, permission per topic)', () => {
  defineRealtimeTopic({ topic: 'perm_test', level: 'org', permission: 'patients.patient.read' });
  defineRealtimeTopic({ topic: 'perm_test', level: 'record', permission: 'clinical.record.read' });
  it('org and record channels', () => {
    const p = perms(grant('patients.patient.read', 'organization'), grant('clinical.record.read', 'clinic', C1));
    const member = (o: string) => o === ORG;
    expect(authorizeChannel(orgChannel(ORG, 'perm_test'), ME, p, member).ok).toBe(true);
    expect(authorizeChannel(orgChannel(OTHER_ORG, 'perm_test'), ME, p, () => true)).toEqual({ ok: false, reason: 'permission_denied' });
    expect(authorizeChannel(recordChannel(ORG, C1, 'perm_test', ME), ME, p, member).ok).toBe(true);
    expect(authorizeChannel(recordChannel(ORG, C2, 'perm_test', ME), ME, p, member)).toEqual({ ok: false, reason: 'permission_denied' });
    expect(authorizeChannel(clinicChannel(ORG, C1, 'perm_test'), ME, p, member)).toEqual({ ok: false, reason: 'unknown_topic' });
    // The Founder passes the membership check by code (law 5).
    expect(authorizeChannel(orgChannel(OTHER_ORG, 'perm_test'), ME, new UserPermissions(ME, true, []), () => false).ok).toBe(true);
    expect(authorizeChannel(userChannel(ME), ME, perms(), member)).toEqual({ ok: true, orgId: null, permission: null, target: null });
  });
});
