import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import pg from 'pg';

function readPostmasterPid(dataDir: string): number | null {
  try {
    const pid = Number(readFileSync(join(dataDir, 'postmaster.pid'), 'utf8').split('\n')[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export interface PostgresHandle {
  /** Superuser connection URL to the `postgres` maintenance database. */
  readonly adminUrl: string;
  /** Returns a URL for another database on the same server, using the same credentials. */
  urlFor(database: string, user?: { name: string; password: string }): string;
  stop(): Promise<void>;
}

export async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const { port } = addr;
        srv.close(() => resolvePort(port));
      } else reject(new Error('could not allocate a port'));
    });
  });
}

function withDatabase(url: string, database: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  if (user) {
    u.username = encodeURIComponent(user.name);
    u.password = encodeURIComponent(user.password);
  }
  return u.toString();
}

async function embeddedBinDir(): Promise<string> {
  const platformPkg = `@embedded-postgres/${process.platform}-${process.arch}`;
  try {
    const mod = (await import(platformPkg)) as { postgres: string };
    return dirname(mod.postgres);
  } catch (error) {
    throw new Error(
      `PostgreSQL 17 binaries for ${process.platform}-${process.arch} are not installed (${platformPkg}). ` +
        'Set TEST_DATABASE_URL to an existing PostgreSQL 17 server instead.',
      { cause: error },
    );
  }
}

function isRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

/** PostgreSQL refuses to run as root; when tests run as root we drop to the `postgres` system user. */
function runAs(cmd: string, args: string[]): [string, string[]] {
  if (!isRoot()) return [cmd, args];
  return ['runuser', ['-u', 'postgres', '--', cmd, ...args]];
}

function postgresUid(): { uid: number; gid: number } | null {
  if (!isRoot()) return null;
  const uid = Number(execFileSync('id', ['-u', 'postgres']).toString().trim());
  const gid = Number(execFileSync('id', ['-g', 'postgres']).toString().trim());
  return { uid, gid };
}

async function waitForPostgres(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
      await client.query('select 1');
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error(`PostgreSQL did not become ready: ${String(lastError)}`);
}

export interface StartPostgresOptions {
  /** Directory for the data files; a temporary directory is used when omitted. */
  dataDir?: string;
  port?: number;
  /** Keep the data directory after stop (used by the local dev services). */
  persistent?: boolean;
}

/**
 * Connects to TEST_DATABASE_URL when set (CI service container), otherwise starts a
 * private PostgreSQL 17 cluster from the embedded binaries on a free port.
 */
export async function startPostgres(options: StartPostgresOptions = {}): Promise<PostgresHandle> {
  const external = process.env.TEST_DATABASE_URL;
  if (external && !options.dataDir) {
    await waitForPostgres(external);
    return {
      adminUrl: external,
      urlFor: (db, user) => withDatabase(external, db, user),
      stop: () => Promise.resolve(),
    };
  }

  const bin = await embeddedBinDir();
  for (const f of readdirSync(bin)) {
    const p = join(bin, f);
    if ((statSync(p).mode & 0o111) === 0) chmodSync(p, 0o755);
  }
  const root = options.dataDir ?? mkdtempSync(join(tmpdir(), 'af-pg-'));
  const dataDir = join(root, 'data');
  const socketDir = join(root, 'sock');
  mkdirSync(socketDir, { recursive: true });
  const owner = postgresUid();
  if (owner) {
    chownSync(root, owner.uid, owner.gid);
    chownSync(socketDir, owner.uid, owner.gid);
    chmodSync(root, 0o755);
  }
  const port = options.port ?? (await freePort());
  if (!existsSync(join(dataDir, 'PG_VERSION'))) {
    const [cmd, args] = runAs(join(bin, 'initdb'), [
      '-D',
      dataDir,
      '-U',
      'postgres',
      '--auth=trust',
      '-E',
      'UTF8',
      '--locale=C.UTF-8',
      '--no-sync',
    ]);
    execFileSync(cmd, args, { stdio: 'pipe' });
  }
  const [cmd, args] = runAs(join(bin, 'postgres'), [
    '-D',
    dataDir,
    '-p',
    String(port),
    '-k',
    socketDir,
    '-c',
    'listen_addresses=127.0.0.1',
    '-c',
    'fsync=off',
    '-c',
    'synchronous_commit=off',
    '-c',
    'full_page_writes=off',
    '-c',
    'max_connections=300',
    '-c',
    'shared_buffers=256MB',
    '-c',
    'work_mem=16MB',
  ]);
  const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: false });
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => {
    stderr += d.toString();
    if (stderr.length > 20_000) stderr = stderr.slice(-10_000);
  });
  const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
  try {
    await waitForPostgres(adminUrl);
  } catch (error) {
    child.kill('SIGKILL');
    throw new Error(`${String(error)}\n${stderr}`);
  }
  return {
    adminUrl,
    urlFor: (db, user) => withDatabase(adminUrl, db, user),
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        // Signal the postmaster itself: when started through runuser, the wrapper does not
        // forward signals. SIGINT = "fast" shutdown.
        const postmasterPid = readPostmasterPid(dataDir);
        if (postmasterPid) {
          try {
            process.kill(postmasterPid, 'SIGINT');
          } catch {
            child.kill('SIGINT');
          }
        } else child.kill('SIGINT');
        await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      if (!options.persistent && !options.dataDir) rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Creates a fresh database (dropping any previous one with the same name). */
export async function createDatabase(adminUrl: string, name: string): Promise<void> {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`unsafe database name: ${name}`);
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`drop database if exists ${name} with (force)`);
    await client.query(`create database ${name}`);
  } finally {
    await client.end();
  }
}

export async function dropDatabase(adminUrl: string, name: string): Promise<void> {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`unsafe database name: ${name}`);
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`drop database if exists ${name} with (force)`);
  } finally {
    await client.end();
  }
}
