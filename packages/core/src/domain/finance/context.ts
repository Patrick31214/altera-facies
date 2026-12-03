import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, financeSettings, organizations, procedures, users, type Tx } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { organizationCurrency } from '../../countries/settings';
import { AppError } from '../../errors';
import type { ScopeTarget } from '../../permissions/scope';
import { localDate } from '../clinical/stock';
import { addDays, granularityFor, period, type Granularity, type Period } from './calc';

/**
 * What every finance view works on: the organization, one unit (the X-Clinic-Id header) or every
 * unit together (`allUnits`, which needs an organization-wide grant), a calendar period in the
 * unit's (or the organization's) time zone, and the organization's finance settings.
 */
export const TAGS = ['finance'];

export const zDate = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const zMoney = z.object({ amountCents: z.number().int(), currency: z.string() });
export const zAllUnits = z.enum(['true', 'false']).optional();

export const zPeriodInput = {
  from: zDate().optional(),
  to: zDate().optional(),
  granularity: z.enum(['day', 'week', 'month']).optional(),
  allUnits: zAllUnits,
};

/** Permission target: the unit in the header, or the organization for `allUnits` / no unit. */
export const viewScope = (
  input: { allUnits?: 'true' | 'false' },
  ctx: Pick<ActionContext, 'tenant'>,
): ScopeTarget => {
  const { orgId, clinicId } = ctx.tenant;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  return clinicId && input.allUnits !== 'true'
    ? { kind: 'clinic', orgId, clinicId }
    : { kind: 'organization', orgId };
};

/** Permission target of organization-wide keys (prices are the organization's). */
export const orgScope = (_input: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget => {
  const { orgId } = ctx.tenant;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  return { kind: 'organization', orgId };
};

export interface View {
  readonly orgId: string;
  /** null = every unit of the organization. */
  readonly clinicId: string | null;
  readonly timeZone: string;
  readonly today: string;
}

export async function viewOf(ctx: ActionContext, allUnits?: 'true' | 'false'): Promise<View> {
  const orgId = ctx.tenant.orgId;
  if (!orgId) throw new AppError('tenant_invalid', { details: { header: 'X-Org-Id' } });
  const clinicId = allUnits === 'true' ? null : ctx.tenant.clinicId;
  let timeZone: string;
  if (clinicId) {
    const [c] = await ctx.tx.select({ tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, clinicId));
    timeZone = c?.tz ?? 'America/Sao_Paulo';
  } else {
    const [o] = await ctx.tx
      .select({ tz: organizations.timeZone })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    timeZone = o?.tz ?? 'America/Sao_Paulo';
  }
  return { orgId, clinicId, timeZone, today: localDate(ctx.services.now(), timeZone) };
}

/** The requested period (default: this month up to today) with its series granularity. */
export function periodOf(
  view: View,
  input: { from?: string; to?: string; granularity?: Granularity },
): Period & { granularity: Granularity } {
  const to = input.to ?? view.today;
  const from = input.from ?? `${to.slice(0, 8)}01`;
  try {
    const days = period(from, to, 'month').days;
    const granularity = input.granularity ?? granularityFor(days);
    return { ...period(from, to, granularity), granularity };
  } catch (error) {
    throw new AppError('validation_failed', { details: { fields: { period: (error as Error).message } } });
  }
}

/** The last `days` days up to today (inclusive). */
export function trailing(view: View, days: number): Period {
  return { from: addDays(view.today, -(days - 1)), to: view.today, days };
}

export interface Settings {
  readonly id: string | null;
  readonly targetMarginBp: number;
  readonly pricingLookbackDays: number;
  readonly priceRoundingMinor: number | null;
  readonly cardSettlement: 'upfront' | 'per_installment';
  readonly marginDropAlertBp: number;
  readonly overdueAlertDays: number;
  readonly currency: string;
}

export const DEFAULT_SETTINGS = {
  targetMarginBp: 4000,
  pricingLookbackDays: 90,
  priceRoundingMinor: null,
  cardSettlement: 'upfront',
  marginDropAlertBp: 1000,
  overdueAlertDays: 7,
} as const;

export async function loadSettings(tx: Tx, orgId: string): Promise<Settings> {
  const [s] = await tx
    .select()
    .from(financeSettings)
    .where(and(eq(financeSettings.organizationId, orgId), isNull(financeSettings.deletedAt)));
  const currency = await organizationCurrency(tx, orgId);
  if (!s) return { id: null, ...DEFAULT_SETTINGS, currency };
  return {
    id: s.id,
    targetMarginBp: s.targetMarginBp,
    pricingLookbackDays: s.pricingLookbackDays,
    priceRoundingMinor: s.priceRoundingMinor,
    cardSettlement: s.cardSettlement,
    marginDropAlertBp: s.marginDropAlertBp,
    overdueAlertDays: s.overdueAlertDays,
    currency,
  };
}

/** Display names of units, professionals and procedures referenced by a view (one query each kind). */
export async function namesOf(
  tx: Tx,
  orgId: string,
  ids: {
    clinics?: Iterable<string | null>;
    users?: Iterable<string | null>;
    procedures?: Iterable<string | null>;
  },
) {
  const list = (it?: Iterable<string | null>) => [
    ...new Set([...(it ?? [])].filter((x): x is string => !!x)),
  ];
  const c = list(ids.clinics);
  const u = list(ids.users);
  const p = list(ids.procedures);
  // One connection: the queries run one after the other.
  const cr = c.length
    ? await tx
        .select({ id: clinics.id, name: clinics.name })
        .from(clinics)
        .where(and(inArray(clinics.id, c), eq(clinics.organizationId, orgId)))
    : [];
  const ur = u.length
    ? await tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, u))
    : [];
  const pr = p.length
    ? await tx
        .select({ id: procedures.id, name: procedures.name })
        .from(procedures)
        .where(and(inArray(procedures.id, p), eq(procedures.organizationId, orgId)))
    : [];
  return {
    clinic: new Map(cr.map((r) => [r.id, r.name])),
    user: new Map(ur.map((r) => [r.id, r.name])),
    procedure: new Map(pr.map((r) => [r.id, r.name])),
  };
}
