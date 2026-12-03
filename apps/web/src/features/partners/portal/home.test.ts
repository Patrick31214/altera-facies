import { describe, expect, it } from 'vitest';
import type { Session } from '@/lib/session';
import { mayBePartnerOnly } from './home';

const ORG = '01900000-0000-7000-8000-000000000001';

function session(partial: Partial<Session> = {}): Session {
  return {
    state: 'active',
    sessionId: '01900000-0000-7000-8000-00000000000a',
    csrfToken: 'x',
    stepUpValidUntil: null,
    user: { id: 'u', email: 'afiliada@example.test', displayName: 'Bia', locale: 'pt-BR', timeZone: 'America/Sao_Paulo', isFounder: false },
    memberships: [],
    grants: [],
    platformAccess: false,
    mfaMethods: ['totp'],
    ...partial,
  };
}

describe('the clinic home sends partner-only accounts to their portal', () => {
  it('an account with no membership, grant or platform access may be a partner', () => {
    expect(mayBePartnerOnly(session())).toBe(true);
  });

  it('clinic members, the Founder, the platform team and temporary-access holders stay on the clinic home', () => {
    expect(mayBePartnerOnly(session({ memberships: [{ organizationId: ORG, organizationName: 'Aurora', title: null, clinics: [] }] }))).toBe(false);
    expect(mayBePartnerOnly(session({ user: { ...session().user, isFounder: true } }))).toBe(false);
    expect(mayBePartnerOnly(session({ platformAccess: true }))).toBe(false);
    expect(mayBePartnerOnly(session({ grants: [{ key: 'sales.lead.work', scopeType: 'platform', organizationId: null, clinicId: null, expiresAt: '2030-01-01T00:00:00Z' }] }))).toBe(false);
  });

  it('a session that has not finished 2FA is never redirected', () => {
    expect(mayBePartnerOnly(session({ state: 'pending_mfa' }))).toBe(false);
  });
});
