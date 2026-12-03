import { AppError, executeAction, registry, type Locale } from '@af/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Build2RouteOptions } from './types';

/**
 * Business AI and Marketing AI: transport routes that are not JSON actions.
 *
 * One-click unsubscribe (RFC 8058): marketing e-mails carry `List-Unsubscribe: <…/one-click/{token}>`
 * with `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. The mail client's "unsubscribe" button
 * POSTs `List-Unsubscribe=One-Click` as application/x-www-form-urlencoded, with no cookies; that
 * POST opts the patient out through the same audited action the /descadastro page uses. A GET
 * (a link scanner, or a person opening the URL) never unsubscribes: it goes to that page, which
 * asks for a click.
 */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export async function register(app: FastifyInstance, opts: Build2RouteOptions): Promise<void> {
  const { services } = opts;

  await app.register((scope, _o, done) => {
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 }, (_req, body, next) => {
      next(null, Object.fromEntries(new URLSearchParams(String(body))));
    });
    const limits = { config: { rateLimit: { max: 20, timeWindow: 60_000 } } };
    const tokenOf = (req: FastifyRequest) => (req.params as { token: string }).token;
    const plain = (reply: FastifyReply, status: number, text: string) =>
      reply.status(status).header('content-type', 'text/plain; charset=utf-8').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send(text);

    scope.get('/v1/public/marketing/one-click/:token', limits, async (req, reply) => {
      const token = tokenOf(req);
      if (!TOKEN.test(token)) return plain(reply, 404, 'not found');
      return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').redirect(`/descadastro/${token}`, 303);
    });

    scope.post('/v1/public/marketing/one-click/:token', limits, async (req, reply) => {
      const token = tokenOf(req);
      const body = req.body as Record<string, string> | null;
      if (!TOKEN.test(token)) return plain(reply, 404, 'not found');
      if (body?.['List-Unsubscribe'] !== 'One-Click') return plain(reply, 400, 'expected List-Unsubscribe=One-Click');
      try {
        await executeAction(registry.get('marketing.unsubscribe.confirm')!, { token }, {
          services,
          actor: null,
          tenant: { orgId: null, clinicId: null },
          request: { requestId: req.id, ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null, deviceUuid: null },
          locale: ((req as FastifyRequest & { locale?: Locale }).locale ?? 'pt-BR'),
        });
      } catch (error) {
        if (error instanceof AppError && (error.code === 'not_found' || error.code === 'validation_failed')) return plain(reply, 404, 'not found');
        throw error;
      }
      return plain(reply, 200, 'unsubscribed');
    });
    done();
  });
}
