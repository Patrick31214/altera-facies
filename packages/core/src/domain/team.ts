import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  grants,
  invitations,
  memberships,
  membershipClinics,
  newId,
  organizations,
  rolePermissions,
  roleTemplateOffers,
  roles,
  users,
  type Tx,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { localizedText, t } from '../i18n/index';
import { PERMISSIONS, ROLE_TEMPLATES, permissionDefinition, type ScopeType } from '../permissions/catalog';
import type { ScopeTarget } from '../permissions/scope';
import { aadFor } from '../crypto/fields';
import { emailAad, findUserIdByEmail } from '../auth/users';
import { newOpaqueToken } from '../auth/tokens';
import { revokeAllSessions } from '../auth/sessions';
import { normalizeEmail } from '../validators/index';
import { OK, S, iso, isoOrNull, okOutput, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';
import {
  assertCanGrant,
  assertClinicsInOrg,
  expandRole,
  insertGrant,
  rolePermissionList,
  spaceOf,
  toGrantSpec,
  zGrantSpecInput,
  type TeamSpace,
} from './team-grants';
import { zGrantView } from './auth';

const TAGS = ['team'];

/** Team actions run in the X-Org-Id organization, or in the platform team when no org is given. */
const teamScope = (_input: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget =>
  ctx.tenant.orgId
    ? ctx.tenant.clinicId
      ? { kind: 'clinic', orgId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId }
      : { kind: 'organization', orgId: ctx.tenant.orgId }
    : { kind: 'platform' };

const orgOrPlatform = (_input: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget =>
  ctx.tenant.orgId ? { kind: 'organization', orgId: ctx.tenant.orgId } : { kind: 'platform' };

async function founderId(ctx: ActionContext) {
  return ctx.services.permissions.founderId();
}

/** Law 5: nobody but the Founder can act on the Founder. Refused (and audited by the executor). */
async function assertNotFounder(ctx: ActionContext, targetUserId: string): Promise<void> {
  const fid = await founderId(ctx);
  if (fid && targetUserId === fid && ctx.actor?.userId !== fid) {
    throw new AppError('founder_protected', { details: { targetUserId } });
  }
}

function assertNotSelf(ctx: ActionContext, targetUserId: string): void {
  if (ctx.actor?.userId === targetUserId) throw new AppError('cannot_grant_self');
}

/** The membership of a user in the current organization (or null in the platform space). */
async function membershipOf(tx: Tx, space: TeamSpace, userId: string, includeDeleted = false) {
  if (space.kind === 'platform') return null;
  const [m] = await tx
    .select()
    .from(memberships)
    .where(
      and(
        eq(memberships.organizationId, space.orgId),
        eq(memberships.userId, userId),
        includeDeleted ? undefined : isNull(memberships.deletedAt),
      ),
    )
    .orderBy(desc(memberships.createdAt))
    .limit(1);
  if (!m) throw new AppError('not_found', { details: { resource: 'member' } });
  return m;
}

async function assertPlatformMember(tx: Tx, ctx: ActionContext, userId: string): Promise<void> {
  const fid = await founderId(ctx);
  if (userId === fid) return;
  const [row] = await tx
    .select({ id: grants.id })
    .from(grants)
    .where(and(eq(grants.userId, userId), eq(grants.scopeType, 'platform')))
    .limit(1);
  if (!row) throw new AppError('not_found', { details: { resource: 'member' } });
}

// ── Members ───────────────────────────────────────────────────────────────────────
const zMember = z.object({
  userId: zId(),
  membershipId: zId().nullable(),
  displayName: z.string(),
  email: z.string(),
  title: z.string().nullable(),
  status: z.enum(['active', 'suspended', 'removed']),
  clinicIds: z.array(zId()),
  grantsCount: z.number().int(),
  mfaEnrolled: z.boolean(),
  lastSignInAt: zIso().nullable(),
  joinedAt: zIso(),
  isFounder: z.boolean(),
});

interface MemberRow extends Record<string, unknown> {
  user_id: string;
  membership_id: string | null;
  display_name: string;
  email_ciphertext: string;
  title: string | null;
  status: 'active' | 'suspended';
  deleted: boolean;
  clinic_ids: string[] | null;
  grants_count: number;
  mfa_enrolled_at: Date | null;
  last_sign_in_at: Date | null;
  joined_at: Date;
  sort_at: Date;
  sort_id: string;
}

async function toMember(ctx: ActionContext, r: MemberRow, fid: string | null): Promise<z.input<typeof zMember>> {
  return {
    userId: r.user_id,
    membershipId: r.membership_id,
    displayName: r.display_name,
    email: await ctx.services.crypto.decrypt(r.email_ciphertext, emailAad(r.user_id)),
    title: r.title,
    status: r.deleted ? 'removed' : r.status,
    clinicIds: r.clinic_ids ?? [],
    grantsCount: Number(r.grants_count),
    mfaEnrolled: r.mfa_enrolled_at !== null,
    lastSignInAt: r.last_sign_in_at ? iso(new Date(r.last_sign_in_at)) : null,
    joinedAt: iso(new Date(r.joined_at)),
    isFounder: r.user_id === fid,
  };
}

export const listMembers = defineAction({
  id: 'team.member.list',
  method: 'GET',
  path: '/team/members',
  summary: S('Listar membros da equipe', 'List team members', 'Listar miembros del equipo'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.member.read',
  scope: teamScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    status: z.enum(['active', 'removed']).default('active'),
    email: z.string().max(320).optional(),
    q: z.string().trim().min(2).max(100).optional(),
  }),
  output: pageOutput(zMember),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const space = spaceOf(ctx);
    const fid = await founderId(ctx);
    const emailNorm = input.email ? normalizeEmail(input.email) : null;
    const bidx = emailNorm ? ctx.services.crypto.blindIndex('email', emailNorm) : null;
    const removed = input.status === 'removed';
    let rows: MemberRow[];
    if (space.kind === 'organization') {
      const result = await ctx.tx.execute<MemberRow>(sql`
        select m.user_id, m.id as membership_id, u.display_name, u.email_ciphertext, m.title, m.status,
               (m.deleted_at is not null) as deleted,
               (select coalesce(array_agg(mc.clinic_id order by mc.clinic_id), '{}') from membership_clinics mc
                 where mc.membership_id = m.id and mc.deleted_at is null) as clinic_ids,
               (select count(*)::int from grants g where g.user_id = m.user_id and g.organization_id = m.organization_id
                 and g.deleted_at is null) as grants_count,
               u.mfa_enrolled_at, u.last_sign_in_at, m.joined_at, m.created_at as sort_at, m.id as sort_id
        from memberships m join users u on u.id = m.user_id
        where m.organization_id = ${space.orgId}
          and ${removed ? sql`m.deleted_at is not null` : sql`m.deleted_at is null`}
          ${ctx.tenant.clinicId ? sql`and exists (select 1 from membership_clinics mc where mc.membership_id = m.id and mc.clinic_id = ${ctx.tenant.clinicId} and mc.deleted_at is null)` : sql``}
          ${bidx ? sql`and u.email_bidx = ${bidx}` : sql``}
          ${input.q ? sql`and u.display_name ilike ${'%' + input.q.replace(/[%_\\]/g, '\\$&') + '%'}` : sql``}
          ${cursor ? sql`and (m.created_at, m.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
        order by m.created_at desc, m.id desc
        limit ${limit + 1}`);
      rows = result.rows;
    } else {
      const result = await ctx.tx.execute<MemberRow>(sql`
        select u.id as user_id, null::uuid as membership_id, u.display_name, u.email_ciphertext, null::text as title,
               'active'::text as status, false as deleted, '{}'::uuid[] as clinic_ids,
               (select count(*)::int from grants g where g.user_id = u.id and g.scope_type = 'platform' and g.deleted_at is null) as grants_count,
               u.mfa_enrolled_at, u.last_sign_in_at, u.created_at as joined_at, u.created_at as sort_at, u.id as sort_id
        from users u
        where u.deleted_at is null
          and ${
            removed
              ? sql`u.id is distinct from af_founder_user_id()
                 and exists (select 1 from grants g where g.user_id = u.id and g.scope_type = 'platform')
                 and not exists (select 1 from grants g where g.user_id = u.id and g.scope_type = 'platform' and g.deleted_at is null)`
              : sql`(u.id = af_founder_user_id()
                 or exists (select 1 from grants g where g.user_id = u.id and g.scope_type = 'platform' and g.deleted_at is null))`
          }
          ${bidx ? sql`and u.email_bidx = ${bidx}` : sql``}
          ${input.q ? sql`and u.display_name ilike ${'%' + input.q.replace(/[%_\\]/g, '\\$&') + '%'}` : sql``}
          ${cursor ? sql`and (u.created_at, u.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
        order by u.created_at desc, u.id desc
        limit ${limit + 1}`);
      rows = result.rows;
    }
    const page = rows.slice(0, limit);
    const items = await Promise.all(page.map((r) => toMember(ctx, r, fid)));
    const last = page[page.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor([new Date(last.sort_at).toISOString(), last.sort_id]) : null,
    };
  },
});

export const getMember = defineAction({
  id: 'team.member.get',
  method: 'GET',
  path: '/team/members/{userId}',
  summary: S('Ver um membro', 'View a member', 'Ver un miembro'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.member.read',
  scope: teamScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ userId: zId() }),
  output: zMember.extend({
    grants: z.array(zGrantView.extend({ id: zId(), sourceRoleId: zId().nullable(), grantedBy: zId().nullable(), grantedAt: zIso() })),
    activeSessions: z.number().int(),
  }),
  handler: async (ctx, input) => {
    const space = spaceOf(ctx);
    const fid = await founderId(ctx);
    if (space.kind === 'platform') await assertPlatformMember(ctx.tx, ctx, input.userId);
    const m = await membershipOf(ctx.tx, space, input.userId, true);
    const [u] = await ctx.tx.select().from(users).where(eq(users.id, input.userId));
    if (!u) throw new AppError('not_found');
    const clinicRows = m
      ? await ctx.tx.select({ id: membershipClinics.clinicId }).from(membershipClinics).where(and(eq(membershipClinics.membershipId, m.id), isNull(membershipClinics.deletedAt)))
      : [];
    const grantRows = await ctx.tx
      .select()
      .from(grants)
      .where(
        and(
          eq(grants.userId, input.userId),
          isNull(grants.deletedAt),
          space.kind === 'organization' ? eq(grants.organizationId, space.orgId) : eq(grants.scopeType, 'platform'),
        ),
      )
      .orderBy(grants.permissionKey);
    const sessionsCount = await ctx.tx.execute<{ n: number }>(
      sql`select count(*)::int as n from sessions where user_id = ${input.userId} and state = 'active'`,
    );
    const member = await toMember(
      ctx,
      {
        user_id: u.id,
        membership_id: m?.id ?? null,
        display_name: u.displayName,
        email_ciphertext: u.emailCiphertext,
        title: m?.title ?? null,
        status: m?.status ?? 'active',
        deleted: !!m?.deletedAt,
        clinic_ids: clinicRows.map((c) => c.id),
        grants_count: grantRows.length,
        mfa_enrolled_at: u.mfaEnrolledAt,
        last_sign_in_at: u.lastSignInAt,
        joined_at: m?.joinedAt ?? u.createdAt,
        sort_at: u.createdAt,
        sort_id: u.id,
      },
      fid,
    );
    return {
      ...member,
      grants: grantRows.map((g) => ({
        id: g.id,
        key: g.permissionKey,
        scopeType: g.scopeType,
        organizationId: g.organizationId,
        clinicId: g.clinicId,
        expiresAt: isoOrNull(g.expiresAt),
        sourceRoleId: g.sourceRoleId,
        grantedBy: g.grantedBy,
        grantedAt: iso(g.createdAt),
      })),
      activeSessions: Number(sessionsCount.rows[0]?.n ?? 0),
    };
  },
});

export const updateMember = defineAction({
  id: 'team.member.update',
  method: 'PATCH',
  path: '/team/members/{userId}',
  summary: S('Editar um membro', 'Edit a member', 'Editar un miembro'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'team.member.update',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    userId: zId(),
    title: z.string().trim().max(100).nullable().optional(),
    clinicIds: z.array(zId()).max(200).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  }),
  output: okOutput,
  handler: async (ctx, input) => {
    const space = spaceOf(ctx) as Extract<TeamSpace, { kind: 'organization' }>;
    await assertNotFounder(ctx, input.userId);
    if (input.status) assertNotSelf(ctx, input.userId);
    const m = await membershipOf(ctx.tx, space, input.userId);
    if (!m) throw new AppError('not_found');
    const before = { title: m.title, status: m.status, clinicIds: [] as string[] };
    const currentClinics = await ctx.tx
      .select({ id: membershipClinics.id, clinicId: membershipClinics.clinicId })
      .from(membershipClinics)
      .where(and(eq(membershipClinics.membershipId, m.id), isNull(membershipClinics.deletedAt)));
    before.clinicIds = currentClinics.map((c) => c.clinicId).sort();
    // A unit-level manager acts only on members of their unit, and every unit added to or
    // removed from a member must be within the actor's own scope (law 6).
    if (ctx.tenant.clinicId && !before.clinicIds.includes(ctx.tenant.clinicId)) {
      throw new AppError('permission_denied', { details: { reason: 'member_not_in_unit' } });
    }
    if (input.clinicIds) {
      const changed = [
        ...input.clinicIds.filter((c) => !before.clinicIds.includes(c)),
        ...before.clinicIds.filter((c) => !input.clinicIds!.includes(c)),
      ];
      for (const clinicId of changed) {
        if (!ctx.perms!.can('team.member.update', { kind: 'clinic', orgId: space.orgId, clinicId })) {
          throw new AppError('permission_denied', { details: { reason: 'unit_outside_scope', clinicId } });
        }
      }
    }
    const patch: Partial<typeof memberships.$inferInsert> = {};
    if (input.title !== undefined) patch.title = input.title;
    if (input.status !== undefined) patch.status = input.status;
    if (Object.keys(patch).length) await ctx.tx.update(memberships).set(patch).where(eq(memberships.id, m.id));
    if (input.clinicIds) {
      await assertClinicsInOrg(ctx.tx, space.orgId, input.clinicIds);
      const wanted = new Set(input.clinicIds);
      for (const c of currentClinics) {
        if (!wanted.has(c.clinicId)) {
          await ctx.tx.update(membershipClinics).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'unit removed from member' }).where(eq(membershipClinics.id, c.id));
        }
      }
      const have = new Set(currentClinics.map((c) => c.clinicId));
      for (const clinicId of wanted) {
        if (!have.has(clinicId)) await ctx.tx.insert(membershipClinics).values({ id: newId(), membershipId: m.id, organizationId: space.orgId, clinicId });
      }
    }
    await ctx.audit({
      action: 'team.member.update',
      targetType: 'user',
      targetId: input.userId,
      before,
      after: { title: input.title ?? m.title, status: input.status ?? m.status, clinicIds: (input.clinicIds ?? before.clinicIds).slice().sort() },
    });
    ctx.services.permissions.invalidate(input.userId);
    return OK;
  },
});

