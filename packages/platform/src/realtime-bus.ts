import { Redis } from 'ioredis';
import type { RealtimeEvent, RealtimePublisher } from '@af/core';

/**
 * Realtime fan-out through Valkey pub/sub: any process (API or worker) publishes; every API
 * process subscribes and forwards to its WebSocket clients. One Valkey channel per realtime
 * channel name, under the `af:rt:` prefix.
 */
export const BUS_PREFIX = 'af:rt:';

export class ValkeyRealtimePublisher implements RealtimePublisher {
  constructor(private readonly redis: Redis) {}
  async publish(channel: string, event: RealtimeEvent): Promise<void> {
    await this.redis.publish(BUS_PREFIX + channel, JSON.stringify({ ...event, at: new Date().toISOString() }));
  }
}

export class ValkeyRealtimeSubscriber {
  private readonly sub: Redis;
  private readonly handlers = new Map<string, Set<(event: RealtimeEvent & { at: string }) => void>>();

  constructor(url: string) {
    this.sub = new Redis(url, { maxRetriesPerRequest: null, enableOfflineQueue: true, lazyConnect: false });
    this.sub.on('messageBuffer', (channel: Buffer, message: Buffer) => {
      const name = channel.toString().slice(BUS_PREFIX.length);
      const set = this.handlers.get(name);
      if (!set) return;
      let parsed: RealtimeEvent & { at: string };
      try {
        parsed = JSON.parse(message.toString()) as RealtimeEvent & { at: string };
      } catch {
        return;
      }
      for (const h of set) h(parsed);
    });
  }

  async subscribe(channel: string, handler: (event: RealtimeEvent & { at: string }) => void): Promise<() => Promise<void>> {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      await this.sub.subscribe(BUS_PREFIX + channel);
    }
    set.add(handler);
    return async () => {
      const s = this.handlers.get(channel);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) {
        this.handlers.delete(channel);
        await this.sub.unsubscribe(BUS_PREFIX + channel).catch(() => undefined);
      }
    };
  }

  get channelCount(): number {
    return this.handlers.size;
  }

  close(): Promise<void> {
    this.handlers.clear();
    this.sub.disconnect();
    return Promise.resolve();
  }
}
