import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, newId, patientContacts, portalLinks, users, withContext } from '@af/db';
import { BRAND_NAME } from '@af/config/brand';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { newOpaqueToken } from '../../auth/tokens';
import { AppError } from '../../errors';
import { L, isLocale } from '../../i18n/index';
import { patientMessenger } from '../../platform/patient-messenger';
import { openText } from '../clinical/crypto';
import { assertPatientAccess, loadPatient, ownScope } from '../clinical/shared';
import { S, iso, isoOrNull, requireActor, zId, zIso, zReason } from '../shared';
import { PORTAL_PERMS } from './permissions';
import { PORTAL_POLICY } from './policy';
import { revokePortalSessions } from './sessions';
import { fill } from './store';

/**
 * The clinic side of the portal: a permitted person invites a patient (the link goes by
 * WhatsApp or e-mail to a contact of the patient; accepting it needs a one-time code sent to the
 * same contact), sees the access status, and revokes it. Everything is audited.
 */
const TAGS = ['portal', 'patients'];
export const INVITE_TEMPLATE_KEY = 'portal_invitation';

const zAccess = z.object({
  status: z.enum(['none', 'invited', 'active', 'revoked']),
  linkId: zId().nullable(),
  clinicId: zId().nullable(),
  contactKind: z.enum(['phone', 'email']).nullable(),
  contactHint: z.string().nullable(),
  invitedAt: zIso().nullable(),
  invitedBy: z.string().nullable(),
  inviteChannel: z.enum(['whatsapp', 'email']).nullable(),
  inviteExpiresAt: zIso().nullable(),
  acceptedAt: zIso().nullable(),
  revokedAt: zIso().nullable(),
  revokeReason: z.string().nullable(),
  /** The patient's contacts an invitation can go to. */
  contacts: z.array(z.object({ id: zId(), kind: z.enum(['phone', 'email']), hint: z.string(), channel: z.enum(['whatsapp', 'email']) })),
});

/** E-mails, and the phone WhatsApp messages go to (the first WhatsApp phone, primary first). */
async function invitableContacts(ctx: ActionContext, patientId: string) {
  const rows = await ctx.tx
    .select()
    .from(patientContacts)
    .where(and(eq(patientContacts.patientId, patientId), isNull(patientContacts.deletedAt)))
    .orderBy(desc(patientContacts.whatsapp), desc(patientContacts.isPrimary), patientContacts.createdAt);
  const whatsapp = rows.find((r) => r.kind === 'phone' && r.whatsapp);
  return rows
    .filter((r) => r.kind === 'email' || r.id === whatsapp?.id)
    .map((r) => ({ id: r.id, kind: r.kind, hint: r.hint ?? '', channel: r.kind === 'email' ? ('email' as const) : ('whatsapp' as const) }));
}

async function latestLink(ctx: ActionContext, patientId: string) {
  const [link] = await ctx.tx.select().from(portalLinks).where(and(eq(portalLinks.patientId, patientId), isNull(portalLinks.deletedAt))).orderBy(desc(portalLinks.createdAt)).limit(1);
  return link ?? null;
}

async function accessView(ctx: ActionContext, patientId: string): Promise<z.input<typeof zAccess>> {
  const link = await latestLink(ctx, patientId);
  const contacts = await invitableContacts(ctx, patientId);
  if (!link) return { status: 'none', linkId: null, clinicId: null, contactKind: null, contactHint: null, invitedAt: null, invitedBy: null, inviteChannel: null, inviteExpiresAt: null, acceptedAt: null, revokedAt: null, revokeReason: null, contacts };
  const [by] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, link.invitedBy));
  const [contact] = await ctx.tx.select({ hint: patientContacts.hint }).from(patientContacts).where(eq(patientContacts.id, link.contactId));
  return {
    status: link.status,
    linkId: link.id,
    clinicId: link.clinicId,
    contactKind: link.contactKind,
    contactHint: contact?.hint ?? null,
    invitedAt: iso(link.invitedAt),
    invitedBy: by?.name ?? null,
    inviteChannel: link.inviteChannel,
    inviteExpiresAt: isoOrNull(link.inviteExpiresAt),
    acceptedAt: isoOrNull(link.acceptedAt),
    revokedAt: isoOrNull(link.revokedAt),
    revokeReason: link.revokeReason,
    contacts,
  };
}

