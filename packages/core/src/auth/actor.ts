import type { Actor, Services } from '../actions/types';
import { resolveSessionToken, type SessionKind } from './sessions';

/** Resolves a session token (cookie or bearer) into the Actor that actions run as. */
export async function actorFromToken(services: Services, token: string, kind: SessionKind): Promise<Actor | null> {
  const s = await resolveSessionToken(services, token, kind);
  if (!s) return null;
  return {
    userId: s.userId,
    isFounder: await services.permissions.isFounder(s.userId),
    sessionId: s.id,
    sessionKind: s.kind,
    sessionState: s.state,
    stepUpAt: s.stepUpAt,
    locale: s.locale,
    deviceId: s.deviceId,
    deviceUuid: s.deviceUuid,
  };
}
