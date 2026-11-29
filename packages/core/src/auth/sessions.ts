import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { devices, newId, refreshTokens, sessions, users, withContext, type Tx } from '@af/db';
import { AppError } from '../errors';
import type { Services } from '../actions/types';
import { hashToken, newOpaqueToken } from './tokens';

export type SessionKind = 'web' | 'mobile';
type PendingState = 'pending_mfa' | 'pending_mfa_setup';

export interface IssuedSession {
  readonly sessionId: string;
  readonly kind: SessionKind;
  readonly token: string;
  readonly expiresAt: Date;
  readonly refreshToken?: string;
  readonly refreshExpiresAt?: Date;
}

export interface ClientInfo {
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly deviceUuid: string | null;
}

const minutes = (n: number) => n * 60_000;

/** Registers (or refreshes) the device a session runs on. */
export async function upsertDevice(
  tx: Tx,
  userId: string,
  kind: SessionKind,
  client: ClientInfo,
  now: Date,
): Promise<string | null> {
  if (!client.deviceUuid) return null;
  const platform = kind === 'web' ? 'web' : /android/i.test(client.userAgent ?? '') ? 'android' : 'ios';
  const [existing] = await tx
    .select({ id: devices.id })
    .from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.deviceUuid, client.deviceUuid), isNull(devices.deletedAt)));
  if (existing) {
    await tx
      .update(devices)
      .set({ lastSeenAt: now, lastIp: client.ip, userAgent: client.userAgent })
      .where(eq(devices.id, existing.id));
    return existing.id;
  }
  const id = newId();
  await tx.insert(devices).values({
    id,
    userId,
    deviceUuid: client.deviceUuid,
    platform,
    name: deviceNameFromUserAgent(client.userAgent),
    userAgent: client.userAgent,
    firstSeenAt: now,
    lastSeenAt: now,
    lastIp: client.ip,
  });
  return id;
}

/** "Chrome · macOS"-style label for the devices list. */
export function deviceNameFromUserAgent(ua: string | null): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : /CFNetwork|Darwin/.test(ua)
            ? 'App'
            : null;
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : null;
  return [browser, os].filter(Boolean).join(' · ') || null;
}

/** A pending session exists only to finish the second factor (or set it up); it lives a few minutes. */
export async function createPendingSession(
  tx: Tx,
  services: Services,
  input: { userId: string; kind: SessionKind; state: PendingState; client: ClientInfo },
): Promise<IssuedSession> {
  const now = services.now();
  const { token, hash } = newOpaqueToken();
  const id = newId();
  const expiresAt = new Date(now.getTime() + minutes(services.config.session.pendingMinutes));
  const deviceId = await upsertDevice(tx, input.userId, input.kind, input.client, now);
  await tx.insert(sessions).values({
    id,
    userId: input.userId,
    deviceId,
    kind: input.kind,
    state: input.state,
    tokenHash: hash,
    accessExpiresAt: expiresAt,
    ip: input.client.ip,
    userAgent: input.client.userAgent,
    lastSeenAt: now,
    idleExpiresAt: expiresAt,
    absoluteExpiresAt: expiresAt,
  });
  return { sessionId: id, kind: input.kind, token, expiresAt };
}

/**
 * Promotes a session to active after the second factor and rotates its token (no session
 * fixation). Mobile sessions get a 15-minute access token plus a device-bound refresh token.
 */
