import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { carePlans, conversations, messagingContacts, patients, storedObjects } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { canOn, orgOf, wide } from '../clinical/shared';
import { patientDisplayName } from '../clinical/patients';
import { fileUrl } from '../uploads';
import { iso, isoOrNull, zId, zIso } from '../shared';
import { messageBody, open, openPreview, userNames, type ConversationRow, type MessageRow } from './store';
import { WINDOW_MS } from './send';

/** Output shapes of the inbox and how rows become them (names decrypted for people allowed to see them). */
export const zPerson = z.object({ id: zId(), name: z.string() });

export const zConversation = z.object({
  id: zId(),
  clinicId: zId(),
  channel: z.enum(['whatsapp_own', 'whatsapp_platform', 'portal']),
  status: z.enum(['open', 'closed']),
  patient: z.object({ id: zId(), name: z.string() }).nullable(),
  contact: z.object({
    id: zId(),
    name: z.string().nullable(),
    phoneHint: z.string().nullable(),
    optedOut: z.boolean(),
  }),
  assignedTo: zPerson.nullable(),
  firstContact: z.boolean(),
  lastMessageAt: zIso().nullable(),
  preview: z
    .object({
      text: z.string().nullable(),
      kind: z.string(),
      mediaKind: z.string().nullable(),
      direction: z.enum(['inbound', 'outbound', 'internal']).nullable(),
    })
    .nullable(),
  unreadCount: z.number().int(),
  awaitingSince: zIso().nullable(),
  slaDueAt: zIso().nullable(),
  escalationLevel: z.number().int(),
  aiHandled: z.boolean(),
  suggestionReady: z.boolean(),
  care: z
    .object({
      planId: zId(),
      day: z.number().int().nullable(),
      alertLevel: z.enum(['none', 'attention', 'urgent']),
    })
    .nullable(),
  alert: z.boolean(),
});
export type ConversationOut = z.infer<typeof zConversation>;

export const zMessage = z.object({
  id: zId(),
  direction: z.enum(['inbound', 'outbound', 'internal']),
  kind: z.string(),
  authorType: z.enum(['contact', 'user', 'auto_rule', 'care_ai', 'system']),
  author: zPerson.nullable(),
  channel: z.enum(['whatsapp', 'email', 'portal', 'internal']),
  text: z.string().nullable(),
  systemCode: z.string().nullable(),
  systemParams: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  media: z
    .object({
      objectId: zId().nullable(),
      kind: z.string().nullable(),
      status: z.string().nullable(),
      url: z.string().nullable(),
      urlExpiresAt: zIso().nullable(),
      contentType: z.string().nullable(),
    })
    .nullable(),
  template: z.object({ id: zId() }).nullable(),
  status: z.enum(['received', 'queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'cancelled']),
  errorCode: z.string().nullable(),
  autoRule: z.string().nullable(),
  replyToMessageId: zId().nullable(),
  createdAt: zIso(),
  sentAt: zIso().nullable(),
  deliveredAt: zIso().nullable(),
  readAt: zIso().nullable(),
});

/** Whether the person sees this conversation with `key`: the unit, or their own (assigned / their patient). */
export async function canOnConversation(
  ctx: ActionContext,
  key: string,
  conv: ConversationRow,
): Promise<boolean> {
  if (wide(ctx, key, conv.clinicId)) return true;
  if (conv.assignedTo && canOn(ctx, key, conv.clinicId, conv.assignedTo)) return true;
  if (conv.patientId) {
    const [p] = await ctx.tx
      .select({ r: patients.responsibleProfessionalId })
      .from(patients)
      .where(eq(patients.id, conv.patientId));
    if (p?.r && canOn(ctx, key, conv.clinicId, p.r)) return true;
  }
  return false;
}

export async function loadConversation(
  ctx: ActionContext,
  id: string,
  key: string,
  opts: { lock?: boolean } = {},
): Promise<ConversationRow> {
  const q = ctx.tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, id),
        eq(conversations.organizationId, orgOf(ctx)),
        isNull(conversations.deletedAt),
      ),
    );
  const [conv] = opts.lock ? await q.for('update') : await q;
  if (!conv || (ctx.tenant.clinicId && conv.clinicId !== ctx.tenant.clinicId))
    throw new AppError('not_found', { details: { resource: 'conversation' } });
  if (!(await canOnConversation(ctx, key, conv)))
    throw new AppError('permission_denied', { details: { permission: key } });
  return conv;
}

/**
 * Whether the person may act with `key` for a patient: a unit/organization grant, or their own
 * patient (responsible professional, or treated by them).
 */
export async function assertPatientFor(
  ctx: ActionContext,
  key: string,
  patient: typeof patients.$inferSelect,
): Promise<void> {
  if (
    wide(ctx, key, null) ||
    (patient.primaryClinicId && wide(ctx, key, patient.primaryClinicId)) ||
    (ctx.tenant.clinicId && wide(ctx, key))
  )
    return;
  const me = ctx.actor?.userId;
  if (!me) throw new AppError('unauthenticated');
  if (patient.responsibleProfessionalId === me && canOn(ctx, key, ctx.tenant.clinicId, me)) return;
  const own = await ctx.tx.execute(
    sql`select 1 from treatment_sessions s where s.patient_id = ${patient.id} and s.professional_id = ${me} and s.deleted_at is null limit 1`,
  );
  if (own.rows.length > 0 && canOn(ctx, key, ctx.tenant.clinicId, me)) return;
  throw new AppError('permission_denied', { details: { permission: key } });
}

