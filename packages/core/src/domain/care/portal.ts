import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { careCheckins, carePlans, clinics, messages, patients, users } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { ingestBytes, mediaPipeline } from '../messaging/media';
import { portalInbound } from '../messaging/patient';
import { dbCtx } from '../messaging/store';
import { messageViews } from '../messaging/views';
import { S, iso, isoOrNull, zId, zIso } from '../shared';
import { fillText, planVars } from './engine';

/**
 * The patient portal's Care AI chat (screen 12; the portal builds the screens): the patient's
 * follow-ups with today's question, quick replies and the conversation, and the patient's
 * answers — text, a quick reply, or a photo (scanned and encrypted before anyone sees it).
 * Automatic messages are identified as such ("automática · Care AI").
 */
const TAGS = ['portal', 'care'];

async function patientPlan(ctx: ActionContext, patientId: string, planId: string) {
  await enterPatientTenant(ctx, patientId);
  const [plan] = await ctx.tx
    .select()
    .from(carePlans)
    .where(and(eq(carePlans.id, planId), eq(carePlans.patientId, patientId), isNull(carePlans.deletedAt)));
  if (!plan) throw new AppError('not_found', { details: { resource: 'care_plan' } });
  return plan;
}

const zPortalPlan = z.object({
  id: zId(),
  clinic: z.object({ id: zId(), name: z.string() }),
  professional: z.string(),
  protocolName: z.string(),
  status: z.enum([
    'pending_signature',
    'starting',
    'active',
    'completed',
    'cancelled',
    'no_consent',
    'expired',
  ]),
  day: z.number().int(),
  procedureAt: zIso(),
  current: z
    .object({
      checkinId: zId(),
      day: z.number().int(),
      text: z.string(),
      quickReplies: z.array(z.string()),
      askPhoto: z.boolean(),
    })
    .nullable(),
  nextCheckinAt: zIso().nullable(),
  emergencyPhone: z.string().nullable(),
  messages: z.array(
    z.object({
      id: zId(),
      from: z.enum(['patient', 'clinic']),
      automatic: z.boolean(),
      label: z.string().nullable(),
      text: z.string().nullable(),
      media: z.object({ kind: z.string().nullable(), url: z.string().nullable() }).nullable(),
      createdAt: zIso(),
    }),
  ),
});

export const portalCare = defineAction({
  id: 'care.portal.plans',
  method: 'GET',
  path: '/portal/patients/{patientId}/care',
  summary: S(
    'Meu acompanhamento pós-procedimento',
    'My post-procedure follow-up',
    'Mi seguimiento posprocedimiento',
  ),
  tags: TAGS,
  auth: 'patient',
  tenant: 'none',
  permission: 'care.portal.use',
  audit: 'read',
  ai: 'never',
  input: z.object({ patientId: zId() }),
  output: z.object({ items: z.array(zPortalPlan) }),
  handler: async (ctx, input) => {
    await enterPatientTenant(ctx, input.patientId);
    const plans = await ctx.tx
      .select()
      .from(carePlans)
      .where(
        and(
          eq(carePlans.patientId, input.patientId),
          inArray(carePlans.status, ['active', 'starting', 'completed']),
          isNull(carePlans.deletedAt),
        ),
      )
      .orderBy(desc(carePlans.procedureAt))
      .limit(5);
    const now = ctx.services.now();
    const items = [];
    for (const p of plans) {
      const vars = await planVars(ctx, p);
      const [clinic] = await ctx.tx
        .select({ id: clinics.id, name: clinics.name })
        .from(clinics)
        .where(eq(clinics.id, p.clinicId));
      const [pro] = await ctx.tx
        .select({ name: users.displayName })
        .from(users)
        .where(eq(users.id, p.responsibleUserId));
      const checkins = await ctx.tx
        .select()
        .from(careCheckins)
        .where(and(eq(careCheckins.planId, p.id), isNull(careCheckins.deletedAt)))
        .orderBy(asc(careCheckins.scheduledAt));
      const latest = [...checkins].reverse().find((k) => k.status === 'sent' || k.status === 'answered');
      const step = latest ? p.protocolSnapshot.steps.find((s) => s.id === latest.stepId) : undefined;
      const msgRows = p.conversationId
        ? await ctx.tx
            .select()
            .from(messages)
            .where(and(eq(messages.conversationId, p.conversationId), isNull(messages.deletedAt)))
            .orderBy(desc(messages.createdAt))
            .limit(50)
        : [];
      const visible = msgRows
        .filter((m) => m.direction !== 'internal' && m.status !== 'failed' && m.createdAt >= p.procedureAt)
        .reverse();
      const views = await messageViews(ctx, visible);
      items.push({
        id: p.id,
        clinic: { id: clinic!.id, name: clinic!.name },
        professional: pro?.name ?? '',
        protocolName: p.protocolSnapshot.name,
        status: p.status,
        day: Math.max(0, Math.floor((now.getTime() - p.procedureAt.getTime()) / 86_400_000)),
        procedureAt: iso(p.procedureAt),
        current:
          latest && step && latest.status === 'sent'
            ? {
                checkinId: latest.id,
                day: latest.day,
                text: fillText(step.text, vars),
                quickReplies: step.quickReplies,
                askPhoto: step.askPhoto,
              }
            : null,
        nextCheckinAt: isoOrNull(p.nextCheckinAt),
        emergencyPhone: vars.emergencyPhone || null,
        messages: views.map((v) => ({
          id: v.id,
          from: v.direction === 'inbound' ? ('patient' as const) : ('clinic' as const),
          automatic: v.authorType !== 'user' && v.direction !== 'inbound',
          label: v.authorType === 'care_ai' ? 'Care AI' : v.authorType === 'auto_rule' ? 'automática' : null,
          text: v.text,
          media: v.media ? { kind: v.media.kind, url: v.media.url } : null,
          createdAt: v.createdAt,
        })),
      });
    }
    return { items };
  },
});

