import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/** Consent templates, e-signature (patients: OTP; professionals: ICP-Brasil) and PDF/A documents: transport routes that are not JSON actions (e.g. provider webhooks). */
export async function register(_app: FastifyInstance, _opts: Build2RouteOptions): Promise<void> {}
