import { execFileSync, spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { freePort } from './postgres';

export interface RedisHandle {
  readonly url: string;
  stop(): Promise<void>;
}

function findServerBinary(): string {
  for (const candidate of ['valkey-server', 'redis-server']) {
    try {
      execFileSync('which', [candidate], { stdio: 'pipe' });
      return candidate;
    } catch {
      // try the next one
    }
  }
  throw new Error('Neither valkey-server nor redis-server is installed; set TEST_REDIS_URL instead.');
}

async function waitForPort(port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () => {
        socket.end();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Valkey did not start on port ${port}`);
}

/** Uses TEST_REDIS_URL when set, otherwise spawns a throwaway in-memory Valkey/Redis server. */
export async function startRedis(): Promise<RedisHandle> {
  const external = process.env.TEST_REDIS_URL;
  if (external) return { url: external, stop: () => Promise.resolve() };
  const port = await freePort();
  const child = spawn(
    findServerBinary(),
    ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'],
    { stdio: 'ignore' },
  );
  await waitForPort(port);
  return {
    url: `redis://127.0.0.1:${port}`,
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
      }
    },
  };
}
