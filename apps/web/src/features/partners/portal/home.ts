import type { Session } from '@/lib/session';

/**
 * Whether a signed-in account may be a partner-only account (an affiliate or partner with a portal
 * account and nothing else): no clinic membership, not the Founder, no platform access and no
 * grant. Only those are sent from the clinic home to their portal (/parceiro); the API decides
 * whether the account really owns a partner record.
 */
export function mayBePartnerOnly(session: Pick<Session, 'state' | 'user' | 'memberships' | 'grants' | 'platformAccess'>): boolean {
  return session.state === 'active' && !session.user.isFounder && !session.platformAccess && session.memberships.length === 0 && session.grants.length === 0;
}
