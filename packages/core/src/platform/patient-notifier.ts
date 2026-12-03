import type { ActionContext, Services } from '../actions/types';
import type { MessagePurpose } from './patient-messenger';

/**
 * Build 2: telling a patient, on their portal devices (Web Push), that something new waits for
 * them in the portal. The portal module registers the implementation; the messaging module calls
 * it when a message reaches the patient through the portal inbox (no WhatsApp or e-mail carried
 * it). Without the portal module nothing happens: the message is still in the portal.
 */
export interface PatientPortalEvent {
  readonly orgId: string;
  readonly clinicId: string | null;
  readonly patientId: string;
  readonly purpose: MessagePurpose;
  /** The exact page of the portal (law 13), e.g. `/cuidados/<planId>` or `/mensagens`. */
  readonly link: string | null;
  readonly source: { readonly type: string; readonly id: string };
}

export interface PatientNotifier {
  notify(ctx: Pick<ActionContext, 'tx' | 'afterCommit'> & { services: Services }, event: PatientPortalEvent): Promise<void>;
}

let notifier: PatientNotifier | null = null;

export function registerPatientNotifier(n: PatientNotifier): void {
  notifier = n;
}

export function patientNotifier(): PatientNotifier | null {
  return notifier;
}