export async function activateSession(
  tx: Tx,
  services: Services,
  sessionId: string,
  method: 'totp' | 'webauthn' | 'recovery_code',
): Promise<IssuedSession> {
  const now = services.now();
  const [session] = await tx.select().from(sessions).where(eq(sessions.id, sessionId)).for('update');
  if (!session || (session.state !== 'pending_mfa' && session.state !== 'pending_mfa_setup')) throw new AppError('session_expired');
  const cfg = services.config.session;
  const { token, hash } = newOpaqueToken();
  if (session.kind === 'web') {
    const absolute = new Date(now.getTime() + cfg.webAbsoluteHours * 3_600_000);
    const idle = new Date(Math.min(now.getTime() + minutes(cfg.webIdleMinutes), absolute.getTime()));
    await tx
      .update(sessions)
      .set({
        state: 'active',
        tokenHash: hash,
        accessExpiresAt: null,
        mfaMethod: method,
        mfaVerifiedAt: now,
        stepUpAt: now,
        mfaFailedAttempts: 0,
        idleExpiresAt: idle,
        absoluteExpiresAt: absolute,
        lastSeenAt: now,
      })
      .where(eq(sessions.id, sessionId));
    await markSignedIn(tx, session.userId, now);
    return { sessionId, kind: 'web', token, expiresAt: absolute };
  }
  const accessExpires = new Date(now.getTime() + minutes(cfg.accessTokenMinutes));
  const refreshExpires = new Date(now.getTime() + cfg.refreshTokenDays * 86_400_000);
  const absolute = new Date(now.getTime() + 90 * 86_400_000);
  await tx
    .update(sessions)
    .set({
      state: 'active',
      tokenHash: hash,
      accessExpiresAt: accessExpires,
      mfaMethod: method,
      mfaVerifiedAt: now,
      stepUpAt: now,
      mfaFailedAttempts: 0,
      idleExpiresAt: refreshExpires,
      absoluteExpiresAt: absolute,
      lastSeenAt: now,
    })
    .where(eq(sessions.id, sessionId));
  const refresh = newOpaqueToken();
  await tx.insert(refreshTokens).values({ id: newId(), sessionId, tokenHash: refresh.hash, expiresAt: refreshExpires });
  await markSignedIn(tx, session.userId, now);
  return { sessionId, kind: 'mobile', token, expiresAt: accessExpires, refreshToken: refresh.token, refreshExpiresAt: refreshExpires };
}

async function markSignedIn(tx: Tx, userId: string, now: Date): Promise<void> {
  await tx.update(users).set({ lastSignInAt: now, failedSignInCount: 0, lockedUntil: null }).where(eq(users.id, userId));
}

/**
 * Mobile refresh: the refresh token is single-use, rotates on every call and is bound to the
 * device that created the session (X-Device-Id). Re-using a consumed refresh token means it
 * leaked: the whole session is revoked.
 */
export async function rotateRefreshToken(
  tx: Tx,
  services: Services,
  refreshToken: string,
  deviceUuid: string | null,
): Promise<IssuedSession> {
  const now = services.now();
  const lookup = () =>
    tx
      .select({ token: refreshTokens, session: sessions, deviceUuid: devices.deviceUuid })
      .from(refreshTokens)
      .innerJoin(sessions, eq(sessions.id, refreshTokens.sessionId))
      .leftJoin(devices, eq(devices.id, sessions.deviceId))
      .where(eq(refreshTokens.tokenHash, hashToken(refreshToken)));
  const [row] = await lookup();
  if (!row) throw new AppError('session_expired');
  // Reuse of a consumed token: it leaked. End the session in its own transaction (it must
  // survive this request's error) — nothing is locked yet, so there is no wait.
  const reuse = async (): Promise<never> => {
    await withContext(services.db, { scope: 'system', userId: row.session.userId }, (t) =>
      revokeSessionRow(t, row.session.id, null, 'refresh_token_reuse', now),
    );
    throw new AppError('session_expired', { details: { reason: 'refresh_token_reuse' } });
  };
  if (row.token.usedAt) return reuse();
  if (!deviceUuid || row.deviceUuid !== deviceUuid) throw new AppError('device_mismatch');
  const { session } = row;
  if (session.state !== 'active' || row.token.expiresAt <= now || session.absoluteExpiresAt <= now) {
    throw new AppError('session_expired');
  }
  const claimed = await tx
    .update(refreshTokens)
    .set({ usedAt: now })
    .where(and(eq(refreshTokens.id, row.token.id), isNull(refreshTokens.usedAt)))
    .returning({ id: refreshTokens.id });
  if (!claimed.length) return reuse();
  const cfg = services.config.session;
  const access = newOpaqueToken();
  const refresh = newOpaqueToken();
  const accessExpires = new Date(now.getTime() + minutes(cfg.accessTokenMinutes));
  const refreshExpires = new Date(Math.min(now.getTime() + cfg.refreshTokenDays * 86_400_000, session.absoluteExpiresAt.getTime()));
  await tx
    .update(sessions)
    .set({ tokenHash: access.hash, accessExpiresAt: accessExpires, idleExpiresAt: refreshExpires, lastSeenAt: now })
    .where(eq(sessions.id, session.id));
  await tx.insert(refreshTokens).values({ id: newId(), sessionId: session.id, tokenHash: refresh.hash, expiresAt: refreshExpires });
  return {
    sessionId: session.id,
    kind: 'mobile',
    token: access.token,
    expiresAt: accessExpires,
    refreshToken: refresh.token,
    refreshExpiresAt: refreshExpires,
  };
}

