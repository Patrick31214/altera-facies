import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { conversations, encodeCursor, messages, patients, storedObjects } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { fileKind } from '../../platform/file-kinds';
import { patientMessenger } from '../../platform/patient-messenger';
import { hasConsent } from '../clinical/patients';
import { loadPatient, ownScope } from '../clinical/shared';
import { S, iso, pageLimit, readCursor, requireActor, zId, zIso, zPageInput } from '../shared';
import { afterInbound } from './inbound';
import { appendMessage, clinicAccount, contactForPatient, conversationFor, dbCtx, type DbCtx } from './store';
import { assertPatientFor, messageViews } from './views';

/**
 * Patient-facing messaging: the iPhone/iPad app's "send to patient" (photos, explanation videos,
 * documents — `POST /patients/{patientId}/media/send`, exactly the app's payload), and the patient
 * portal's inbox (fallback channel when WhatsApp is not possible, and where the patient can write).
 */
const SENDABLE_KINDS = new Set([
  'explanation_video',
  'patient_photo',
  'clinical_document',
  'message_attachment',
]);

export const sendMediaToPatient = defineAction({
  id: 'patients.media.send',
  method: 'POST',
  path: '/patients/{patientId}/media/send',
  summary: S(
    'Enviar foto, vídeo ou documento ao paciente',
    'Send a photo, video or document to the patient',
    'Enviar foto, video o documento al paciente',
  ),
  tags: ['messaging', 'patients'],
  auth: 'session',
  tenant: 'organization',
  permission: 'messaging.media.send',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'user' },
  input: z.object({ patientId: zId(), mediaId: zId(), note: z.string().trim().max(1000).nullish() }),
  output: z.object({
    messageId: zId(),
    channel: z.enum(['whatsapp', 'email', 'portal']),
    status: z.enum(['queued', 'sent']),
  }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientFor(ctx, 'messaging.media.send', p);
    const [o] = await ctx.tx
      .select()
      .from(storedObjects)
      .where(
        and(
          eq(storedObjects.id, input.mediaId),
          eq(storedObjects.organizationId, p.organizationId),
          isNull(storedObjects.deletedAt),
        ),
      );
    if (!o || !SENDABLE_KINDS.has(o.kind) || (o.patientId && o.patientId !== p.id))
      throw new AppError('not_found', { details: { resource: 'media' } });
    const kind = fileKind(o.kind)!;
    const target = o.clinicId
      ? { kind: 'clinic' as const, orgId: p.organizationId, clinicId: o.clinicId }
      : { kind: 'organization' as const, orgId: p.organizationId };
    if (!ctx.perms!.can(kind.readPermission, target))
      throw new AppError('permission_denied', { details: { permission: kind.readPermission } });
    if (o.status === 'processing') throw new AppError('file_not_ready');
    if (o.status !== 'available') throw new AppError('file_rejected', { details: { status: o.status } });
    if (!(await hasConsent(ctx, p.organizationId, p.id, 'media_sharing', ctx.services.now())))
      throw new AppError('consent_required', { details: { purpose: 'media_sharing' } });
    const sent = await patientMessenger().send(ctx, {
      orgId: p.organizationId,
      clinicId: ctx.tenant.clinicId ?? o.clinicId ?? p.primaryClinicId,
      patientId: p.id,
      purpose: 'media',
      text: input.note ?? '',
      mediaObjectId: o.id,
      portalLink: `/mensagens`,
      source: { type: 'stored_object', id: o.id },
      actorUserId: actor.userId,
    });
    await ctx.audit({
      action: 'patients.media.send',
      targetType: 'stored_object',
      targetId: o.id,
      metadata: { patientId: p.id, kind: o.kind, channel: sent.channel, messageId: sent.messageId },
    });
    return { messageId: sent.messageId, channel: sent.channel, status: sent.status };
  },
});

// ── Patient portal inbox ─────────────────────────────────────────────────────────
const zPortalMessage = z.object({
  id: zId(),
  from: z.enum(['patient', 'clinic']),
  automatic: z.boolean(),
  text: z.string().nullable(),
  media: z.object({ kind: z.string().nullable(), url: z.string().nullable() }).nullable(),
  channel: z.enum(['whatsapp', 'email', 'portal']),
  clinicId: zId(),
  createdAt: zIso(),
});

