/**
 * `pnpm dev:services` — local PostgreSQL 17 and Valkey without Docker (development only).
 * - PostgreSQL 17 from the embedded binaries, data kept in .tmp/pg (port 54329)
 * - valkey-server or redis-server on port 63799, data in memory
 * - runs the migrations, creates the af_api login role, and writes apps/api/.env,
 *   apps/worker/.env and apps/web/.env.local with freshly generated development keys
 *   (only when the files do not exist yet).
 * Keep it running in its own terminal; Ctrl-C stops both servers.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import pg from 'pg';
import { migrate } from '../packages/db/src/migrate';
import { startPostgres } from '../packages/testing/src/postgres';

const root = resolve(import.meta.dirname, '..');
const tmp = resolve(root, '.tmp');
mkdirSync(tmp, { recursive: true });
const PG_PORT = Number(process.env.DEV_PG_PORT ?? 54329);
const REDIS_PORT = Number(process.env.DEV_REDIS_PORT ?? 63799);
const APP_USER = { name: 'af_api', password: 'af_api_dev_password' };

const keysFile = resolve(tmp, 'dev-keys.json');
const keys = existsSync(keysFile)
  ? (JSON.parse(readFileSync(keysFile, 'utf8')) as Record<string, string>)
  : { kek: randomBytes(32).toString('base64'), blind: randomBytes(32).toString('base64'), secret: randomBytes(32).toString('base64'), metrics: randomBytes(16).toString('hex') };
writeFileSync(keysFile, JSON.stringify(keys, null, 2), { mode: 0o600 });

const pgHandle = await startPostgres({ dataDir: resolve(tmp, 'pg'), port: PG_PORT, persistent: true });
const admin = new pg.Client({ connectionString: pgHandle.adminUrl });
await admin.connect();
const exists = await admin.query(`select 1 from pg_database where datname = 'altera'`);
if (!exists.rowCount) await admin.query('create database altera');
await admin.end();
const adminUrl = pgHandle.urlFor('altera');
const result = await migrate({ adminUrl, appUser: APP_USER, log: (l) => console.log(`[migrate] ${l}`) });
console.log(`[dev-services] PostgreSQL 17 on ${PG_PORT} (${result.applied.length} new migration(s))`);

const redisBin = ['valkey-server', 'redis-server'].find((b) => {
  try {
    execFileSync('which', [b], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
});
const redis = redisBin ? spawn(redisBin, ['--port', String(REDIS_PORT), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'], { stdio: 'ignore' }) : null;
console.log(redis ? `[dev-services] ${redisBin} on ${REDIS_PORT}` : '[dev-services] no valkey-server/redis-server found: start Valkey yourself');

const databaseUrl = `postgres://${APP_USER.name}:${APP_USER.password}@127.0.0.1:${PG_PORT}/altera`;
const shared = [
  'NODE_ENV=development',
  `DATABASE_URL=${databaseUrl}`,
  `DATABASE_ADMIN_URL=${adminUrl}`,
  `REDIS_URL=redis://127.0.0.1:${REDIS_PORT}`,
  'PUBLIC_APP_URL=http://localhost:3000',
  `ENCRYPTION_KEKS=dev-kek:${keys.kek}`,
  'ENCRYPTION_ACTIVE_KEK=dev-kek',
  `BLIND_INDEX_KEY=${keys.blind}`,
  `SECRET_KEY=${keys.secret}`,
  'LOG_LEVEL=info',
  // Build 2: object storage (MinIO, e.g. `docker run -p 9000:9000 bitnamilegacy/minio`), the
  // EICAR-only development scanner, and the AI/push keys you add yourself (never committed).
  'S3_ENDPOINT=http://127.0.0.1:9000',
  'S3_BUCKET=altera-dev',
  'S3_ACCESS_KEY=minioadmin',
  'S3_SECRET_KEY=minioadmin',
  'S3_SSE=none',
  'CLAMAV_URL=development',
  'PORTAL_URL=http://localhost:3001',
];
const files: [string, string[]][] = [
  ['apps/api/.env', [...shared, 'API_PORT=4000', 'WEBAUTHN_RP_ID=localhost', 'WEBAUTHN_ORIGINS=http://localhost:3000', 'COOKIE_SECURE=false', `METRICS_TOKEN=${keys.metrics}`]],
  ['apps/worker/.env', [...shared, 'MAIL_TRANSPORT=file', `MAIL_OUTBOX_DIR=${resolve(tmp, 'mail')}`, 'MAIL_FROM=no-reply@localhost', 'WORKER_HEALTH_PORT=4100']],
  ['apps/web/.env.local', ['API_INTERNAL_URL=http://127.0.0.1:4000', 'NEXT_PUBLIC_APP_URL=http://localhost:3000']],
];
for (const [file, lines] of files) {
  const path = resolve(root, file);
  if (!existsSync(path)) {
    mkdirSync(resolve(path, '..'), { recursive: true });
    writeFileSync(path, `${lines.join('\n')}\n`, { mode: 0o600 });
    console.log(`[dev-services] wrote ${file}`);
  }
}
console.log('[dev-services] ready. Next: pnpm db:seed (once), then pnpm dev');

const stop = async () => {
  redis?.kill('SIGTERM');
  await pgHandle.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
await new Promise(() => undefined);