export const removeMember = defineAction({
  id: 'team.member.remove',
  method: 'POST',
  path: '/team/members/{userId}/remove',
  summary: S('Remover um membro (recuperável)', 'Remove a member (restorable)', 'Eliminar un miembro (recuperable)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.member.remove',
  scope: orgOrPlatform,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ userId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    await assertNotFounder(ctx, input.userId);
    assertNotSelf(ctx, input.userId);
    const space = spaceOf(ctx);
    const now = ctx.services.now();
    if (space.kind === 'organization') {
      const m = await membershipOf(ctx.tx, space, input.userId);
      if (!m) throw new AppError('not_found');
      await ctx.tx.update(memberships).set({ deletedAt: now, deletionReason: input.reason }).where(eq(memberships.id, m.id));
      await ctx.tx
        .update(grants)
        .set({ deletedAt: now, deletionReason: `member removed: ${input.reason}` })
        .where(and(eq(grants.userId, input.userId), eq(grants.organizationId, space.orgId), isNull(grants.deletedAt)));
    } else {
      await assertPlatformMember(ctx.tx, ctx, input.userId);
      await ctx.tx
        .update(grants)
        .set({ deletedAt: now, deletionReason: `removed from platform team: ${input.reason}` })
        .where(and(eq(grants.userId, input.userId), eq(grants.scopeType, 'platform'), isNull(grants.deletedAt)));
    }
    await ctx.audit({ action: 'team.member.remove', targetType: 'user', targetId: input.userId, reason: input.reason });
    ctx.services.permissions.invalidate(input.userId);
    return OK;
  },
});

