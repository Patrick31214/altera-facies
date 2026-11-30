import { sql } from 'drizzle-orm';
import { LRUCache } from 'lru-cache';
import { withContext, type Db } from '@af/db';
import { permissionDefinition } from './catalog';
import {
  grantCovers,
  isWellFormedScope,
  targetOfGrantScope,
  type EffectiveGrant,
  type GrantScope,
  type ScopeTarget,
} from './scope';

export type GrantDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unknown_permission' | 'scope_not_allowed' | 'self_service' | 'malformed_scope' | 'no_manage_permission' | 'not_held' | 'expiry_exceeds_own' };

export interface GrantSpec extends GrantScope {
  readonly key: string;
  readonly expiresAt: Date | null;
}

/**
 * A user's effective permissions at one moment. The Founder passes every check by code
 * (law 5); everyone else holds exactly their non-expired grants inside active memberships.
 */
export class UserPermissions {
  constructor(
    readonly userId: string,
    readonly isFounder: boolean,
    readonly grants: readonly EffectiveGrant[],
    private readonly now: () => Date = () => new Date(),
  ) {}

  private live(): EffectiveGrant[] {
    const now = this.now().getTime();
    return this.grants.filter((g) => g.expiresAt === null || g.expiresAt.getTime() > now);
  }

  /** The grant that authorises `key` on `target`, or null. Self-service keys only apply to 'self'. */
  authorizingGrant(key: string, target: ScopeTarget): EffectiveGrant | 'founder' | 'self_service' | null {
    const def = permissionDefinition(key);
    if (!def) return null;
    if (def.selfService) return target.kind === 'self' ? 'self_service' : null;
    if (target.kind === 'self') return null;
    if (this.isFounder) return 'founder';
    return this.live().find((g) => g.key === key && grantCovers(g, target, this.userId)) ?? null;
  }

  can(key: string, target: ScopeTarget): boolean {
    return this.authorizingGrant(key, target) !== null;
  }

  /** Does the user hold `key` anywhere (any scope)? Used to show or hide UI entries. */
  holdsAnywhere(key: string): boolean {
    const def = permissionDefinition(key);
    if (!def) return false;
    if (def.selfService || this.isFounder) return true;
    return this.live().some((g) => g.key === key);
  }

  /** The scopes where `key` is held: used to filter lists in a single query (no N+1). */
  reach(key: string): PermissionReach {
    if (this.isFounder) return { platform: true, orgIds: new Set(), clinics: new Set(), ownOrgIds: new Set() };
    const reach: PermissionReach = { platform: false, orgIds: new Set(), clinics: new Set(), ownOrgIds: new Set() };
    for (const g of this.live()) {
      if (g.key !== key) continue;
      // Scope shapes are guaranteed by the grants_scope_shape check constraint.
      if (g.scopeType === 'platform') reach.platform = true;
      else if (g.scopeType === 'organization') reach.orgIds.add(g.orgId as string);
      else if (g.scopeType === 'clinic') reach.clinics.add(g.clinicId as string);
      else reach.ownOrgIds.add(g.orgId as string);
    }
    return reach;
  }

  /**
   * Law 6: you can grant only permissions you hold, within scopes you hold, and only if you
   * may manage grants there. An expiring grant can only be passed on with an expiry no later
   * than your own.
   */
  canGrant(spec: GrantSpec): GrantDecision {
    const def = permissionDefinition(spec.key);
    if (!def) return { ok: false, reason: 'unknown_permission' };
    if (def.selfService) return { ok: false, reason: 'self_service' };
    if (!def.allowedScopes.includes(spec.scopeType)) return { ok: false, reason: 'scope_not_allowed' };
    if (!isWellFormedScope(spec)) return { ok: false, reason: 'malformed_scope' };
    if (this.isFounder) return { ok: true };
    const target = targetOfGrantScope(spec);
    const manage = this.authorizingGrant('team.grant.manage', target);
    if (!manage) return { ok: false, reason: 'no_manage_permission' };
    const covering = this.live().filter((g) => g.key === spec.key && grantCovers(g, target, this.userId));
    if (covering.length === 0) return { ok: false, reason: 'not_held' };
    if (covering.some((g) => g.expiresAt === null)) return { ok: true };
    const latest = Math.max(...covering.map((g) => (g.expiresAt as Date).getTime()));
    if (spec.expiresAt === null || spec.expiresAt.getTime() > latest) return { ok: false, reason: 'expiry_exceeds_own' };
    return { ok: true };
  }
}