/** SQL narrowing for people who only hold an "own" grant. */
export function ownConversationsSql(userId: string) {
  return or(
    eq(conversations.assignedTo, userId),
    sql`${conversations.patientId} in (select id from patients where responsible_professional_id = ${userId})`,
  )!;
}

export async function conversationViews(
  ctx: ActionContext,
  rows: ConversationRow[],
): Promise<ConversationOut[]> {
  if (rows.length === 0) return [];
  const contactRows = await ctx.tx
    .select()
    .from(messagingContacts)
    .where(
      inArray(
        messagingContacts.id,
        rows.map((r) => r.contactId),
      ),
    );
  const patientIds = [...new Set(rows.map((r) => r.patientId).filter((x): x is string => !!x))];
  const patientRows = patientIds.length
    ? await ctx.tx.select().from(patients).where(inArray(patients.id, patientIds))
    : [];
  const planIds = rows.map((r) => r.carePlanId).filter((x): x is string => !!x);
  const plans = planIds.length
    ? await ctx.tx
        .select({
          id: carePlans.id,
          procedureAt: carePlans.procedureAt,
          alertLevel: carePlans.alertLevel,
          status: carePlans.status,
        })
        .from(carePlans)
        .where(inArray(carePlans.id, planIds))
    : [];
  const names = await userNames(ctx.tx, rows.map((r) => r.assignedTo ?? '').filter(Boolean));
  const now = ctx.services.now().getTime();
  const out: ConversationOut[] = [];
  const patientName = new Map<string, string>();
  for (const p of patientRows) patientName.set(p.id, await patientDisplayName(ctx, p));
  for (const r of rows) {
    const contact = contactRows.find((c) => c.id === r.contactId)!;
    const preview = await openPreview(ctx.services, r.id, r.lastPreviewCiphertext);
    const plan = plans.find((p) => p.id === r.carePlanId);
    out.push({
      id: r.id,
      clinicId: r.clinicId,
      channel: r.channel,
      status: r.status,
      patient: r.patientId ? { id: r.patientId, name: patientName.get(r.patientId) ?? '' } : null,
      contact: {
        id: contact.id,
        name: await open(
          ctx.services,
          'messaging_contacts',
          'profile_name',
          contact.id,
          contact.profileNameCiphertext,
        ).catch(() => null),
        phoneHint: contact.phoneHint,
        optedOut: !!contact.optedOutAt,
      },
      assignedTo: r.assignedTo ? { id: r.assignedTo, name: names.get(r.assignedTo) ?? '' } : null,
      firstContact: r.firstContact,
      lastMessageAt: isoOrNull(r.lastMessageAt),
      preview: preview
        ? {
            text: preview.text,
            kind: preview.kind,
            mediaKind: preview.mediaKind ?? null,
            direction: r.lastDirection,
          }
        : null,
      unreadCount: r.unreadCount,
      awaitingSince: isoOrNull(r.awaitingSince),
      slaDueAt: isoOrNull(r.slaDueAt),
      escalationLevel: r.escalationLevel,
      aiHandled: r.aiHandled,
      suggestionReady: r.suggestionReady,
      care:
        plan && (plan.status === 'active' || plan.status === 'starting')
          ? {
              planId: plan.id,
              day: Math.max(0, Math.floor((now - plan.procedureAt.getTime()) / 86_400_000)),
              alertLevel: plan.alertLevel,
            }
          : null,
      alert: r.alert,
    });
  }
  return out;
}

export async function messageViews(ctx: Pick<ActionContext, 'tx' | 'services'>, rows: MessageRow[]) {
  const names = await userNames(ctx.tx, rows.map((r) => r.authorUserId ?? '').filter(Boolean));
  const objectIds = rows.map((r) => r.mediaObjectId).filter((x): x is string => !!x);
  const objects = objectIds.length
    ? await ctx.tx.select().from(storedObjects).where(inArray(storedObjects.id, objectIds))
    : [];
  const out = [];
  for (const m of rows) {
    const o = objects.find((x) => x.id === m.mediaObjectId);
    const link = o ? fileUrl(ctx, o, ['w1280.webp', 'w1280.avif']) : null;
    out.push({
      id: m.id,
      direction: m.direction,
      kind: m.kind,
      authorType: m.authorType,
      author: m.authorUserId ? { id: m.authorUserId, name: names.get(m.authorUserId) ?? '' } : null,
      channel: m.channel,
      text: await messageBody(ctx.services, m),
      systemCode: m.systemCode,
      systemParams: m.systemParams,
      media:
        m.mediaKind || m.mediaObjectId
          ? {
              objectId: m.mediaObjectId,
              kind: m.mediaKind,
              status: m.mediaStatus,
              url: link?.url ?? null,
              urlExpiresAt: link?.expiresAt ?? null,
              contentType: o?.contentType ?? null,
            }
          : null,
      template: m.templateId ? { id: m.templateId } : null,
      status: m.status,
      errorCode: m.errorCode,
      autoRule: m.autoRule,
      replyToMessageId: m.replyToMessageId,
      createdAt: iso(m.createdAt),
      sentAt: isoOrNull(m.sentAt),
      deliveredAt: isoOrNull(m.deliveredAt),
      readAt: isoOrNull(m.readAt),
    });
  }
  return out;
}

export function windowState(lastInboundAt: Date | null, now: Date) {
  const closesAt = lastInboundAt ? new Date(lastInboundAt.getTime() + WINDOW_MS) : null;
  return { open: !!closesAt && closesAt > now, closesAt: closesAt ? iso(closesAt) : null };
}
