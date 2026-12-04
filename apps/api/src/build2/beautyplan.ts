import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/** Beauty Plan sending, the patient view, acceptance, signature and payment: transport routes that are not JSON actions (e.g. provider webhooks). */
export async function register(_app: FastifyInstance, _opts: Build2RouteOptions): Promise<void> {}
