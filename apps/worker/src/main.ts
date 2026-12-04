import { createServer } from 'node:http';
import closeWithGrace from 'close-with-grace';
import pino from 'pino';
import { BRAND_NAME, brandSlug } from '@af/config/brand';
import { loadWorkerEnv } from './env';
import { createWorkerRuntime } from './runtime';

const env = loadWorkerEnv();
const log = pino({ level: env.LOG_LEVEL, base: { service: `${brandSlug(BRAND_NAME)}-worker` }, timestamp: pino.stdTimeFunctions.isoTime });
const runtime = await createWorkerRuntime(env, log);
await runtime.jobs.start();

// Liveness/readiness for the container healthcheck.
const health = createServer((req, res) => {
  // Build 6A: /ready answers like /health (the queues are reachable): every service has both.
  if (req.url === '/ready') req.url = '/health';
  if (req.url === '/health') {
    void runtime.queues
      .counts()
      .then((counts) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', queues: counts }));
      })
      .catch(() => {
        res.writeHead(503);
        res.end('{"status":"unavailable"}');
      });
    return;
  }
  res.writeHead(404);
  res.end();
});
health.listen(env.WORKER_HEALTH_PORT, '0.0.0.0');
log.info({ port: env.WORKER_HEALTH_PORT }, 'worker started');

closeWithGrace({ delay: 30_000 }, async ({ err }) => {
  if (err) log.error({ err }, 'shutting down after an error');
  health.close();
  await runtime.close();
});