export interface PermissionReach {
  platform: boolean;
  orgIds: Set<string>;
  clinics: Set<string>;
  ownOrgIds: Set<string>;
}

interface GrantRow extends Record<string, unknown> {
  id: string;
  permission_key: string;
  scope_type: EffectiveGrant['scopeType'];
  organization_id: string | null;
  clinic_id: string | null;
  expires_at: Date | null;
}

export interface PermissionEngineOptions {
  readonly cacheSize?: number;
  /** Safety TTL; correctness comes from LISTEN-based invalidation. */
  readonly ttlMs?: number;
  readonly now?: () => Date;
}

/**
 * Loads and caches effective permissions. Invalidation is instant: database triggers NOTIFY
 * `af_perm_invalidate` on any change to grants, memberships, units, organizations or users,
 * and every process calls `invalidate()` (see @af/db listen()).
 */
export class PermissionEngine {
  private readonly cache: LRUCache<string, UserPermissions>;
  private founderUserId: string | null | undefined;
  private founderCheckedAt = 0;
  private generation = 0;
  private readonly now: () => Date;

  constructor(
    private readonly db: Db,
    options: PermissionEngineOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.cache = new LRUCache({ max: options.cacheSize ?? 20_000, ttl: options.ttlMs ?? 5 * 60_000 });
  }

  /** The Founder's user id (immutable once bootstrapped; re-checked every 5 s until then). */
  async founderId(): Promise<string | null> {
    if (this.founderUserId) return this.founderUserId;
    if (this.founderUserId === null && Date.now() - this.founderCheckedAt < 5_000) return null;
    const rows = await withContext(this.db, { scope: 'system' }, (tx) =>
      tx.execute<{ user_id: string }>(sql`select user_id from founder where singleton`),
    );
    this.founderUserId = rows.rows[0]?.user_id ?? null;
    this.founderCheckedAt = Date.now();
    return this.founderUserId;
  }

  async isFounder(userId: string): Promise<boolean> {
    return (await this.founderId()) === userId;
  }

  async forUser(userId: string): Promise<UserPermissions> {
    const cached = this.cache.get(userId);
    if (cached) return cached;
    const generation = this.generation;
    const isFounder = await this.isFounder(userId);
    const result = await withContext(this.db, { scope: 'system' }, (tx) =>
      tx.execute<GrantRow>(sql`
        select g.id, g.permission_key, g.scope_type, g.organization_id, g.clinic_id, g.expires_at
        from grants g
        join users u on u.id = g.user_id and u.status = 'active' and u.deleted_at is null
        left join memberships m on m.organization_id = g.organization_id and m.user_id = g.user_id
          and m.deleted_at is null and m.status = 'active'
        left join organizations o on o.id = g.organization_id
        left join clinics c on c.id = g.clinic_id
        where g.user_id = ${userId}
          and g.deleted_at is null
          and (g.expires_at is null or g.expires_at > now())
          and (g.scope_type = 'platform'
               or (m.id is not null and o.deleted_at is null and o.status = 'active'))
          and (g.clinic_id is null or (c.deleted_at is null and c.status = 'active'))`),
    );
    const grants: EffectiveGrant[] = result.rows.map((r) => ({
      id: r.id,
      key: r.permission_key,
      scopeType: r.scope_type,
      orgId: r.organization_id,
      clinicId: r.clinic_id,
      expiresAt: r.expires_at ? new Date(r.expires_at) : null,
    }));
    const perms = new UserPermissions(userId, isFounder, grants, this.now);
    // Do not cache a result computed across an invalidation (it may already be stale).
    if (generation === this.generation) this.cache.set(userId, perms);
    return perms;
  }

  /** Drops one user's cached permissions, or everyone's with '*'. */
  invalidate(userIdOrAll: string): void {
    this.generation++;
    if (this.founderUserId === null) this.founderUserId = undefined;
    if (userIdOrAll === '*') this.cache.clear();
    else this.cache.delete(userIdOrAll);
  }

  get size(): number {
    return this.cache.size;
  }
}
