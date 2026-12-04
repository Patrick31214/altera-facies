import { openExportDownload } from '@af/core';
import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/**
 * LGPD: transport routes that are not JSON actions.
 *
 * `GET /v1/lgpd/exports/:exportId/download` streams a patient's data export. The address is
 * signed and lives a few minutes; it is issued only by `lgpd.exports.download` (staff, recent
 * second factor) or `lgpd.portal.exports.download` (the patient, after a one-time code). The file
 * is decrypted on the fly and never cached.
 */
export async function register(app: FastifyInstance, opts: Build2RouteOptions): Promise<void> {
  const { services } = opts;
  await app.register((scope, _o, done) => {
    scope.get<{ Params: { exportId: string }; Querystring: { v?: string; exp?: string; sig?: string } }>(
      '/v1/lgpd/exports/:exportId/download',
      { config: { rateLimit: { max: 30, timeWindow: 60_000 } } },
      async (req, reply) => {
        const file = await openExportDownload(services, req.params.exportId, req.query, {
          ip: req.ip,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
          requestId: req.id,
        });
        return reply
          .header('content-type', 'application/zip')
          .header('content-length', String(file.byteSize))
          .header('content-disposition', `attachment; filename="${file.fileName}"`)
          .header('cache-control', 'no-store')
          .header('referrer-policy', 'no-referrer')
          .header('x-content-type-options', 'nosniff')
          .header('content-security-policy', "default-src 'none'; sandbox")
          .header('x-robots-tag', 'noindex')
          .send(file.stream);
      },
    );
    done();
  });
}
