import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/**
 * The patient portal: transport routes that are not JSON actions. The portal needs none: every
 * portal capability is a JSON action, and its cookie session (`af_portal`, CSRF `af_portal_csrf`)
 * is resolved by the shared transport through the resolver the portal module registers
 * (packages/core/src/domain/portal/sessions.ts).
 */
export async function register(_app: FastifyInstance, _opts: Build2RouteOptions): Promise<void> {}
