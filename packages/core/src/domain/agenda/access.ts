import { eq, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { canOn, wide } from '../clinical/shared';

/**
 * Scope of the agenda for one person (law 4). Appointment permissions may be held over the
 * organization, a unit, or only over the appointments the person attends ("own"): reception sees
 * the unit's agenda, a professional with an own grant sees only their own. Actions check the own
 * target (every broader grant covers it); handlers then narrow with these helpers.
 */
export interface AgendaReach {
  /** True: the whole unit. False: only appointments the person attends. */
  readonly wide: boolean;
  readonly userId: string;
}

/** The part of a unit's agenda the person may use with `key`, or permission_denied. */
export function agendaReach(ctx: ActionContext, key: string, clinicId: string): AgendaReach {
  const userId = ctx.actor?.userId;
  if (!userId) throw new AppError('unauthenticated');
  if (wide(ctx, key, clinicId)) return { wide: true, userId };
  if (canOn(ctx, key, clinicId, userId)) return { wide: false, userId };
  throw new AppError('permission_denied', { details: { permission: key } });
}

/** Whether the person may use `key` on an appointment attended by `professionalId` in `clinicId`. */
export function canOnAppointment(ctx: ActionContext, key: string, a: { clinicId: string; professionalId: string | null }): boolean {
  return canOn(ctx, key, a.clinicId, a.professionalId);
}

export function requireOnAppointment(ctx: ActionContext, key: string, a: { clinicId: string; professionalId: string | null }): void {
  if (!canOnAppointment(ctx, key, a)) throw new AppError('permission_denied', { details: { permission: key } });
}

/** SQL narrowing for lists: nothing when wide, else "attended by me". */
export function reachFilter(reach: AgendaReach, professionalColumn: PgColumn): SQL | undefined {
  return reach.wide ? undefined : eq(professionalColumn, reach.userId);
}

/** Whether a reach covers one professional's agenda. */
export function reachCovers(reach: AgendaReach, professionalId: string | null): boolean {
  return reach.wide || (professionalId !== null && professionalId === reach.userId);
}
