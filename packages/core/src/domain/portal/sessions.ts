import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { newId, portalAccounts, portalLinks, portalSessions, withContext, type PortalSessionMethod, type PortalSessionRevokeReason, type Tx } from '@af/db';
import type { ActionContext, PatientPrincipal, Services } from '../../actions/types';
import { hashToken, newOpaqueToken } from '../../auth/tokens';
import { AppError } from '../../errors';
import { registerPatientSessionResolver } from '../../platform/patient-session';
import { PORTAL_POLICY, nextIdleExpiry, sessionStatus } from './policy';

/**
 * Patient sessions: an opaque token in an httpOnly, Secure, SameSite=Strict cookie (only its
 * SHA-256 is stored), idle and absolute expiry, rotation (the previous token keeps working for a
 * short grace period), a device list, and sign-out of one device or of every device.
 */
export function requirePatient(ctx: ActionContext): PatientPrincipal {
  if (!ctx.patient) throw new AppError('unauthenticated');
  return ctx.patient;
}

/** A device id for this browser (long-lived cookie), created at sign-in when missing. */
export function ensurePortalDevice(ctx: ActionContext): string {
  const existing = ctx.effects.deviceUuid ?? ctx.request.deviceUuid;
  if (existing) return existing;
  const id = randomUUID();
  ctx.effects.deviceUuid = id;
  return id;
}

/** Creates a session for the account and hands the cookie to the transport. */
export async function issuePortalSession(ctx: ActionContext, accountId: string, method: PortalSessionMethod): Promise<string> {
  const now = ctx.services.now();
  const { token, hash } = newOpaqueToken();
  const id = newId();
  const absolute = new Date(now.getTime() + PORTAL_POLICY.session.absoluteMs);
  await ctx.tx.insert(portalSessions).values({
    id,
    accountId,
    tokenHash: hash,
    tokenIssuedAt: now,
    method,
    deviceUuid: ensurePortalDevice(ctx),
    userAgent: ctx.request.userAgent?.slice(0, 500) ?? null,
    ip: ctx.request.ip,
    lastSeenAt: now,
    idleExpiresAt: nextIdleExpiry(absolute, now),
    absoluteExpiresAt: absolute,
  });
  await ctx.tx.update(portalAccounts).set({ lastSignInAt: now, failedCodeCount: 0, lockedUntil: null }).where(eq(portalAccounts.id, accountId));
  ctx.effects.portalSession = { token, sessionId: id, expiresAt: absolute };
  return id;
}

/** Replaces the session's token when it is due; the old one stays valid for the grace period. */
export async function rotateIfDue(ctx: ActionContext, sessionId: string): Promise<boolean> {
  const now = ctx.services.now();
  const [s] = await ctx.tx.select().from(portalSessions).where(eq(portalSessions.id, sessionId)).for('update');
  if (!s || sessionStatus(s, now) !== 'rotate') return false;
  const { token, hash } = newOpaqueToken();
  await ctx.tx
    .update(portalSessions)
    .set({ tokenHash: hash, tokenIssuedAt: now, previousTokenHash: s.tokenHash, previousValidUntil: new Date(now.getTime() + PORTAL_POLICY.session.graceMs) })
    .where(eq(portalSessions.id, s.id));
  ctx.effects.portalSession = { token, sessionId: s.id, expiresAt: s.absoluteExpiresAt };
  return true;
}

export async function revokePortalSessions(tx: Tx, now: Date, where: { accountId: string; sessionId?: string; exceptSessionId?: string }, reason: PortalSessionRevokeReason): Promise<number> {
  const rows = await tx
    .update(portalSessions)
    .set({ revokedAt: now, revokeReason: reason, previousTokenHash: null, previousValidUntil: null })
    .where(
      and(
        eq(portalSessions.accountId, where.accountId),
        isNull(portalSessions.revokedAt),
        where.sessionId ? eq(portalSessions.id, where.sessionId) : undefined,
        where.exceptSessionId ? sql`${portalSessions.id} <> ${where.exceptSessionId}` : undefined,
      ),
    )
    .returning({ id: portalSessions.id });
  return rows.length;
}

/** The active patient records (one per organization link) of an account. */
export async function activeLinks(tx: Tx, accountId: string) {
  return tx
    .select({ orgId: portalLinks.organizationId, patientId: portalLinks.patientId, clinicId: portalLinks.clinicId, linkId: portalLinks.id, messagesReadAt: portalLinks.messagesReadAt, acceptedAt: portalLinks.acceptedAt })
    .from(portalLinks)
    .where(and(eq(portalLinks.accountId, accountId), eq(portalLinks.status, 'active'), isNull(portalLinks.deletedAt)))
    .orderBy(portalLinks.acceptedAt, portalLinks.id);
}

/**
 * The transport's resolver (registered below): cookie token → patient principal, or null when
 * the token is unknown, revoked, expired, or the account is disabled. Runs in the system scope
 * (identity tables are global); the principal lists only active links, so a revoked clinic
 * disappears on the very next request.
 */
export async function resolvePortalSession(services: Services, token: string): Promise<PatientPrincipal | null> {
  if (!token || token.length > 200) return null;
  const hash = hashToken(token);
  const now = services.now();
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const [row] = await tx
      .select({ s: portalSessions, a: portalAccounts })
      .from(portalSessions)
      .innerJoin(portalAccounts, eq(portalAccounts.id, portalSessions.accountId))
      .where(or(eq(portalSessions.tokenHash, hash), and(eq(portalSessions.previousTokenHash, hash), gt(portalSessions.previousValidUntil, now))))
      .limit(1);
    if (!row) return null;
    const { s, a } = row;
    const status = sessionStatus(s, now);
    if (status === 'revoked' || status === 'expired') return null;
    if (a.status !== 'active' || a.deletedAt) return null;
    if (now.getTime() - s.lastSeenAt.getTime() >= PORTAL_POLICY.session.touchEveryMs) {
      await tx.update(portalSessions).set({ lastSeenAt: now, idleExpiresAt: nextIdleExpiry(s.absoluteExpiresAt, now) }).where(eq(portalSessions.id, s.id));
    }
    const links = await activeLinks(tx, a.id);
    return { accountId: a.id, sessionId: s.id, patients: links.map((l) => ({ orgId: l.orgId, patientId: l.patientId })), locale: a.locale };
  });
}

registerPatientSessionResolver(resolvePortalSession);
