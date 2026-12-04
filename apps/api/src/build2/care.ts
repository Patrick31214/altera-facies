import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/** Care AI follow-up from day 0 to day 5: transport routes that are not JSON actions (e.g. provider webhooks). */
export async function register(_app: FastifyInstance, _opts: Build2RouteOptions): Promise<void> {}
