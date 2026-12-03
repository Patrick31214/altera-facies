import type { PillTone } from '@af/ui';
import type { MessageKey } from '@/i18n';

export interface StatusInput {
  readonly status: string;
  readonly late: boolean;
  readonly checkedIn: boolean;
  readonly confirmation: string;
}

/** The one status pill of an appointment, in the order a front desk cares about (server and client). */
export function pillFor(a: StatusInput): { tone: PillTone; key: MessageKey } {
  if (a.status === 'cancelled') return { tone: 'neutral', key: 'agenda.status.cancelled' };
  if (a.status === 'no_show') return { tone: 'err', key: 'agenda.status.noShow' };
  if (a.status === 'completed') return { tone: 'line', key: 'agenda.status.completed' };
  if (a.status === 'in_progress') return { tone: 'toxin', key: 'agenda.status.inProgress' };
  if (a.checkedIn) return { tone: 'filler', key: 'agenda.status.arrived' };
  if (a.late) return { tone: 'err', key: 'agenda.status.late' };
  if (a.confirmation === 'confirmed') return { tone: 'ok', key: 'agenda.status.confirmed' };
  if (a.confirmation === 'declined') return { tone: 'err', key: 'agenda.status.declined' };
  if (a.confirmation === 'requested') return { tone: 'warn', key: 'agenda.status.requested' };
  return { tone: 'neutral', key: 'agenda.status.unconfirmed' };
}
