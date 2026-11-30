import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/** LGPD: data export, correction and deletion requests, processing records: transport routes that are not JSON actions (e.g. downloads). */
export async function register(_app: FastifyInstance, _opts: Build2RouteOptions): Promise<void> {}
