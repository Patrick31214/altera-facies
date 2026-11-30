import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/** Agenda (professionals, rooms, appointments, waitlist) and the Daily Briefing: transport routes that are not JSON actions (e.g. provider webhooks). */
export async function register(_app: FastifyInstance, _opts: Build2RouteOptions): Promise<void> {}
