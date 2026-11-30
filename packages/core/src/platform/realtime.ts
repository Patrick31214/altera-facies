import type { UserPermissions } from '../permissions/engine';
import type { ScopeTarget } from '../permissions/scope';

/**
 * Realtime: authenticated, tenant-scoped WebSocket channels (apps/api /v1/realtime).
 *
 * Channel names encode their tenant, so a subscription can be authorised from the name alone:
 * - `user:<userId>`                          the person's own events (notifications, AI streams)
 * - `org:<orgId>:<topic>`                    organization-wide topic
 * - `clinic:<orgId>:<clinicId>:<topic>`      one unit's topic (agenda, inbox, stock…)
 * - `record:<orgId>:<clinicId>:<topic>:<id>` one record (a conversation, an incident…)
 *
 * Topics are registered by each module with the permission a subscriber must hold there.
 * Events are published after the transaction commits and fanned out through Valkey pub/sub
 * to every API process. Payloads carry ids and small summaries; clients re-read details
 * through the permission-checked API.
 */
export interface RealtimeEvent {
  readonly type: string;
  readonly data: Record<string, unknown>;
}

export interface RealtimePublisher {
  publish(channel: string, event: RealtimeEvent): Promise<void>;
}

export class MemoryRealtime implements RealtimePublisher {
  readonly published: { channel: string; event: RealtimeEvent }[] = [];
  publish(channel: string, event: RealtimeEvent): Promise<void> {
    this.published.push({ channel, event });
    return Promise.resolve();
  }
}

export interface RealtimeTopic {
  readonly topic: string;
  readonly level: 'org' | 'clinic' | 'record';
  /** Permission the subscriber must hold over the channel's organization/unit. */
  readonly permission: string;
}

const TOPICS = new Map<string, RealtimeTopic>();

export function defineRealtimeTopic(topic: RealtimeTopic): RealtimeTopic {
  if (!/^[a-z][a-z0-9_]*$/.test(topic.topic)) throw new Error(`invalid realtime topic ${topic.topic}`);
  const existing = TOPICS.get(`${topic.level}:${topic.topic}`);
  if (existing && existing.permission !== topic.permission) throw new Error(`realtime topic ${topic.topic} defined twice`);
  TOPICS.set(`${topic.level}:${topic.topic}`, topic);
  return topic;
}

export function realtimeTopics(): RealtimeTopic[] {
  return [...TOPICS.values()];
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const RE = {
  user: new RegExp(`^user:(${UUID})$`),
  org: new RegExp(`^org:(${UUID}):([a-z][a-z0-9_]*)$`),
  clinic: new RegExp(`^clinic:(${UUID}):(${UUID}):([a-z][a-z0-9_]*)$`),
  record: new RegExp(`^record:(${UUID}):(${UUID}):([a-z][a-z0-9_]*):(${UUID})$`),
};

export const userChannel = (userId: string) => `user:${userId}`;
export const orgChannel = (orgId: string, topic: string) => `org:${orgId}:${topic}`;
export const clinicChannel = (orgId: string, clinicId: string, topic: string) => `clinic:${orgId}:${clinicId}:${topic}`;
export const recordChannel = (orgId: string, clinicId: string, topic: string, id: string) => `record:${orgId}:${clinicId}:${topic}:${id}`;

export type ChannelDecision =
  | { readonly ok: true; readonly orgId: string | null; readonly permission: string | null; readonly target: ScopeTarget | null }
  | { readonly ok: false; readonly reason: 'malformed' | 'unknown_topic' | 'not_member' | 'permission_denied' };

/**
 * Decides whether `userId` may subscribe to `channel`. `memberOf(orgId)` is the caller's
 * active membership check (validated memberships, never headers alone).
 */
export function authorizeChannel(channel: string, userId: string, perms: UserPermissions, memberOf: (orgId: string) => boolean): ChannelDecision {
  let m = RE.user.exec(channel);
  if (m) return m[1] === userId ? { ok: true, orgId: null, permission: null, target: null } : { ok: false, reason: 'permission_denied' };
  let orgId: string;
  let target: ScopeTarget;
  let topicKey: string;
  if ((m = RE.org.exec(channel))) {
    orgId = m[1]!;
    target = { kind: 'organization', orgId };
    topicKey = `org:${m[2]!}`;
  } else if ((m = RE.clinic.exec(channel))) {
    orgId = m[1]!;
    target = { kind: 'clinic', orgId, clinicId: m[2]! };
    topicKey = `clinic:${m[3]!}`;
  } else if ((m = RE.record.exec(channel))) {
    orgId = m[1]!;
    target = { kind: 'clinic', orgId, clinicId: m[2]! };
    topicKey = `record:${m[3]!}`;
  } else {
    return { ok: false, reason: 'malformed' };
  }
  const topic = TOPICS.get(topicKey);
  if (!topic) return { ok: false, reason: 'unknown_topic' };
  if (!perms.isFounder && !memberOf(orgId)) return { ok: false, reason: 'not_member' };
  if (!perms.can(topic.permission, target)) return { ok: false, reason: 'permission_denied' };
  return { ok: true, orgId, permission: topic.permission, target };
}