export const restoreMember = defineAction({
  id: 'team.member.restore',
  method: 'POST',
  path: '/team/members/{userId}/restore',
  summary: S('Restaurar um membro removido', 'Restore a removed member', 'Restaurar un miembro eliminado'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.member.remove',
  scope: orgOrPlatform,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ userId: zId() }),
  output: z.object({ restoredGrants: z.number().int() }),
  handler: async (ctx, input) => {
    assertNotSelf(ctx, input.userId);
    const space = spaceOf(ctx);
    const perms = ctx.perms!;
    let removedAt: Date | null = null;
    if (space.kind === 'organization') {
      const m = await membershipOf(ctx.tx, space, input.userId, true);
      if (!m?.deletedAt) throw new AppError('conflict', { details: { reason: 'not_removed' } });
      const [active] = await ctx.tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, space.orgId), eq(memberships.userId, input.userId), isNull(memberships.deletedAt)));
      if (active) throw new AppError('already_exists');
      removedAt = m.deletedAt;
      await ctx.tx.update(memberships).set({ deletedAt: null }).where(eq(memberships.id, m.id));
    }
    // Restore the grants removed together with the member, only those the actor may grant (law 6).
    const candidates = await ctx.tx
      .select()
      .from(grants)
      .where(
        and(
          eq(grants.userId, input.userId),
          isNotNull(grants.deletedAt),
          space.kind === 'organization' ? eq(grants.organizationId, space.orgId) : eq(grants.scopeType, 'platform'),
          removedAt ? sql`${grants.deletedAt} >= ${new Date(removedAt.getTime() - 5_000)}` : sql`${grants.deletionReason} like 'removed from platform team:%'`,
        ),
      );
    let restored = 0;
    for (const g of candidates) {
      const spec = { key: g.permissionKey, scopeType: g.scopeType, orgId: g.organizationId, clinicId: g.clinicId, expiresAt: g.expiresAt };
      if (!perms.canGrant(spec).ok) continue;
      const done = await ctx.tx.update(grants).set({ deletedAt: null }).where(eq(grants.id, g.id)).returning({ id: grants.id }).catch(() => []);
      restored += done.length;
    }
    await ctx.audit({ action: 'team.member.restore', targetType: 'user', targetId: input.userId, metadata: { restoredGrants: restored } });
    ctx.services.permissions.invalidate(input.userId);
    return { restoredGrants: restored };
  },
});

