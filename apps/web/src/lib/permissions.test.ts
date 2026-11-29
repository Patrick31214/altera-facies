import { describe, expect, it } from 'vitest';
import { catalogs } from '@/i18n';
import { can, canHere, selectionTarget } from './permissions';
import { resolveSelection, type Session } from './session';

const ORG = '01900000-0000-7000-8000-000000000001';
const C1 = '01900000-0000-7000-8000-0000000000c1';
const C2 = '01900000-0000-7000-8000-0000000000c2';

function session(partial: Partial<Session> = {}): Session {
  return {
    state: 'active',
    sessionId: '01900000-0000-7000-8000-00000000000a',
    csrfToken: 'x',
    stepUpValidUntil: null,
    user: { id: 'u', email: 'a@b.com', displayName: 'A', locale: 'pt-BR', timeZone: 'America/Sao_Paulo', isFounder: false },
    memberships: [{ organizationId: ORG, organizationName: 'Aurora', title: null, clinics: [{ id: C1, name: 'Centro' }, { id: C2, name: 'Jardins' }] }],
    grants: [],
    platformAccess: false,
    mfaMethods: ['totp'],
    ...partial,
  };
}

describe('UI permission hints mirror the server scopes', () => {
  it('organization grants cover units; unit grants only their unit; expired grants nothing', () => {
    const s = session({
      grants: [
        { key: 'team.member.read', scopeType: 'organization', organizationId: ORG, clinicId: null, expiresAt: null },
        { key: 'team.grant.manage', scopeType: 'clinic', organizationId: ORG, clinicId: C1, expiresAt: null },
        { key: 'org.audit.read', scopeType: 'organization', organizationId: ORG, clinicId: null, expiresAt: '2000-01-01T00:00:00Z' },
      ],
    });
    expect(can(s, 'team.member.read', { kind: 'clinic', orgId: ORG, clinicId: C2 })).toBe(true);
    expect(can(s, 'team.grant.manage', { kind: 'clinic', orgId: ORG, clinicId: C1 })).toBe(true);
    expect(can(s, 'team.grant.manage', { kind: 'clinic', orgId: ORG, clinicId: C2 })).toBe(false);
    expect(can(s, 'team.grant.manage', { kind: 'organization', orgId: ORG })).toBe(false);
    expect(can(s, 'org.audit.read', { kind: 'any' })).toBe(false);
    expect(can(s, 'team.member.read', { kind: 'platform' })).toBe(false);
    expect(canHere(s, 'team.grant.manage', { orgId: ORG, clinicId: null })).toBe(true);
    expect(canHere(null, 'team.member.read', { orgId: ORG, clinicId: null })).toBe(false);
  });
  it('the Founder sees everything', () => {
    expect(can(session({ user: { ...session().user, isFounder: true } }), 'platform.plan.manage', { kind: 'platform' })).toBe(true);
  });
  it('selection targets and resolution', () => {
    expect(selectionTarget({ orgId: ORG, clinicId: C1 })).toEqual({ kind: 'clinic', orgId: ORG, clinicId: C1 });
    expect(selectionTarget({ orgId: null, clinicId: null })).toEqual({ kind: 'platform' });
    expect(resolveSelection(session(), { orgId: ORG, clinicId: C2 })).toEqual({ orgId: ORG, clinicId: C2 });
    expect(resolveSelection(session(), { orgId: 'other', clinicId: null })).toEqual({ orgId: ORG, clinicId: null });
    expect(resolveSelection(session({ memberships: [] }), { orgId: null, clinicId: null })).toEqual({ orgId: null, clinicId: null });
  });
});

describe('web message catalogs', () => {
  it('en and es define every pt-BR key, none empty', () => {
    const keys = Object.keys(catalogs['pt-BR']).sort();
    for (const locale of ['en', 'es'] as const) {
      expect(Object.keys(catalogs[locale]).sort()).toEqual(keys);
      for (const k of keys) expect(catalogs[locale][k as keyof (typeof catalogs)['en']].length, `${locale} ${k}`).toBeGreaterThan(0);
    }
  });
});
