import websocket from '@fastify/websocket';
import { sql } from 'drizzle-orm';
import {
  AppError,
  actorFromToken,
  auditDetached,
  authorizeChannel,
  verifyFileUrl,
  type Actor,
  type Services,
} from '@af/core';
import { isUuid, withContext } from '@af/db';
import { openStoredFile, type ValkeyRealtimeSubscriber } from '@af/platform';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';

/**
 * Build 2 transport routes that are not JSON actions:
 * - `GET /v1/files/{objectId}/content` serves a stored file through a short-lived signed URL
 *   (the capability to obtain the URL is a permission-checked action); every access is audited;
 * - `GET /v1/realtime` is the authenticated, tenant-scoped WebSocket.
 */
export interface PlatformRouteOptions {
  readonly services: Services;
  readonly subscriber: ValkeyRealtimeSubscriber;
  readonly allowedOrigins: readonly string[];
  readonly sessionCookieName: string;
}

const MAX_SUBSCRIPTIONS = 100;
const RECHECK_MS = 30_000;

export async function registerPlatformRoutes(app: FastifyInstance, opts: PlatformRouteOptions): Promise<void> {
  const { services } = opts;

  app.get<{ Params: { objectId: string }; Querystring: { v?: string; exp?: string; sig?: string } }>('/v1/files/:objectId/content', async (req, reply) => {
    const { objectId } = req.params;
    const variant = req.query.v ?? 'original';
    if (!isUuid(objectId) || !/^(original|w\d{2,4}\.(avif|webp))$/.test(variant)) throw new AppError('not_found');
    const verdict = verifyFileUrl(services.config.secretKey, objectId, variant, Number(req.query.exp), req.query.sig ?? '', services.now());
    if (verdict === 'expired') throw new AppError('link_expired');
    if (verdict !== 'ok') throw new AppError('not_found');
    const file = await openStoredFile(services, objectId, variant);
    if (file.object.clinical) {
      await auditDetached(services, {
        action: 'files.content.read',
        outcome: 'success',
        actorType: req.actor ? (req.actor.isFounder ? 'founder' : 'user') : 'system',
        actorUserId: req.actor?.userId ?? null,
        organizationId: file.object.organizationId,
        clinicId: file.object.clinicId,
        targetType: 'stored_object',
        targetId: objectId,
        metadata: { variant, kind: file.object.kind },
        ip: req.ip,
        userAgent: req.headers['user-agent'] ?? null,
        requestId: req.id,
      });
    }
    return reply
      .header('content-type', file.contentType)
      .header('content-length', String(file.byteSize))
      .header('cache-control', 'private, max-age=300')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cross-origin-resource-policy', 'same-site')
      .header('content-disposition', file.contentType.startsWith('image/') || file.contentType.startsWith('video/') || file.contentType.startsWith('audio/') ? 'inline' : 'attachment')
      .send(file.stream);
  });

  await app.register(websocket, { options: { maxPayload: 4096 } });

  app.get('/v1/realtime', { websocket: true }, (socket: WebSocket, req) => {
    const origin = req.headers.origin;
    const actor0 = req.actor;
    const send = (msg: unknown) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
    };
    if ((typeof origin === 'string' && !opts.allowedOrigins.includes(origin)) || !actor0 || actor0.sessionState !== 'active') {
      send({ type: 'error', reason: !actor0 ? 'unauthenticated' : 'forbidden' });
      socket.close(4401, 'unauthenticated');
      return;
    }
    let actor: Actor = actor0;
    const token = req.authMethod === 'bearer' ? (req.headers.authorization ?? '').slice(7).trim() : req.cookies[opts.sessionCookieName];
    const subs = new Map<string, () => Promise<void>>();
    let memberships = new Set<string>();
    const loadMemberships = async () => {
      const r = await withContext(services.db, { scope: 'system' }, (tx) =>
        tx.execute<{ organization_id: string }>(sql`select m.organization_id from memberships m join organizations o on o.id = m.organization_id
          where m.user_id = ${actor.userId} and m.deleted_at is null and m.status = 'active' and o.deleted_at is null and o.status = 'active'`),
      );
      memberships = new Set(r.rows.map((x) => x.organization_id));
    };
    const authorize = async (channel: string) => authorizeChannel(channel, actor.userId, await services.permissions.forUser(actor.userId), (o) => memberships.has(o));
    const ready = loadMemberships();

    // Re-check the session and every subscription regularly (revoked access stops at once at the next check).
    const timer = setInterval(() => {
      void (async () => {
        const fresh = token ? await actorFromToken(services, token, req.authMethod === 'bearer' ? 'mobile' : 'web') : null;
        if (!fresh || fresh.sessionState !== 'active') {
          send({ type: 'error', reason: 'session_expired' });
          socket.close(4401, 'session_expired');
          return;
        }
        actor = fresh;
        await loadMemberships();
        for (const channel of [...subs.keys()]) {
          if (!(await authorize(channel)).ok) {
            await subs.get(channel)?.();
            subs.delete(channel);
            send({ type: 'revoked', channel });
          }
        }
      })().catch(() => socket.close(1011, 'error'));
    }, RECHECK_MS);
    timer.unref();

    socket.on('message', (raw: Buffer) => {
      void (async () => {
        await ready;
        let msg: { type?: string; channel?: string; id?: string };
        try {
          msg = JSON.parse(raw.toString()) as typeof msg;
        } catch {
          send({ type: 'error', reason: 'bad_message' });
          return;
        }
        if (msg.type === 'ping') return send({ type: 'pong', id: msg.id ?? null });
        const channel = typeof msg.channel === 'string' ? msg.channel : '';
        if (msg.type === 'subscribe') {
          if (subs.has(channel)) return send({ type: 'subscribed', channel });
          if (subs.size >= MAX_SUBSCRIPTIONS) return send({ type: 'error', channel, reason: 'too_many_subscriptions' });
          const decision = await authorize(channel);
          if (!decision.ok) return send({ type: 'error', channel, reason: decision.reason });
          const off = await opts.subscriber.subscribe(channel, (event) => send({ type: 'event', channel, event }));
          subs.set(channel, off);
          return send({ type: 'subscribed', channel });
        }
        if (msg.type === 'unsubscribe') {
          await subs.get(channel)?.();
          subs.delete(channel);
          return send({ type: 'unsubscribed', channel });
        }
        send({ type: 'error', reason: 'unknown_type' });
      })().catch(() => send({ type: 'error', reason: 'internal_error' }));
    });
    socket.on('close', () => {
      clearInterval(timer);
      for (const off of subs.values()) void off();
      subs.clear();
    });
    send({ type: 'ready', userId: actor.userId });
  });
}
