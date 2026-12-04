import { AppError, configureDocuments, documentsConfigFromEnv, executeAction, registry, type Locale } from '@af/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Build2RouteOptions } from './types';

/**
 * Documents and e-signature: transport routes that are not JSON actions.
 *
 * `GET /v1/documents/icp/callback` is the OAuth redirect URI registered at the PSCs. It runs the
 * public action `documents.icp.complete` (state-bound, single use, PKCE) and then sends the
 * professional to the web app's result page with a 303. The result page is public because the
 * session cookie (SameSite=Strict) is not sent on a navigation that started at the PSC; it links
 * back to the document, where the cookie applies again.
 *
 * The module's configuration (platform seal, PSCs, ICP-Brasil bundle) is read from the
 * environment here.
 */
interface CompleteResult {
  status: 'signed' | 'failed';
  reason: string | null;
  documentId: string | null;
  patientId: string | null;
  recordId: string | null;
}

export async function register(app: FastifyInstance, opts: Build2RouteOptions): Promise<void> {
  const { services } = opts;
  configureDocuments(documentsConfigFromEnv({ ...process.env, APP_URL: services.config.appUrl }));

  const resultUrl = (r: Partial<Omit<CompleteResult, 'status'>> & { status: CompleteResult['status'] | 'invalid' }) => {
    const url = new URL('/assinatura-icp/retorno', services.config.appUrl);
    url.searchParams.set('resultado', r.status);
    if (r.reason) url.searchParams.set('motivo', r.reason);
    if (r.patientId) url.searchParams.set('paciente', r.patientId);
    if (r.documentId) url.searchParams.set('documento', r.documentId);
    return url.toString();
  };

  // Its own encapsulated scope: nothing here leaks into the other routes.
  await app.register((scope, _o, done) => {
    scope.get('/v1/documents/icp/callback', { config: { rateLimit: { max: 20, timeWindow: 60_000 } } }, async (req: FastifyRequest, reply) => {
      const q = req.query as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
      reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
      try {
        const { output } = await executeAction(registry.get('documents.icp.complete')!, { state: str(q.state) ?? '', code: str(q.code), error: str(q.error) }, {
          services,
          actor: null,
          tenant: { orgId: null, clinicId: null },
          request: { requestId: req.id, ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null, deviceUuid: null },
          locale: (req as FastifyRequest & { locale?: Locale }).locale ?? 'pt-BR',
        });
        return reply.redirect(resultUrl(output as CompleteResult), 303);
      } catch (error) {
        if (error instanceof AppError && (error.code === 'not_found' || error.code === 'validation_failed')) return reply.redirect(resultUrl({ status: 'invalid' }), 303);
        throw error;
      }
    });
    done();
  });
}
