import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/** The patient portal: patient sign-in and self-service (LGPD): transport routes that are not JSON actions (e.g. provider webhooks). */
export async function register(_app: FastifyInstance, _opts: Build2RouteOptions): Promise<void> {}