export const getAccess = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'portal.access.get',
  method: 'GET',
  path: '/patients/{patientId}/portal',
  summary: S('Acesso do paciente ao portal', 'The patient’s portal access', 'Acceso del paciente al portal'),
  tags: TAGS,
  permission: PORTAL_PERMS.ACCESS_READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: zAccess,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PORTAL_PERMS.ACCESS_READ, p);
    return accessView(ctx, p.id);
  },
});

const INVITE_TEXT = L(
  '{clinic} convidou você para o portal do paciente: consultas, cuidados após o procedimento, fotos e mensagens em um só lugar. Para entrar, abra o link e confirme com o código que vamos enviar: {link}',
  '{clinic} invited you to the patient portal: appointments, aftercare, photos and messages in one place. To join, open the link and confirm with the code we will send: {link}',
  '{clinic} te invitó al portal del paciente: citas, cuidados después del procedimiento, fotos y mensajes en un solo lugar. Para entrar, abre el enlace y confirma con el código que te enviaremos: {link}',
);
const INVITE_SUBJECT = L('{clinic} convidou você para o portal do paciente', '{clinic} invited you to the patient portal', '{clinic} te invitó al portal del paciente');

export const invitePatient = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'portal.access.invite',
  method: 'POST',
  path: '/patients/{patientId}/portal/invite',
  summary: S('Convidar o paciente para o portal', 'Invite the patient to the portal', 'Invitar al paciente al portal'),
  tags: TAGS,
  permission: PORTAL_PERMS.ACCESS_INVITE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'user' },
  input: z.object({ patientId: zId(), contactId: zId() }),
  output: zAccess,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId, { lock: true });
    await assertPatientAccess(ctx, PORTAL_PERMS.ACCESS_INVITE, p);
    const contact = (await invitableContacts(ctx, p.id)).find((c) => c.id === input.contactId);
    if (!contact) throw new AppError('validation_failed', { details: { fields: { contactId: 'not_invitable' } } });
    const clinicId = ctx.tenant.clinicId ?? p.primaryClinicId;
    if (!clinicId) throw new AppError('tenant_invalid', { details: { header: 'X-Clinic-Id' } });
    const [clinic] = await ctx.tx.select({ name: clinics.name }).from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.organizationId, p.organizationId)));
    if (!clinic) throw new AppError('tenant_invalid', { details: { header: 'X-Clinic-Id' } });
    const now = ctx.services.now();
    const { token, hash } = newOpaqueToken();
    const expiresAt = new Date(now.getTime() + PORTAL_POLICY.invite.ttlMs);
    const values = { clinicId, contactId: contact.id, contactKind: contact.kind, inviteTokenHash: hash, inviteExpiresAt: expiresAt, invitedBy: actor.userId, invitedAt: now, inviteChannel: contact.channel };
    const [open] = await ctx.tx.select().from(portalLinks).where(and(eq(portalLinks.patientId, p.id), inArray(portalLinks.status, ['invited', 'active']), isNull(portalLinks.deletedAt))).for('update');
    if (open?.status === 'active') throw new AppError('already_exists', { details: { resource: 'portal_access' } });
    const linkId = open?.id ?? newId();
    // A new invitation replaces the previous one (its link stops working at once).
    if (open) await ctx.tx.update(portalLinks).set(values).where(eq(portalLinks.id, open.id));
    else await ctx.tx.insert(portalLinks).values({ id: linkId, organizationId: p.organizationId, patientId: p.id, status: 'invited', ...values });

    const portalUrl = ctx.services.config.portalUrl ?? ctx.services.config.appUrl;
    const link = new URL(`/convite/${token}`, portalUrl).toString();
    const locale = isLocale(p.preferredLocale) ? p.preferredLocale : 'pt-BR';
    const text = fill(INVITE_TEXT, locale, { clinic: clinic.name, link });
    if (contact.channel === 'email') {
      const [row] = await ctx.tx.select().from(patientContacts).where(eq(patientContacts.id, contact.id));
      const to = await openText(ctx.services.crypto, 'patient_contacts', 'value', row!.id, row!.valueCiphertext);
      ctx.afterCommit(() => ctx.services.mailer.send({ to, subject: fill(INVITE_SUBJECT, locale, { clinic: clinic.name, brand: BRAND_NAME }), text, kind: 'invitation' }));
    } else {
      // WhatsApp through the messaging module (consent, opt-out, the 24-hour window and its
      // approved template, the clinic's number or the platform's — metered). The invitation
      // never falls back to the portal inbox: the patient cannot read it there yet.
      const sent = await patientMessenger().send(ctx, {
        orgId: p.organizationId,
        clinicId,
        patientId: p.id,
        purpose: 'portal_invite',
        text,
        template: { key: INVITE_TEMPLATE_KEY, params: [clinic.name, link] },
        preferredChannel: 'whatsapp',
        portalLink: null,
        source: { type: 'portal_link', id: linkId },
        actorUserId: actor.userId,
      });
      if (sent.channel !== 'whatsapp') throw new AppError('channel_not_connected', { details: { reason: 'whatsapp_unavailable', fallback: sent.channel } });
    }
    await ctx.audit({
      action: 'portal.access.invite',
      clinicId,
      targetType: 'portal_link',
      targetId: linkId,
      before: open ? { status: 'invited', contactKind: open.contactKind } : null,
      after: { status: 'invited', contactKind: contact.kind, channel: contact.channel, expiresAt: iso(expiresAt) },
      metadata: { patientId: p.id, reinvite: !!open },
    });
    return accessView(ctx, p.id);
  },
});

