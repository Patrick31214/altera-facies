import {
  WEBHOOK_JOB,
  configureWhatsApp,
  receiveWhatsAppWebhook,
  registerMediaPipeline,
  verifyWebhookSubscription,
  whatsAppConfigFromEnv,
} from '@af/core';
import { ClamdScanner, DevelopmentScanner, processImage } from '@af/platform';
import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';

/**
 * WhatsApp Cloud API webhooks (Meta → us). The signature `X-Hub-Signature-256` is verified over
 * the exact bytes, the payload is stored encrypted (deduplicated) and handed to the worker, which
 * applies it idempotently. GET answers Meta's subscription handshake with the verify token.
 * Also registers the file pipeline (scanner, image processing) for media patients send from the
 * portal (Care AI photos).
 */
export async function register(app: FastifyInstance, opts: Build2RouteOptions): Promise<void> {
  const { services } = opts;
  configureWhatsApp(whatsAppConfigFromEnv(process.env));
  const clamav = process.env.CLAMAV_URL ?? 'development';
  const scanner = clamav === 'development' ? new DevelopmentScanner() : ClamdScanner.fromUrl(clamav);
  registerMediaPipeline({ scan: (s) => scanner.scan(s), processImage });

  await app.register((scope, _o, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 3 * 1024 * 1024 }, (_req, body, next) =>
      next(null, body),
    );
    scope.get(
      '/v1/webhooks/whatsapp',
      { config: { rateLimit: { max: 60, timeWindow: 60_000 } } },
      async (req, reply) => {
        const challenge = verifyWebhookSubscription(req.query as Record<string, unknown>);
        return reply.status(200).type('text/plain').send(challenge);
      },
    );
    scope.post(
      '/v1/webhooks/whatsapp',
      { config: { rateLimit: { max: 3000, timeWindow: 60_000 } } },
      async (req, reply) => {
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const signature = req.headers['x-hub-signature-256'];
        const { eventId, duplicate } = await receiveWhatsAppWebhook(
          services,
          raw,
          typeof signature === 'string' ? signature : null,
        );
        if (!duplicate) await services.jobs.enqueue(WEBHOOK_JOB, { eventId });
        return reply.status(200).send({ received: true, duplicate });
      },
    );
    done();
  });
}