export const signOutMember = defineAction({
  id: 'team.member.sign_out',
  method: 'POST',
  path: '/team/members/{userId}/sign-out',
  summary: S('Encerrar todas as sessões de um membro', 'Sign a member out everywhere', 'Cerrar todas las sesiones de un miembro'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.session.revoke',
  scope: orgOrPlatform,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ userId: zId(), reason: zReason() }),
  output: z.object({ revoked: z.number().int() }),
  handler: async (ctx, input) => {
    await assertNotFounder(ctx, input.userId);
    const space = spaceOf(ctx);
    if (space.kind === 'organization') await membershipOf(ctx.tx, space, input.userId);
    else await assertPlatformMember(ctx.tx, ctx, input.userId);
    const revoked = await revokeAllSessions(ctx.tx, input.userId, requireActor(ctx).userId, `admin: ${input.reason}`, ctx.services.now());
    await ctx.audit({ action: 'team.member.sign_out', targetType: 'user', targetId: input.userId, reason: input.reason, metadata: { revoked } });
    return { revoked };
  },
});

// ── Invitations ───────────────────────────────────────────────────────────────────
const zInvitation = z.object({
  id: zId(),
  email: z.string(),
  displayName: z.string().nullable(),
  title: z.string().nullable(),
  roleId: zId().nullable(),
  clinicIds: z.array(zId()),
  grantsCount: z.number().int(),
  status: z.enum(['pending', 'accepted', 'revoked', 'expired']),
  expiresAt: zIso(),
  invitedBy: zId(),
  createdAt: zIso(),
});

function invitationStatus(inv: typeof invitations.$inferSelect, now: Date) {
  if (inv.acceptedAt) return 'accepted' as const;
  if (inv.revokedAt) return 'revoked' as const;
  if (inv.expiresAt <= now) return 'expired' as const;
  return 'pending' as const;
}

async function toInvitation(ctx: ActionContext, inv: typeof invitations.$inferSelect) {
  return {
    id: inv.id,
    email: await ctx.services.crypto.decrypt(inv.emailCiphertext, aadFor('invitations', 'email', inv.id)),
    displayName: inv.displayName,
    title: inv.title,
    roleId: inv.roleId,
    clinicIds: inv.clinicIds,
    grantsCount: inv.grantSpec.length,
    status: invitationStatus(inv, ctx.services.now()),
    expiresAt: iso(inv.expiresAt),
    invitedBy: inv.invitedBy,
    createdAt: iso(inv.createdAt),
  };
}

async function sendInvitationEmail(ctx: ActionContext, inv: { email: string; displayName: string | null; organizationId: string | null; expiresAt: Date }, token: string) {
  const actor = requireActor(ctx);
  const [org] = inv.organizationId ? await ctx.tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, inv.organizationId)) : [];
  const [inviter] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, actor.userId));
  const locale = ctx.locale;
  const link = `${ctx.services.config.appUrl}/convite/${token}`;
  const organization = org?.name ?? t(locale, 'email.invitation.platform');
  const mail = {
    kind: 'invitation' as const,
    to: inv.email,
    subject: t(locale, 'email.invitation.subject', { organization }),
    text: t(locale, 'email.invitation.body', {
      nameSuffix: inv.displayName ? ` ${inv.displayName}` : '',
      inviter: inviter?.name ?? '',
      organization,
      link,
      expires: inv.expiresAt.toLocaleDateString(locale, { timeZone: 'America/Sao_Paulo' }),
    }),
  };
  ctx.afterCommit(() => ctx.services.mailer.send(mail));
  return link;
}

export const createInvitation = defineAction({
  id: 'team.invitation.create',
  method: 'POST',
  path: '/team/invitations',
  summary: S('Convidar alguém para a equipe', 'Invite someone to the team', 'Invitar a alguien al equipo'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.member.invite',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    email: z.string().max(320),
    displayName: z.string().trim().min(2).max(120).optional(),
    title: z.string().trim().max(100).optional(),
    message: z.string().trim().max(1000).optional(),
    roleId: zId().nullable().optional(),
    clinicIds: z.array(zId()).max(200).default([]),
    grants: z.array(zGrantSpecInput).max(300).default([]),
    expiresInDays: z.number().int().min(1).max(30).optional(),
  }),
  output: z.object({ id: zId(), link: z.string(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const perms = ctx.perms!;
    const space = spaceOf(ctx);
    const email = normalizeEmail(input.email);
    if (!email) throw new AppError('validation_failed', { details: { fields: { email: 'validation.email' } } });
    if (space.kind === 'organization') {
      await assertClinicsInOrg(ctx.tx, space.orgId, [...input.clinicIds, ...input.grants.map((g) => g.clinicId).filter((c): c is string => !!c)]);
      // Unit managers can only invite into their own units.
      if (ctx.tenant.clinicId && input.clinicIds.some((c) => c !== ctx.tenant.clinicId)) throw new AppError('permission_denied');
      const existingUser = await findUserIdByEmail(ctx.tx, ctx.services.crypto, email);
      if (existingUser) {
        const [m] = await ctx.tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, space.orgId), eq(memberships.userId, existingUser), isNull(memberships.deletedAt)));
        if (m) throw new AppError('already_exists', { details: { reason: 'already_member' } });
      }
    }
    // Every grant in the invitation must pass law 6 now (and again on acceptance).
    const specs = input.grants.map((g) => toGrantSpec(space, g));
    let rolePerms: { permissionKey: string; scopeType: ScopeType }[] = [];
    if (input.roleId) {
      const [role] = await ctx.tx.select().from(roles).where(and(eq(roles.id, input.roleId), isNull(roles.deletedAt)));
      if (!role || role.organizationId !== (space.kind === 'organization' ? space.orgId : null)) throw new AppError('not_found', { details: { resource: 'role' } });
      rolePerms = await rolePermissionList(ctx.tx, input.roleId);
      for (const g of expandRole(rolePerms, input.clinicIds)) specs.push(toGrantSpec(space, g));
    }
    for (const spec of specs) assertCanGrant(perms, spec);
    const id = newId();
    const { token, hash } = newOpaqueToken();
    const days = input.expiresInDays ?? ctx.services.config.invitationDays;
    const expiresAt = new Date(ctx.services.now().getTime() + days * 86_400_000);
    await ctx.tx.insert(invitations).values({
      id,
      organizationId: space.kind === 'organization' ? space.orgId : null,
      emailCiphertext: ctx.services.crypto.encrypt(email, aadFor('invitations', 'email', id)),
      emailBidx: ctx.services.crypto.blindIndex('email', email),
      displayName: input.displayName ?? null,
      title: input.title ?? null,
      message: input.message ?? null,
      tokenHash: hash,
      expiresAt,
      roleId: input.roleId ?? null,
      grantSpec: input.grants.map((g) => ({ permissionKey: g.permissionKey, scopeType: g.scopeType, clinicId: g.clinicId ?? null })),
      clinicIds: input.clinicIds,
      invitedBy: actor.userId,
    });
    const link = await sendInvitationEmail(ctx, { email, displayName: input.displayName ?? null, organizationId: space.kind === 'organization' ? space.orgId : null, expiresAt }, token);
    await ctx.audit({ action: 'team.invitation.create', targetType: 'invitation', targetId: id, after: { roleId: input.roleId ?? null, clinicIds: input.clinicIds, grants: input.grants, expiresAt: iso(expiresAt) } });
    return { id, link, expiresAt: iso(expiresAt) };
  },
});

