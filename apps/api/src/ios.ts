import { IOS_PROFILE_ROUTES, type ActionRegistry, type AnyAction } from '@af/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Build 5B · the iPhone/iPad app is served at the exact paths of its contract (contracts.md §8).
 *
 * Every request of the app carries `X-Client: ios/<version>`. Where a contract path is shared with the web but the
 * app's payload differs, the request is routed (by that header, a Fastify route constraint) to the app's profile
 * action, which applies the shared action's own rules and handler and returns the app's shape. Requests without
 * the header reach the shared action exactly as before.
 */
export const IOS_CLIENT_HEADER = 'x-client';
export const IOS_CLIENT = 'ios';

/** `ios/<version>` or, as the app sends it, `ios/<version> (<build>)` (e.g. `ios/1.0.0 (1)`). */
const IOS_CLIENT_PATTERN = /^ios\/[0-9A-Za-z.+-]{1,40}(?: \([0-9A-Za-z.+-]{1,20}\))?$/;

export function iosClientOf(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && IOS_CLIENT_PATTERN.test(value.trim()) ? IOS_CLIENT : null;
}

export function registerIosClientConstraint(app: FastifyInstance): void {
  app.addConstraintStrategy({
    name: 'client',
    mustMatchWhenDerived: false,
    storage() {
      const handlers = new Map<string, unknown>();
      return {
        get: (value: string) => (handlers.get(value) ?? null) as never,
        set: (value: string, store: unknown) => void handlers.set(value, store),
      };
    },
    deriveConstraint: (req: { headers: Record<string, string | string[] | undefined> }) =>
      iosClientOf(req.headers[IOS_CLIENT_HEADER]) ?? undefined,
  } as never);
}

export function registerIosProfileRoutes(
  app: FastifyInstance,
  registry: ActionRegistry,
  handle: (action: AnyAction, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  rateLimitMultiplier = 1,
): void {
  for (const route of IOS_PROFILE_ROUTES) {
    const action = registry.get(route.profileId);
    if (!action) throw new Error(`iOS profile action ${route.profileId} is not registered`);
    app.route({
      method: route.method,
      url: `/v1${route.contractPath.replace(/\{(\w+)\}/g, ':$1')}`,
      constraints: { client: IOS_CLIENT },
      config: action.rateLimit
        ? {
            rateLimit: {
              max: action.rateLimit.max * rateLimitMultiplier,
              timeWindow: action.rateLimit.windowSeconds * 1000,
              keyGenerator: (req: FastifyRequest) =>
                `${action.id}:${action.rateLimit?.by === 'user' && req.actor ? req.actor.userId : req.ip}`,
            },
          }
        : {},
      handler: async (req, reply) => handle(action, req, reply),
    });
  }
}
