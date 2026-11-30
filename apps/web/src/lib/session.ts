import type { paths } from '@af/sdk';

/** The current session as returned by GET /v1/auth/session. */
export type Session = paths['/auth/session']['get']['responses']['200']['content']['application/json'];
export type Membership = Session['memberships'][number];
export type GrantView = Session['grants'][number];

export const TENANT_COOKIES = { org: 'af_org', clinic: 'af_clinic' } as const;

export interface TenantSelection {
  orgId: string | null;
  clinicId: string | null;
}

/** Picks the active organization/unit: the saved choice when still valid, else the first membership. */
export function resolveSelection(session: Session, saved: TenantSelection): TenantSelection {
  const m = session.memberships.find((x) => x.organizationId === saved.orgId) ?? null;
  if (m) {
    const clinic = saved.clinicId && m.clinics.some((c) => c.id === saved.clinicId) ? saved.clinicId : null;
    return { orgId: m.organizationId, clinicId: clinic ?? (m.clinics.length === 1 ? (m.clinics[0]?.id ?? null) : null) };
  }
  // Platform members can enter an organization they are not a member of (the API validates it).
  if (saved.orgId && session.platformAccess) return { orgId: saved.orgId, clinicId: saved.clinicId };
  const first = session.memberships[0];
  if (!first) return { orgId: null, clinicId: null };
  return { orgId: first.organizationId, clinicId: first.clinics.length === 1 ? (first.clinics[0]?.id ?? null) : null };
}