async function portalConversations(ctx: ActionContext, patientId: string) {
  return ctx.tx
    .select()
    .from(conversations)
    .where(and(eq(conversations.patientId, patientId), isNull(conversations.deletedAt)));
}

export const portalMessages = defineAction({
  id: 'messaging.portal.messages',
  method: 'GET',
  path: '/portal/patients/{patientId}/messages',
  summary: S('Minhas mensagens com a clínica', 'My messages with the clinic', 'Mis mensajes con la clínica'),
  tags: ['portal'],
  auth: 'patient',
  tenant: 'none',
  permission: 'messaging.portal.use',
  audit: 'read',
  ai: 'never',
  input: z.object({ patientId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zPortalMessage), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    await enterPatientTenant(ctx, input.patientId);
    const convs = await portalConversations(ctx, input.patientId);
    if (convs.length === 0) return { items: [], nextCursor: null };
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(messages)
      .where(
        and(
          inArray(
            messages.conversationId,
            convs.map((c) => c.id),
          ),
          isNull(messages.deletedAt),
          sql`${messages.direction} <> 'internal'`,
          sql`${messages.status} <> 'failed'`,
          cursor
            ? sql`(${messages.createdAt}, ${messages.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const views = await messageViews(ctx, page);
    const last = page[page.length - 1];
    return {
      items: views.map((v, i) => ({
        id: v.id,
        from: v.direction === 'inbound' ? ('patient' as const) : ('clinic' as const),
        automatic: v.authorType === 'auto_rule' || v.authorType === 'care_ai' || v.authorType === 'system',
        text: v.text,
        media: v.media ? { kind: v.media.kind, url: v.media.url } : null,
        channel: v.channel as 'whatsapp' | 'email' | 'portal',
        clinicId: page[i]!.clinicId,
        createdAt: v.createdAt,
      })),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
    };
  },
});

/** A patient writes to the clinic from the portal (it lands in the clinic's inbox like WhatsApp). */
export async function portalInbound(
  c: DbCtx,
  patient: typeof patients.$inferSelect,
  clinicId: string | null,
  text: string | null,
  mediaObjectId: string | null,
  kind: 'text' | 'media' = 'text',
) {
  const clinic = clinicId ?? patient.primaryClinicId;
  if (!clinic) throw new AppError('invalid_state', { details: { reason: 'no_clinic' } });
  const contact = await contactForPatient(c, patient.organizationId, clinic, patient.id);
  const account = await clinicAccount(c.tx, clinic);
  const channel =
    contact.phoneBidx && account?.status === 'connected'
      ? account.mode === 'own'
        ? 'whatsapp_own'
        : 'whatsapp_platform'
      : 'portal';
  const { conversation } = await conversationFor(c, {
    orgId: patient.organizationId,
    clinicId: clinic,
    contact,
    channel,
  });
  // An existing conversation keeps its channel; the message itself is marked as from the portal.
  const row = await appendMessage(c, conversation, {
    direction: 'inbound',
    kind,
    authorType: 'contact',
    channel: 'portal',
    body: text,
    mediaObjectId,
    mediaKind: mediaObjectId ? 'image' : null,
    mediaStatus: mediaObjectId ? 'available' : null,
    status: 'received',
  });
  await afterInbound(c, conversation, row!, contact, text);
  return { conversation, message: row! };
}

export const portalSend = defineAction({
  id: 'messaging.portal.send',
  method: 'POST',
  path: '/portal/patients/{patientId}/messages',
  summary: S('Escrever para a clínica', 'Write to the clinic', 'Escribir a la clínica'),
  tags: ['portal'],
  auth: 'patient',
  tenant: 'none',
  permission: 'messaging.portal.use',
  audit: 'mutation',
  ai: 'never',
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ patientId: zId(), text: z.string().trim().min(1).max(4000), clinicId: zId().nullish() }),
  output: z.object({ messageId: zId() }),
  handler: async (ctx, input) => {
    const link = await enterPatientTenant(ctx, input.patientId);
    const [p] = await ctx.tx
      .select()
      .from(patients)
      .where(and(eq(patients.id, link.patientId), isNull(patients.deletedAt)));
    if (!p) throw new AppError('not_found', { details: { resource: 'patient' } });
    const out = await portalInbound(dbCtx(ctx), p, input.clinicId ?? null, input.text, null);
    return { messageId: out.message.id };
  },
});