export async function revokeSessionRow(tx: Tx, sessionId: string, by: string | null, reason: string, now: Date): Promise<void> {
  await tx
    .update(sessions)
    .set({ state: 'revoked', revokedAt: now, revokedBy: by, revokeReason: reason, tokenHash: null })
    .where(and(eq(sessions.id, sessionId), inArray(sessions.state, ['active', 'pending_mfa', 'pending_mfa_setup'])));
  // Refresh tokens are secrets: once the session ends they are destroyed.
  await tx.delete(refreshTokens).where(eq(refreshTokens.sessionId, sessionId));
}

export async function revokeAllSessions(
  tx: Tx,
  userId: string,
  by: string | null,
  reason: string,
  now: Date,
  exceptSessionId: string | null = null,
): Promise<number> {
  const live = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), inArray(sessions.state, ['active', 'pending_mfa', 'pending_mfa_setup'])));
  let n = 0;
  for (const s of live) {
    if (s.id === exceptSessionId) continue;
    await revokeSessionRow(tx, s.id, by, reason, now);
    n++;
  }
  return n;
}

export interface ResolvedSession {
  readonly id: string;
  readonly userId: string;
  readonly kind: SessionKind;
  readonly state: 'active' | 'pending_mfa' | 'pending_mfa_setup';
  readonly stepUpAt: Date | null;
  readonly deviceId: string | null;
  readonly deviceUuid: string | null;
  readonly locale: 'pt-BR' | 'en' | 'es';
  readonly userStatus: 'active' | 'disabled';
}

/**
 * Looks a session up by its token (cookie or bearer). Applies idle and absolute expiry; for
 * mobile, also the 15-minute access-token expiry. Touches last_seen at most once a minute.
 */
export async function resolveSessionToken(services: Services, token: string, kind: SessionKind): Promise<ResolvedSession | null> {
  if (!token || token.length > 200) return null;
  const now = services.now();
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const [row] = await tx
      .select({ s: sessions, locale: users.locale, userStatus: users.status, userDeleted: users.deletedAt, deviceUuid: devices.deviceUuid })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .leftJoin(devices, eq(devices.id, sessions.deviceId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), eq(sessions.kind, kind)));
    if (!row) return null;
    const s = row.s;
    if (s.state !== 'active' && s.state !== 'pending_mfa' && s.state !== 'pending_mfa_setup') return null;
    if (row.userStatus !== 'active' || row.userDeleted) return null;
    if (s.absoluteExpiresAt <= now || s.idleExpiresAt <= now) {
      await tx
        .update(sessions)
        .set({ state: 'expired', tokenHash: null })
        .where(eq(sessions.id, s.id));
      return null;
    }
    if (s.accessExpiresAt && s.accessExpiresAt <= now) return null;
    if (now.getTime() - s.lastSeenAt.getTime() > 60_000) {
      const patch: Partial<typeof sessions.$inferInsert> = { lastSeenAt: now };
      if (s.kind === 'web' && s.state === 'active') {
        patch.idleExpiresAt = new Date(
          Math.min(now.getTime() + services.config.session.webIdleMinutes * 60_000, s.absoluteExpiresAt.getTime()),
        );
      }
      await tx.update(sessions).set(patch).where(eq(sessions.id, s.id));
      if (s.deviceId) await tx.execute(sql`update devices set last_seen_at = ${now} where id = ${s.deviceId}`);
    }
    return {
      id: s.id,
      userId: s.userId,
      kind: s.kind,
      state: s.state,
      stepUpAt: s.stepUpAt,
      deviceId: s.deviceId,
      deviceUuid: row.deviceUuid,
      locale: row.locale,
      userStatus: row.userStatus,
    };
  });
}