export const revokeAccess = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'portal.access.revoke',
  method: 'POST',
  path: '/patients/{patientId}/portal/revoke',
  summary: S('Revogar o acesso do paciente ao portal', 'Revoke the patient’s portal access', 'Revocar el acceso del paciente al portal'),
  tags: TAGS,
  permission: PORTAL_PERMS.ACCESS_REVOKE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ patientId: zId(), reason: zReason() }),
  output: zAccess,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, PORTAL_PERMS.ACCESS_REVOKE, p);
    const [open] = await ctx.tx.select().from(portalLinks).where(and(eq(portalLinks.patientId, p.id), inArray(portalLinks.status, ['invited', 'active']), isNull(portalLinks.deletedAt))).for('update');
    if (!open) throw new AppError('not_found', { details: { resource: 'portal_access' } });
    const now = ctx.services.now();
    await ctx.tx.update(portalLinks).set({ status: 'revoked', revokedAt: now, revokedBy: actor.userId, revokeReason: input.reason, inviteTokenHash: null, inviteExpiresAt: null }).where(eq(portalLinks.id, open.id));
    let sessions = 0;
    // An account left without any clinic is signed out everywhere.
    if (open.accountId) {
      // Links of other organizations are invisible under this tenant: count them in the system scope.
      const accountId = open.accountId;
      const others = await withContext(ctx.services.db, { scope: 'system' }, (tx) =>
        tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_links where account_id = ${accountId} and status = 'active' and deleted_at is null and id <> ${open.id}`),
      );
      if (Number(others.rows[0]?.n ?? 0) === 0) sessions = await revokePortalSessions(ctx.tx, now, { accountId: open.accountId }, 'access_revoked');
    }
    await ctx.audit({
      action: 'portal.access.revoke',
      clinicId: open.clinicId,
      targetType: 'portal_link',
      targetId: open.id,
      reason: input.reason,
      before: { status: open.status },
      after: { status: 'revoked' },
      metadata: { patientId: p.id, sessionsRevoked: sessions },
    });
    return accessView(ctx, p.id);
  },
});

export const accessActions = [getAccess, invitePatient, revokeAccess];
