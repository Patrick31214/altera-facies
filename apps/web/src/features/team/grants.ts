import type { Session } from '@/lib/session';
import type { CatalogItem, Role, ScopeType, TeamSpace } from './types';

/**
 * Per-permission grant editing (pure functions, shared by the invite form and the member editor).
 *
 * A permission is either off or on at one *level* (platform, organization, unit or own records);
 * the unit and own levels can cover several units. The grantability checks mirror law 6 as the
 * engine in packages/core applies it — hints only: the API re-checks everything and answers
 * `cannot_grant` when a grant is not allowed.
 */

export interface GrantSpecInput {
  permissionKey: string;
  scopeType: ScopeType;
  clinicId: string | null;
  expiresAt?: string | null;
}

export interface ExistingGrant {
  readonly key: string;
  readonly scopeType: ScopeType;
  readonly clinicId: string | null;
  readonly expiresAt: string | null;
}

export interface PermState {
  readonly level: ScopeType;
  /** Units for the unit level (never empty) and the own level (empty = the whole organization). */
  readonly units: readonly string[];
}

export type EditorState = Readonly<Record<string, PermState | undefined>>;

export interface GrantContext {
  readonly session: Session | null;
  readonly space: TeamSpace;
  readonly orgId: string | null;
}

const RANK: Record<ScopeType, number> = { platform: 0, organization: 1, clinic: 2, own: 3 };

export const tokenOf = (scopeType: ScopeType, clinicId: string | null) =>
  clinicId ? `${scopeType}:${clinicId}` : scopeType;
const grantKey = (key: string, scopeType: ScopeType, clinicId: string | null) =>
  `${key}|${tokenOf(scopeType, clinicId)}`;

type Target =
  | { kind: 'platform' }
  | { kind: 'organization'; orgId: string }
  | { kind: 'clinic'; orgId: string; clinicId: string };

function targetOf(ctx: GrantContext, scopeType: ScopeType, clinicId: string | null): Target | null {
  if (scopeType === 'platform') return { kind: 'platform' };
  if (!ctx.orgId) return null;
  if (scopeType === 'organization') return { kind: 'organization', orgId: ctx.orgId };
  if (scopeType === 'clinic') return clinicId ? { kind: 'clinic', orgId: ctx.orgId, clinicId } : null;
  // An own-records grant for someone else needs power over the organization or that unit.
  return clinicId
    ? { kind: 'clinic', orgId: ctx.orgId, clinicId }
    : { kind: 'organization', orgId: ctx.orgId };
}

type SessionGrant = Session['grants'][number];

function covers(g: SessionGrant, t: Target): boolean {
  if (g.scopeType === 'platform') return true;
  if (t.kind === 'platform') return false;
  if (g.scopeType === 'organization') return g.organizationId === t.orgId;
  if (t.kind === 'clinic')
    return g.scopeType === 'clinic' && g.organizationId === t.orgId && g.clinicId === t.clinicId;
  return false;
}

/** May the current person grant (or take away) `key` at this scope? Mirrors UserPermissions.canGrant. */
export function canGrant(
  ctx: GrantContext,
  item: Pick<CatalogItem, 'key' | 'allowedScopes'>,
  scopeType: ScopeType,
  clinicId: string | null,
): boolean {
  if (!item.allowedScopes.includes(scopeType)) return false;
  if ((ctx.space === 'platform') !== (scopeType === 'platform')) return false;
  const session = ctx.session;
  if (!session) return false;
  const target = targetOf(ctx, scopeType, clinicId);
  if (!target) return false;
  if (session.user.isFounder) return true;
  const now = Date.now();
  const live = session.grants.filter((g) => !g.expiresAt || new Date(g.expiresAt).getTime() > now);
  if (!live.some((g) => g.key === 'team.grant.manage' && covers(g, target))) return false;
  // A new grant never expires, so the person needs a non-expiring grant that covers it.
  return live.some((g) => g.key === item.key && g.expiresAt === null && covers(g, target));
}

