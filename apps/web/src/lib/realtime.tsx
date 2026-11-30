'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * One authenticated WebSocket per tab (`/v1/realtime`, session cookie), shared by every
 * component. Reconnects with backoff, re-subscribes after reconnect, and drops channels the
 * server revoked. Handlers receive `{ type, data, at }` events.
 */
export interface RealtimeEvent {
  readonly type: string;
  readonly data: Record<string, unknown>;
  readonly at?: string;
}
type Handler = (event: RealtimeEvent) => void;

class RealtimeClient {
  private ws: WebSocket | null = null;
  private readonly handlers = new Map<string, Set<Handler>>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  start() {
    this.closed = false;
    this.connect();
  }

  private connect() {
    if (this.closed || typeof window === 'undefined') return;
    const url = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/v1/realtime`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      for (const channel of this.handlers.keys()) ws.send(JSON.stringify({ type: 'subscribe', channel }));
    };
    ws.onmessage = (m: MessageEvent<string>) => {
      let msg: { type: string; channel?: string; event?: RealtimeEvent };
      try {
        msg = JSON.parse(m.data) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === 'event' && msg.channel && msg.event) for (const h of this.handlers.get(msg.channel) ?? []) h(msg.event);
    };
    ws.onclose = (e) => {
      this.ws = null;
      if (this.closed || e.code === 4401) return;
      const delay = Math.min(30_000, 500 * 2 ** this.retry++) * (0.5 + Math.random() / 2);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  subscribe(channel: string, handler: Handler): () => void {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'subscribe', channel }));
    }
    set.add(handler);
    return () => {
      const s = this.handlers.get(channel);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) {
        this.handlers.delete(channel);
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'unsubscribe', channel }));
      }
    };
  }

  stop() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }
}

const Ctx = createContext<RealtimeClient | null>(null);

export function RealtimeProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [client] = useState(() => new RealtimeClient());
  useEffect(() => {
    if (!enabled) return;
    client.start();
    return () => client.stop();
  }, [enabled, client]);
  return <Ctx.Provider value={enabled ? client : null}>{children}</Ctx.Provider>;
}

/** Subscribes while mounted. `channel` null = nothing. */
export function useChannel(channel: string | null, handler: Handler): void {
  const client = useContext(Ctx);
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!client || !channel) return;
    return client.subscribe(channel, (e) => ref.current(e));
  }, [client, channel]);
}