export const listInvitations = defineAction({
  id: 'team.invitation.list',
  method: 'GET',
  path: '/team/invitations',
  summary: S('Listar convites', 'List invitations', 'Listar invitaciones'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.invitation.read',
  scope: teamScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, status: z.enum(['pending', 'all']).default('pending') }),
  output: pageOutput(zInvitation),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const space = spaceOf(ctx);
    const now = ctx.services.now();
    const rows = await ctx.tx
      .select()
      .from(invitations)
      .where(
        and(
          space.kind === 'organization' ? eq(invitations.organizationId, space.orgId) : isNull(invitations.organizationId),
          isNull(invitations.deletedAt),
          input.status === 'pending'
            ? and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt), sql`${invitations.expiresAt} > ${now}`)
            : undefined,
          cursor ? sql`(${invitations.createdAt}, ${invitations.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(invitations.createdAt), desc(invitations.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await Promise.all(page.map((inv) => toInvitation(ctx, inv))),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
    };
  },
});

async function pendingInvitation(ctx: ActionContext, invitationId: string) {
  const space = spaceOf(ctx);
  const [inv] = await ctx.tx
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.id, invitationId),
        space.kind === 'organization' ? eq(invitations.organizationId, space.orgId) : isNull(invitations.organizationId),
        isNull(invitations.deletedAt),
      ),
    )
    .for('update');
  if (!inv) throw new AppError('not_found', { details: { resource: 'invitation' } });
  if (inv.acceptedAt || inv.revokedAt) throw new AppError('conflict', { details: { reason: invitationStatus(inv, ctx.services.now()) } });
  return inv;
}

export const revokeInvitation = defineAction({
  id: 'team.invitation.revoke',
  method: 'POST',
  path: '/team/invitations/{invitationId}/revoke',
  summary: S('Revogar um convite', 'Revoke an invitation', 'Revocar una invitación'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.invitation.revoke',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ invitationId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const inv = await pendingInvitation(ctx, input.invitationId);
    await ctx.tx.update(invitations).set({ revokedAt: ctx.services.now(), revokedBy: requireActor(ctx).userId }).where(eq(invitations.id, inv.id));
    await ctx.audit({ action: 'team.invitation.revoke', targetType: 'invitation', targetId: inv.id });
    return OK;
  },
});

export const resendInvitation = defineAction({
  id: 'team.invitation.resend',
  method: 'POST',
  path: '/team/invitations/{invitationId}/resend',
  summary: S('Reenviar um convite com novo link', 'Resend an invitation with a new link', 'Reenviar una invitación con un nuevo enlace'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.member.invite',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ invitationId: zId(), expiresInDays: z.number().int().min(1).max(30).optional() }),
  output: z.object({ id: zId(), link: z.string(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const inv = await pendingInvitation(ctx, input.invitationId);
    const { token, hash } = newOpaqueToken();
    const expiresAt = new Date(ctx.services.now().getTime() + (input.expiresInDays ?? ctx.services.config.invitationDays) * 86_400_000);
    await ctx.tx.update(invitations).set({ tokenHash: hash, expiresAt }).where(eq(invitations.id, inv.id));
    const email = await ctx.services.crypto.decrypt(inv.emailCiphertext, aadFor('invitations', 'email', inv.id));
    const link = await sendInvitationEmail(ctx, { email, displayName: inv.displayName, organizationId: inv.organizationId, expiresAt }, token);
    await ctx.audit({ action: 'team.invitation.resend', targetType: 'invitation', targetId: inv.id, after: { expiresAt: iso(expiresAt) } });
    return { id: inv.id, link, expiresAt: iso(expiresAt) };
  },
});

// ── Roles (editable templates) ────────────────────────────────────────────────────
const zRolePermission = z.object({ permissionKey: z.string(), scopeType: z.enum(['platform', 'organization', 'clinic', 'own']) });
const zRole = z.object({
  id: zId(),
  name: z.string(),
  description: z.string().nullable(),
  systemKey: z.string().nullable(),
  permissions: z.array(zRolePermission),
  membersCount: z.number().int(),
  deleted: z.boolean(),
  updatedAt: zIso(),
});

function validateRolePermissions(space: TeamSpace, list: { permissionKey: string; scopeType: ScopeType }[]): void {
  for (const p of list) {
    const def = permissionDefinition(p.permissionKey);
    const allowedHere = space.kind === 'platform' ? p.scopeType === 'platform' : p.scopeType !== 'platform';
    if (!def || def.selfService || !def.allowedScopes.includes(p.scopeType) || !allowedHere) {
      throw new AppError('validation_failed', { details: { fields: { [`permissions.${p.permissionKey}`]: 'scope_not_allowed' } } });
    }
  }
}

async function loadRoles(ctx: ActionContext, where: ReturnType<typeof and>) {
  const rows = await ctx.tx.select().from(roles).where(where).orderBy(roles.name);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const perms = await ctx.tx
    .select({ roleId: rolePermissions.roleId, permissionKey: rolePermissions.permissionKey, scopeType: rolePermissions.scopeType })
    .from(rolePermissions)
    .where(and(inArray(rolePermissions.roleId, ids), isNull(rolePermissions.deletedAt)))
    .orderBy(rolePermissions.permissionKey);
  const counts = await ctx.tx.execute<{ role_id: string; n: number }>(sql`
    select source_role_id as role_id, count(distinct user_id)::int as n from grants
    where source_role_id in ${ids} and deleted_at is null group by source_role_id`);
  const countBy = new Map(counts.rows.map((r) => [r.role_id, Number(r.n)]));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    systemKey: r.systemKey,
    permissions: perms.filter((p) => p.roleId === r.id).map((p) => ({ permissionKey: p.permissionKey, scopeType: p.scopeType })),
    membersCount: countBy.get(r.id) ?? 0,
    deleted: r.deletedAt !== null,
    updatedAt: iso(r.updatedAt),
  }));
}

const spaceRoleFilter = (space: TeamSpace) => (space.kind === 'organization' ? eq(roles.organizationId, space.orgId) : isNull(roles.organizationId));

export const listRoles = defineAction({
  id: 'team.role.list',
  method: 'GET',
  path: '/team/roles',
  summary: S('Listar funções (modelos)', 'List roles (templates)', 'Listar funciones (plantillas)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.role.read',
  scope: orgOrPlatform,
  audit: 'none',
  ai: 'read',
  input: z.object({ includeDeleted: z.coerce.boolean().default(false) }),
  output: z.object({ items: z.array(zRole) }),
  handler: async (ctx, input) => {
    const space = spaceOf(ctx);
    return { items: await loadRoles(ctx, and(spaceRoleFilter(space), input.includeDeleted ? undefined : isNull(roles.deletedAt))) };
  },
});

async function writeRolePermissions(ctx: ActionContext, roleId: string, orgId: string | null, list: { permissionKey: string; scopeType: ScopeType }[]) {
  const now = ctx.services.now();
  const current = await ctx.tx
    .select()
    .from(rolePermissions)
    .where(and(eq(rolePermissions.roleId, roleId), isNull(rolePermissions.deletedAt)));
  const wanted = new Map(list.map((p) => [p.permissionKey, p.scopeType]));
  for (const c of current) {
    const scope = wanted.get(c.permissionKey);
    if (scope === undefined) {
      await ctx.tx.update(rolePermissions).set({ deletedAt: now, deletionReason: 'removed from role' }).where(eq(rolePermissions.id, c.id));
    } else if (scope !== c.scopeType) {
      await ctx.tx.update(rolePermissions).set({ scopeType: scope }).where(eq(rolePermissions.id, c.id));
    }
    wanted.delete(c.permissionKey);
  }
  for (const [permissionKey, scopeType] of wanted) {
    await ctx.tx.insert(rolePermissions).values({ id: newId(), roleId, organizationId: orgId, permissionKey, scopeType });
  }
}

export const createRole = defineAction({
  id: 'team.role.create',
  method: 'POST',
  path: '/team/roles',
  summary: S('Criar uma função (modelo)', 'Create a role (template)', 'Crear una función (plantilla)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.role.manage',
  scope: orgOrPlatform,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(500).nullable().optional(),
    permissions: z.array(zRolePermission).max(300),
    copyFromRoleId: zId().optional(),
  }),
  output: z.object({ id: zId() }),
  handler: async (ctx, input) => {
    const space = spaceOf(ctx);
    validateRolePermissions(space, input.permissions);
    const id = newId();
    const orgId = space.kind === 'organization' ? space.orgId : null;
    await ctx.tx.insert(roles).values({ id, organizationId: orgId, name: input.name, description: input.description ?? null });
    await writeRolePermissions(ctx, id, orgId, input.permissions);
    await ctx.audit({ action: 'team.role.create', targetType: 'role', targetId: id, after: { name: input.name, permissions: input.permissions } });
    return { id };
  },
});

async function roleInSpace(ctx: ActionContext, roleId: string, includeDeleted = false) {
  const space = spaceOf(ctx);
  const [role] = await ctx.tx
    .select()
    .from(roles)
    .where(and(eq(roles.id, roleId), spaceRoleFilter(space), includeDeleted ? undefined : isNull(roles.deletedAt)))
    .for('update');
  if (!role) throw new AppError('not_found', { details: { resource: 'role' } });
  return role;
}

export const updateRole = defineAction({
  id: 'team.role.update',
  method: 'PATCH',
  path: '/team/roles/{roleId}',
  summary: S('Editar uma função (modelo)', 'Edit a role (template)', 'Editar una función (plantilla)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.role.manage',
  scope: orgOrPlatform,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    roleId: zId(),
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    permissions: z.array(zRolePermission).max(300).optional(),
  }),
  output: okOutput,
  handler: async (ctx, input) => {
    const space = spaceOf(ctx);
    const role = await roleInSpace(ctx, input.roleId);
    const before = (await loadRoles(ctx, and(eq(roles.id, role.id))))[0];
    const patch: Partial<typeof roles.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (Object.keys(patch).length) await ctx.tx.update(roles).set(patch).where(eq(roles.id, role.id));
    if (input.permissions) {
      validateRolePermissions(space, input.permissions);
      await writeRolePermissions(ctx, role.id, role.organizationId, input.permissions);
    }
    const after = (await loadRoles(ctx, and(eq(roles.id, role.id))))[0];
    await ctx.audit({ action: 'team.role.update', targetType: 'role', targetId: role.id, before, after });
    return OK;
  },
});

export const deleteRole = defineAction({
  id: 'team.role.delete',
  method: 'POST',
  path: '/team/roles/{roleId}/delete',
  summary: S('Excluir uma função (recuperável)', 'Delete a role (restorable)', 'Eliminar una función (recuperable)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.role.manage',
  scope: orgOrPlatform,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ roleId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const role = await roleInSpace(ctx, input.roleId);
    await ctx.tx.update(roles).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(roles.id, role.id));
    await ctx.audit({ action: 'team.role.delete', targetType: 'role', targetId: role.id, reason: input.reason });
    return OK;
  },
});

export const restoreRole = defineAction({
  id: 'team.role.restore',
  method: 'POST',
  path: '/team/roles/{roleId}/restore',
  summary: S('Restaurar uma função', 'Restore a role', 'Restaurar una función'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.role.manage',
  scope: orgOrPlatform,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ roleId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const role = await roleInSpace(ctx, input.roleId, true);
    if (!role.deletedAt) throw new AppError('conflict', { details: { reason: 'not_deleted' } });
    await ctx.tx.update(roles).set({ deletedAt: null }).where(eq(roles.id, role.id));
    await ctx.audit({ action: 'team.role.restore', targetType: 'role', targetId: role.id });
    return OK;
  },
});

// ── Grants (per permission) ───────────────────────────────────────────────────────
async function assertGrantTarget(ctx: ActionContext, space: TeamSpace, userId: string) {
  await assertNotFounder(ctx, userId);
  assertNotSelf(ctx, userId);
  if (space.kind === 'organization') await membershipOf(ctx.tx, space, userId);
  else {
    const [u] = await ctx.tx.select({ id: users.id }).from(users).where(and(eq(users.id, userId), isNull(users.deletedAt)));
    if (!u) throw new AppError('not_found', { details: { resource: 'user' } });
  }
}

export const createGrant = defineAction({
  id: 'team.grant.create',
  method: 'POST',
  path: '/team/grants',
  summary: S('Conceder uma permissão', 'Grant a permission', 'Conceder un permiso'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.grant.manage',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ userId: zId() }).extend(zGrantSpecInput.shape).extend({ note: z.string().trim().max(300).optional() }),
  output: z.object({ id: zId(), created: z.boolean() }),
  handler: async (ctx, input) => {
    const space = spaceOf(ctx);
    await assertGrantTarget(ctx, space, input.userId);
    const spec = toGrantSpec(space, input);
    if (space.kind === 'organization' && spec.clinicId) await assertClinicsInOrg(ctx.tx, space.orgId, [spec.clinicId]);
    assertCanGrant(ctx.perms!, spec);
    const result = await insertGrant(ctx.tx, { userId: input.userId, spec, grantedBy: requireActor(ctx).userId, note: input.note ?? null });
    await ctx.audit({ action: 'team.grant.create', targetType: 'grant', targetId: result.id, after: { userId: input.userId, ...spec, expiresAt: isoOrNull(spec.expiresAt) } });
    ctx.services.permissions.invalidate(input.userId);
    return result;
  },
});

async function grantInSpace(ctx: ActionContext, grantId: string, deleted: boolean) {
  const space = spaceOf(ctx);
  const [g] = await ctx.tx
    .select()
    .from(grants)
    .where(
      and(
        eq(grants.id, grantId),
        space.kind === 'organization' ? eq(grants.organizationId, space.orgId) : eq(grants.scopeType, 'platform'),
        deleted ? isNotNull(grants.deletedAt) : isNull(grants.deletedAt),
      ),
    )
    .for('update');
  if (!g) throw new AppError('not_found', { details: { resource: 'grant' } });
  return g;
}

const specOfRow = (g: typeof grants.$inferSelect) => ({ key: g.permissionKey, scopeType: g.scopeType, orgId: g.organizationId, clinicId: g.clinicId, expiresAt: g.expiresAt });

export const revokeGrant = defineAction({
  id: 'team.grant.revoke',
  method: 'POST',
  path: '/team/grants/{grantId}/revoke',
  summary: S('Revogar uma permissão (recuperável)', 'Revoke a permission (restorable)', 'Revocar un permiso (recuperable)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.grant.manage',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ grantId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const g = await grantInSpace(ctx, input.grantId, false);
    await assertNotFounder(ctx, g.userId);
    assertNotSelf(ctx, g.userId);
    // To take a permission away you must be able to grant it (law 6, symmetric).
    assertCanGrant(ctx.perms!, { ...specOfRow(g), expiresAt: g.expiresAt });
    await ctx.tx.update(grants).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(grants.id, g.id));
    await ctx.audit({ action: 'team.grant.revoke', targetType: 'grant', targetId: g.id, reason: input.reason, before: { userId: g.userId, ...specOfRow(g) } });
    ctx.services.permissions.invalidate(g.userId);
    return OK;
  },
});

export const restoreGrant = defineAction({
  id: 'team.grant.restore',
  method: 'POST',
  path: '/team/grants/{grantId}/restore',
  summary: S('Restaurar uma permissão revogada', 'Restore a revoked permission', 'Restaurar un permiso revocado'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.grant.manage',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ grantId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const g = await grantInSpace(ctx, input.grantId, true);
    await assertNotFounder(ctx, g.userId);
    assertNotSelf(ctx, g.userId);
    assertCanGrant(ctx.perms!, specOfRow(g));
    await ctx.tx.update(grants).set({ deletedAt: null }).where(eq(grants.id, g.id));
    await ctx.audit({ action: 'team.grant.restore', targetType: 'grant', targetId: g.id, after: { userId: g.userId, ...specOfRow(g) } });
    ctx.services.permissions.invalidate(g.userId);
    return OK;
  },
});

/**
 * Sets a member's complete grant list in this space (the per-permission editor). Every
 * addition and every removal must pass law 6; nothing is applied unless all of them pass.
 */
export const setMemberGrants = defineAction({
  id: 'team.grant.set',
  method: 'PUT',
  path: '/team/members/{userId}/grants',
  summary: S('Definir as permissões de um membro', 'Set a member’s permissions', 'Definir los permisos de un miembro'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.grant.manage',
  scope: teamScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ userId: zId(), grants: z.array(zGrantSpecInput).max(500), roleId: zId().nullable().optional() }),
  output: z.object({ added: z.number().int(), removed: z.number().int() }),
  handler: async (ctx, input) => {
    const space = spaceOf(ctx);
    await assertGrantTarget(ctx, space, input.userId);
    const perms = ctx.perms!;
    const wanted = input.grants.map((g) => toGrantSpec(space, g));
    if (space.kind === 'organization') await assertClinicsInOrg(ctx.tx, space.orgId, wanted.map((w) => w.clinicId).filter((c): c is string => !!c));
    const keyOf = (s: { key: string; scopeType: string; orgId: string | null; clinicId: string | null }) => `${s.key}|${s.scopeType}|${s.orgId ?? ''}|${s.clinicId ?? ''}`;
    const current = await ctx.tx
      .select()
      .from(grants)
      .where(
        and(
          eq(grants.userId, input.userId),
          isNull(grants.deletedAt),
          space.kind === 'organization' ? eq(grants.organizationId, space.orgId) : eq(grants.scopeType, 'platform'),
        ),
      )
      .for('update');
    const currentByKey = new Map(current.map((g) => [keyOf(specOfRow(g)), g]));
    const wantedByKey = new Map(wanted.map((w) => [keyOf(w), w]));
    const toAdd = [...wantedByKey.entries()].filter(([k]) => !currentByKey.has(k)).map(([, w]) => w);
    const toRemove = [...currentByKey.entries()].filter(([k]) => !wantedByKey.has(k)).map(([, g]) => g);
    for (const spec of toAdd) assertCanGrant(perms, spec);
    for (const g of toRemove) assertCanGrant(perms, specOfRow(g));
    const actorId = requireActor(ctx).userId;
    const now = ctx.services.now();
    for (const g of toRemove) {
      await ctx.tx.update(grants).set({ deletedAt: now, deletionReason: 'removed in the permission editor' }).where(eq(grants.id, g.id));
    }
    for (const spec of toAdd) await insertGrant(ctx.tx, { userId: input.userId, spec, grantedBy: actorId, sourceRoleId: input.roleId ?? null });
    await ctx.audit({
      action: 'team.grant.set',
      targetType: 'user',
      targetId: input.userId,
      before: { grants: toRemove.map((g) => keyOf(specOfRow(g))) },
      after: { grants: toAdd.map(keyOf) },
      metadata: { roleId: input.roleId ?? null },
    });
    ctx.services.permissions.invalidate(input.userId);
    return { added: toAdd.length, removed: toRemove.length };
  },
});

export const permissionCatalog = defineAction({
  id: 'team.permission.catalog',
  method: 'GET',
  path: '/team/permissions',
  summary: S('Catálogo de permissões', 'Permission catalog', 'Catálogo de permisos'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'team.grant.read',
  scope: teamScope,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    items: z.array(
      z.object({
        key: z.string(),
        module: z.string(),
        label: z.string(),
        allowedScopes: z.array(z.enum(['platform', 'organization', 'clinic', 'own'])),
        sensitive: z.boolean(),
        /** Scopes in which the current user may grant this permission here (law 6). */
        grantableScopes: z.array(z.enum(['platform', 'organization', 'clinic', 'own'])),
      }),
    ),
  }),
  handler: (ctx) => {
    const space = spaceOf(ctx);
    const perms = ctx.perms!;
    const items = PERMISSIONS.filter((p) => !p.selfService)
      .filter((p) => (space.kind === 'platform' ? p.allowedScopes.includes('platform') : p.allowedScopes.some((s) => s !== 'platform')))
      .map((p) => {
        const scopes = p.allowedScopes.filter((s) => (space.kind === 'platform' ? s === 'platform' : s !== 'platform'));
        const grantableScopes = scopes.filter((s) => {
          if (space.kind === 'platform') return perms.canGrant({ key: p.key, scopeType: 'platform', orgId: null, clinicId: null, expiresAt: null }).ok;
          const clinicId = s === 'clinic' ? (ctx.tenant.clinicId ?? null) : null;
          if (s === 'clinic' && !clinicId) {
            // Grantable in at least one unit: an organization-level holder can grant per unit.
            return perms.canGrant({ key: p.key, scopeType: 'organization', orgId: space.orgId, clinicId: null, expiresAt: null }).ok;
          }
          return perms.canGrant({ key: p.key, scopeType: s, orgId: space.orgId, clinicId, expiresAt: null }).ok;
        });
        return {
          key: p.key,
          module: p.key.split('.')[0] as string,
          label: localizedText(p.label, ctx.locale),
          allowedScopes: [...scopes],
          sensitive: p.sensitive,
          grantableScopes,
        };
      });
    return Promise.resolve({ items });
  },
});

/** Creates the default role templates for a new organization (or the platform team). */
export async function seedRoleTemplates(tx: Tx, orgId: string | null, locale: 'pt-BR' | 'en' | 'es' = 'pt-BR'): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const tpl of ROLE_TEMPLATES.filter((r) => r.space === (orgId ? 'organization' : 'platform'))) {
    const [existing] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(orgId ? eq(roles.organizationId, orgId) : isNull(roles.organizationId), eq(roles.systemKey, tpl.systemKey), isNull(roles.deletedAt)));
    if (existing) {
      ids.set(tpl.systemKey, existing.id);
      continue;
    }
    const id = newId();
    await tx.insert(roles).values({ id, organizationId: orgId, name: localizedText(tpl.name, locale), description: localizedText(tpl.description, locale), systemKey: tpl.systemKey });
    for (const p of tpl.permissions) {
      await tx.insert(rolePermissions).values({ id: newId(), roleId: id, organizationId: orgId, permissionKey: p.key, scopeType: p.scope });
      // Offered once: a later removal by the organization is never undone by syncRoleTemplates.
      await tx.insert(roleTemplateOffers).values({ id: newId(), roleId: id, organizationId: orgId, permissionKey: p.key, scopeType: p.scope }).onConflictDoNothing();
    }
    ids.set(tpl.systemKey, id);
  }
  return ids;
}

export const teamActions = [
  listMembers,
  getMember,
  updateMember,
  removeMember,
  restoreMember,
  signOutMember,
  createInvitation,
  listInvitations,
  revokeInvitation,
  resendInvitation,
  listRoles,
  createRole,
  updateRole,
  deleteRole,
  restoreRole,
  createGrant,
  revokeGrant,
  restoreGrant,
  setMemberGrants,
  permissionCatalog,
];