/** The levels a permission can take in this space, in display order. */
export function levelsOf(item: Pick<CatalogItem, 'allowedScopes'>, space: TeamSpace): ScopeType[] {
  return (['platform', 'organization', 'clinic', 'own'] as const).filter(
    (s) => item.allowedScopes.includes(s) && (space === 'platform' ? s === 'platform' : s !== 'platform'),
  );
}

/** Is at least one choice inside this level grantable? */
export function levelGrantable(
  ctx: GrantContext,
  item: CatalogItem,
  level: ScopeType,
  unitIds: readonly string[],
): boolean {
  if (level === 'clinic') return unitIds.some((u) => canGrant(ctx, item, 'clinic', u));
  if (level === 'own')
    return canGrant(ctx, item, 'own', null) || unitIds.some((u) => canGrant(ctx, item, 'own', u));
  return canGrant(ctx, item, level, null);
}

/** Builds the editor state from a member's current grants. Grants at other levels of the same permission are kept as extras. */
export function stateFromGrants(grants: readonly ExistingGrant[]): {
  state: EditorState;
  extras: ExistingGrant[];
} {
  const byKey = new Map<string, ExistingGrant[]>();
  for (const g of grants) byKey.set(g.key, [...(byKey.get(g.key) ?? []), g]);
  const state: Record<string, PermState> = {};
  const extras: ExistingGrant[] = [];
  for (const [key, list] of byKey) {
    const level = list.reduce<ScopeType>(
      (best, g) => (RANK[g.scopeType] < RANK[best] ? g.scopeType : best),
      'own',
    );
    const atLevel = list.filter((g) => g.scopeType === level);
    let units: string[] = [];
    if (level === 'clinic') units = atLevel.map((g) => g.clinicId).filter((c): c is string => !!c);
    if (level === 'own')
      units = atLevel.some((g) => g.clinicId === null) ? [] : atLevel.map((g) => g.clinicId as string);
    state[key] = { level, units };
    for (const g of list) {
      // An organization-wide own grant already covers own grants restricted to one unit.
      const kept = g.scopeType === level && !(level === 'own' && units.length === 0 && g.clinicId !== null);
      if (!kept) extras.push(g);
    }
  }
  return { state, extras };
}

/** The grant list the API receives for an editor state (existing expiries are preserved). */
export function specsFromState(
  state: EditorState,
  extras: readonly ExistingGrant[] = [],
  existing: readonly ExistingGrant[] = [],
): GrantSpecInput[] {
  const expiry = new Map(existing.map((g) => [grantKey(g.key, g.scopeType, g.clinicId), g.expiresAt]));
  const out: GrantSpecInput[] = [];
  const push = (permissionKey: string, scopeType: ScopeType, clinicId: string | null) => {
    out.push({
      permissionKey,
      scopeType,
      clinicId,
      expiresAt: expiry.get(grantKey(permissionKey, scopeType, clinicId)) ?? null,
    });
  };
  for (const [key, s] of Object.entries(state)) {
    if (!s) continue;
    if (s.level === 'clinic') for (const u of s.units) push(key, 'clinic', u);
    else if (s.level === 'own' && s.units.length) for (const u of s.units) push(key, 'own', u);
    else push(key, s.level, null);
  }
  for (const g of extras) push(g.key, g.scopeType, g.clinicId);
  return out;
}

/** Tokens ("clinic:<id>", "organization"…) per permission, for comparing and locking. */
export function tokensOf(
  specs: readonly { permissionKey: string; scopeType: ScopeType; clinicId: string | null }[],
): Set<string> {
  return new Set(specs.map((s) => grantKey(s.permissionKey, s.scopeType, s.clinicId)));
}

export const specToken = (key: string, scopeType: ScopeType, clinicId: string | null) =>
  grantKey(key, scopeType, clinicId);

