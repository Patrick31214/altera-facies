import pg from 'pg';

export interface Listener {
  close(): Promise<void>;
}

/**
 * LISTENs on a channel with automatic reconnection. Used for instant permission-cache
 * invalidation across every API and worker process (see migration 0003).
 * `onReconnect` fires after a reconnect, because notifications may have been missed:
 * callers drop their whole cache then.
 */
export function listen(
  url: string,
  channel: string,
  onPayload: (payload: string) => void,
  onReconnect: () => void = () => undefined,
  onError: (error: unknown) => void = () => undefined,
): Listener {
  if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error(`unsafe channel name ${channel}`);
  let client: pg.Client | null = null;
  let closed = false;
  let attempt = 0;
  let first = true;

  const connect = async (): Promise<void> => {
    if (closed) return;
    const c = new pg.Client({ connectionString: url, application_name: 'altera-listen' });
    c.on('notification', (msg) => {
      if (msg.channel === channel) onPayload(msg.payload ?? '*');
    });
    c.on('error', (error) => {
      onError(error);
      scheduleReconnect();
    });
    c.on('end', () => {
      if (!closed) scheduleReconnect();
    });
    try {
      await c.connect();
      await c.query(`listen ${channel}`);
      client = c;
      attempt = 0;
      if (!first) onReconnect();
      first = false;
    } catch (error) {
      onError(error);
      await c.end().catch(() => undefined);
      scheduleReconnect();
    }
  };

  let timer: NodeJS.Timeout | null = null;
  const scheduleReconnect = () => {
    if (closed || timer) return;
    client = null;
    attempt += 1;
    const delay = Math.min(30_000, 250 * 2 ** Math.min(attempt, 7));
    timer = setTimeout(() => {
      timer = null;
      void connect();
    }, delay);
    timer.unref();
  };

  void connect();

  return {
    close: async () => {
      closed = true;
      if (timer) clearTimeout(timer);
      if (client) await client.end().catch(() => undefined);
    },
  };
}
