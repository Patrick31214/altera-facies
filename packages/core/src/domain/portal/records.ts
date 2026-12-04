import { and, eq, isNull } from 'drizzle-orm';
import { clinics, encodeCursor, portalLinks } from '@af/db';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { requirePatient } from './sessions';

/**
 * The signed-in patient's records (one per organization) for portal sections that read another
 * module's data: entering a record switches row-level security to its organization, after
 * checking the record is one of the account's active links (never trusted from the request).
 */
export interface PatientRecord {
  readonly orgId: string;
  readonly patientId: string;
  readonly clinicId: string;
  readonly clinicName: string;
}

export async function enterRecord(ctx: ActionContext, patientId: string): Promise<PatientRecord> {
  const principal = requirePatient(ctx);
  const tenant = await enterPatientTenant(ctx, patientId);
  const [row] = await ctx.tx
    .select({ clinicId: portalLinks.clinicId, clinicName: clinics.name })
    .from(portalLinks)
    .innerJoin(clinics, eq(clinics.id, portalLinks.clinicId))
    .where(and(eq(portalLinks.patientId, patientId), eq(portalLinks.accountId, principal.accountId), eq(portalLinks.status, 'active'), isNull(portalLinks.deletedAt)));
  if (!row) throw new AppError('not_found', { details: { resource: 'patient' } });
  return { orgId: tenant.orgId, patientId, clinicId: row.clinicId, clinicName: row.clinicName };
}

/** Every record of the account, or only `patientId` when given (each entered in turn). */
export function recordsOf(ctx: ActionContext, patientId?: string): string[] {
  const principal = requirePatient(ctx);
  if (patientId) {
    if (!principal.patients.some((p) => p.patientId === patientId)) throw new AppError('not_found', { details: { resource: 'patient' } });
    return [patientId];
  }
  return principal.patients.map((p) => p.patientId);
}

/**
 * Keyset pages across several organizations: each record is queried with the same cursor and
 * `limit + 1` rows, the results are merged newest first and cut at `limit`. Exact, because every
 * record returns everything that could precede its first row outside the page.
 */
export function mergePages<T>(lists: readonly T[][], key: (row: T) => readonly [Date, string], limit: number): { items: T[]; nextCursor: string | null } {
  const all = lists.flat().sort((a, b) => {
    const [ta, ia] = key(a);
    const [tb, ib] = key(b);
    return tb.getTime() - ta.getTime() || (ib < ia ? -1 : ib > ia ? 1 : 0);
  });
  const page = all.slice(0, limit);
  const last = page[page.length - 1];
  if (all.length <= limit || !last) return { items: page, nextCursor: null };
  const [t, id] = key(last);
  return { items: page, nextCursor: encodeCursor([t.toISOString(), id]) };
}
