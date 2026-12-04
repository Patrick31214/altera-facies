import type { Actor, Services } from '@af/core';

/** What every Build 2 module seed receives (development data only). */
export interface SeedContext {
  readonly services: Services;
  /** Runs an action exactly as the API would (default actor: the Founder). */
  readonly run: <T>(actionId: string, input: unknown, tenant?: { orgId?: string | null; clinicId?: string | null }, actor?: Actor) => Promise<T>;
  readonly orgId: string;
  readonly clinics: { readonly centro: string; readonly jardins: string };
  readonly actors: { readonly founder: Actor; readonly owner: Actor; readonly unitManager: Actor; readonly professional: Actor; readonly reception: Actor; readonly finance: Actor };
  /** Ids created by earlier seeds (the clinical seed fills patients, products, lots, procedures…). */
  readonly data: Record<string, unknown>;
}

export const seedActor = (userId: string, isFounder = false): Actor => ({
  userId,
  isFounder,
  sessionId: '00000000-0000-7000-8000-000000000000',
  sessionKind: 'web',
  sessionState: 'active',
  stepUpAt: new Date(),
  locale: 'pt-BR',
  deviceId: null,
});