/** A sensible level when a permission is switched on: the person's units, else the organization, else own records. */
export function defaultState(
  ctx: GrantContext,
  item: CatalogItem,
  preferredUnits: readonly string[],
  allUnits: readonly string[],
): PermState | null {
  const levels = levelsOf(item, ctx.space);
  if (ctx.space === 'platform')
    return levels.includes('platform') && canGrant(ctx, item, 'platform', null)
      ? { level: 'platform', units: [] }
      : null;
  if (levels.includes('clinic')) {
    const preferred = preferredUnits.filter((u) => canGrant(ctx, item, 'clinic', u));
    if (preferred.length) return { level: 'clinic', units: preferred };
  }
  if (levels.includes('organization') && canGrant(ctx, item, 'organization', null))
    return { level: 'organization', units: [] };
  if (levels.includes('clinic')) {
    const any = allUnits.find((u) => canGrant(ctx, item, 'clinic', u));
    if (any) return { level: 'clinic', units: [any] };
  }
  if (levels.includes('own')) {
    if (canGrant(ctx, item, 'own', null)) return { level: 'own', units: [] };
    const unit = [...preferredUnits, ...allUnits].find((u) => canGrant(ctx, item, 'own', u));
    if (unit) return { level: 'own', units: [unit] };
  }
  return null;
}

/** The state a level change leads to (keeping the units that still make sense). */
export function switchLevel(
  ctx: GrantContext,
  item: CatalogItem,
  current: PermState,
  level: ScopeType,
  preferredUnits: readonly string[],
  allUnits: readonly string[],
): PermState {
  if (level === 'clinic') {
    const keep = current.units.filter((u) => canGrant(ctx, item, 'clinic', u));
    const pref = preferredUnits.filter((u) => canGrant(ctx, item, 'clinic', u));
    const first = allUnits.find((u) => canGrant(ctx, item, 'clinic', u));
    return { level, units: keep.length ? keep : pref.length ? pref : first ? [first] : [] };
  }
  if (level === 'own') {
    if (canGrant(ctx, item, 'own', null)) return { level, units: [] };
    const keep = current.units.filter((u) => canGrant(ctx, item, 'own', u));
    const unit = [...preferredUnits, ...allUnits].find((u) => canGrant(ctx, item, 'own', u));
    return { level, units: keep.length ? keep : unit ? [unit] : [] };
  }
  return { level, units: [] };
}

/**
 * Expands a role template onto the editor (unit-level permissions go to the chosen units), keeping
 * only what the current person may grant. Returns how many role entries had to be left out.
 */
export function applyRole(
  ctx: GrantContext,
  catalog: readonly CatalogItem[],
  role: Role,
  units: readonly string[],
): { state: Record<string, PermState>; skipped: number } {
  const byKey = new Map(catalog.map((c) => [c.key, c]));
  const state: Record<string, PermState> = {};
  let skipped = 0;
  for (const p of role.permissions) {
    const item = byKey.get(p.permissionKey);
    if (!item) {
      skipped++;
      continue;
    }
    if (p.scopeType === 'clinic') {
      const ok = units.filter((u) => canGrant(ctx, item, 'clinic', u));
      if (ok.length) state[item.key] = { level: 'clinic', units: ok };
      if (ok.length < units.length || units.length === 0) skipped++;
    } else if (canGrant(ctx, item, p.scopeType, null)) {
      state[item.key] = { level: p.scopeType, units: [] };
    } else {
      skipped++;
    }
  }
  return { state, skipped };
}

/** The grants a role produces for these units, exactly as the API expands it. */
export function roleSpecs(role: Role, units: readonly string[]): GrantSpecInput[] {
  const out: GrantSpecInput[] = [];
  for (const p of role.permissions) {
    if (p.scopeType === 'clinic')
      for (const u of units) out.push({ permissionKey: p.permissionKey, scopeType: 'clinic', clinicId: u });
    else out.push({ permissionKey: p.permissionKey, scopeType: p.scopeType, clinicId: null });
  }
  return out;
}
