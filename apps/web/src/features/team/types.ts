import type { paths } from '@af/sdk';

type Json<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {
  responses: { 200: { content: { 'application/json': infer T } } };
}
  ? T
  : never;

export type MemberPage = Json<'/team/members', 'get'>;
export type Member = MemberPage['items'][number];
export type MemberDetail = Json<'/team/members/{userId}', 'get'>;
export type MemberGrant = MemberDetail['grants'][number];
export type InvitationPage = Json<'/team/invitations', 'get'>;
export type Invitation = InvitationPage['items'][number];
export type Role = Json<'/team/roles', 'get'>['items'][number];
export type CatalogItem = Json<'/team/permissions', 'get'>['items'][number];
export type ScopeType = CatalogItem['allowedScopes'][number];

/** Where the team screens operate: one clinic organization, or the platform team (Founder console). */
export type TeamSpace = 'organization' | 'platform';

export interface Unit {
  readonly id: string;
  readonly name: string;
}

/**
 * What the current person may do here, computed on the server from the session for the exact
 * target the API will check (the selected unit, the organization, or the platform). UI hint
 * only: the API enforces every one of these (law 4).
 */
export interface TeamCaps {
  readonly memberRead: boolean;
  readonly invite: boolean;
  readonly memberUpdate: boolean;
  readonly memberRemove: boolean;
  readonly sessionRevoke: boolean;
  readonly invitationRead: boolean;
  readonly invitationRevoke: boolean;
  readonly roleRead: boolean;
  readonly roleManage: boolean;
  readonly grantRead: boolean;
  readonly grantManage: boolean;
}

/** Everything the client screens need to know about the space they work in. */
export interface TeamScope {
  readonly space: TeamSpace;
  /** "/equipe" or "/founder/equipe". */
  readonly base: string;
  readonly orgId: string | null;
  /** The selected unit (unit-scoped managers act only inside it). */
  readonly clinicId: string | null;
  /** Units of the organization the person can see (for names and choices). */
  readonly units: readonly Unit[];
  readonly caps: TeamCaps;
  readonly actorId: string;
}

export const TEAM_TABS = ['membros', 'convites', 'funcoes'] as const;
export type TeamTab = (typeof TEAM_TABS)[number];

export const teamBase = (space: TeamSpace) => (space === 'platform' ? '/founder/equipe' : '/equipe');

/** What a person who cannot open the team here is told. */
export type TeamGate = { kind: 'ok' } | { kind: 'no_org' } | { kind: 'denied'; pickUnit: boolean };
