import type { ActionContext, Services } from '../actions/types';
import { AppError } from '../errors';

/**
 * Build 2: sending a message to a patient (WhatsApp, e-mail or the portal inbox). The messaging
 * module registers the real implementation (Meta's WhatsApp Cloud API on the platform's or the
 * clinic's own number, metered in the spend ledger, with e-mail and portal fallbacks); every
 * other module sends through this contract and never talks to a provider directly.
 * Nothing is sent by itself: callers are actions a person triggered or rules a person configured.
 */
export type MessagePurpose = 'otp' | 'care_followup' | 'beauty_plan' | 'appointment' | 'media' | 'secretary' | 'campaign' | 'document' | 'passport' | /* Build 2 · portal invitations */ 'portal_invite' | /* Build 2 · LGPD requests */ 'privacy';

export interface PatientMessage {
  readonly orgId: string;
  readonly clinicId: string | null;
  readonly patientId: string;
  readonly purpose: MessagePurpose;
  /** Free text (inside WhatsApp's 24-hour window or by e-mail/portal). */
  readonly text: string;
  /** An approved WhatsApp template when outside the 24-hour window (key in the clinic's templates). */
  readonly template?: { readonly key: string; readonly params: readonly string[] } | null;
  /** A stored file to attach (photo, video, PDF). */
  readonly mediaObjectId?: string | null;
  /** The exact page in the patient portal this message is about (law 13). */
  readonly portalLink?: string | null;
  readonly preferredChannel?: 'whatsapp' | 'email' | 'portal' | null;
  readonly source: { readonly type: string; readonly id: string };
  readonly actorUserId: string | null;
}

export interface SentMessage {
  readonly channel: 'whatsapp' | 'email' | 'portal';
  readonly messageId: string;
  readonly status: 'queued' | 'sent';
}

export interface PatientMessenger {
  send(ctx: Pick<ActionContext, 'tx' | 'afterCommit'> & { services: Services }, message: PatientMessage): Promise<SentMessage>;
}

let messenger: PatientMessenger | null = null;

export function registerPatientMessenger(m: PatientMessenger): void {
  messenger = m;
}

/** The registered messenger; without the messaging module nothing can be sent (never faked). */
export function patientMessenger(): PatientMessenger {
  return (
    messenger ?? {
      send: () => Promise.reject(new AppError('channel_not_connected', { details: { reason: 'messaging_module_missing' } })),
    }
  );
}