export const portalCareReply = defineAction({
  id: 'care.portal.reply',
  method: 'POST',
  path: '/portal/patients/{patientId}/care/{planId}/replies',
  summary: S('Responder ao acompanhamento', 'Answer the follow-up', 'Responder al seguimiento'),
  tags: TAGS,
  auth: 'patient',
  tenant: 'none',
  permission: 'care.portal.use',
  audit: 'mutation',
  ai: 'never',
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ patientId: zId(), planId: zId(), text: z.string().trim().min(1).max(2000) }),
  output: z.object({ messageId: zId() }),
  handler: async (ctx, input) => {
    const plan = await patientPlan(ctx, input.patientId, input.planId);
    if (plan.status !== 'active' && plan.status !== 'starting')
      throw new AppError('invalid_state', { details: { status: plan.status } });
    const [p] = await ctx.tx.select().from(patients).where(eq(patients.id, plan.patientId));
    const out = await portalInbound(dbCtx(ctx), p!, plan.clinicId, input.text, null);
    return { messageId: out.message.id };
  },
});

export const portalCarePhoto = defineAction({
  id: 'care.portal.photo',
  method: 'POST',
  path: '/portal/patients/{patientId}/care/{planId}/photos',
  summary: S('Enviar foto ao acompanhamento', 'Send a photo to the follow-up', 'Enviar foto al seguimiento'),
  tags: TAGS,
  auth: 'patient',
  tenant: 'none',
  permission: 'care.portal.use',
  audit: 'mutation',
  ai: 'never',
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  rawBody: { maxBytes: 15 * 1024 * 1024, headers: { contentType: 'content-type' } },
  input: z.object({
    patientId: zId(),
    planId: zId(),
    contentType: z.string().max(120).default('application/octet-stream'),
  }),
  output: z.object({ messageId: zId(), status: z.enum(['available', 'quarantined', 'rejected']) }),
  handler: async (ctx, input) => {
    const plan = await patientPlan(ctx, input.patientId, input.planId);
    if (plan.status !== 'active' && plan.status !== 'starting')
      throw new AppError('invalid_state', { details: { status: plan.status } });
    const deps = mediaPipeline();
    if (!deps) throw new AppError('service_unavailable', { details: { reason: 'media_pipeline' } });
    const bytes = ctx.rawBody;
    if (!bytes || bytes.length === 0)
      throw new AppError('validation_failed', { details: { fields: { body: 'required' } } });
    const stored = await ingestBytes(ctx.services, deps, {
      orgId: plan.organizationId,
      clinicId: plan.clinicId,
      patientId: plan.patientId,
      kind: 'message_attachment',
      bytes,
      declaredContentType: input.contentType,
      ownerType: 'care_plan',
      ownerId: plan.id,
    });
    if (stored.status !== 'available' || !stored.contentType?.startsWith('image/'))
      throw new AppError('file_rejected', { details: { status: stored.status, reason: stored.reason } });
    const [p] = await ctx.tx.select().from(patients).where(eq(patients.id, plan.patientId));
    const out = await portalInbound(dbCtx(ctx), p!, plan.clinicId, null, stored.objectId, 'media');
    return { messageId: out.message.id, status: 'available' as const };
  },
});
