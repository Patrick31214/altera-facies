import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  clinics,
  conversations,
  messages,
  messagingContacts,
  messagingSettings,
  newId,
  patientContacts,
  patients,
  users,
  whatsappAccounts,
  withContext,
  type OpeningHours,
  type Tx,
} from '@af/db';
import type { ActionContext, Services } from '../../actions/types';
import { aadFor } from '../../crypto/fields';
import { clinicChannel, defineRealtimeTopic, recordChannel } from '../../platform/realtime';
import { hintOf } from '../clinical/crypto';

/**
 * Messaging storage helpers shared by the actions (inside the request's RLS transaction) and the
 * worker (system scope): contacts, conversations, messages, settings, channel resolution,
 * opening hours and the people who receive notifications and escalations.
 */
export interface DbCtx {
  readonly tx: Tx;
  readonly services: Services;
  afterCommit(fn: () => Promise<void>): void;
}

/** Runs `fn` in a system-scope transaction (worker, webhooks) and its after-commit hooks after it. */
export async function runSystem<T>(services: Services, fn: (c: DbCtx) => Promise<T>): Promise<T> {
  const after: (() => Promise<void>)[] = [];
  const out = await withContext(services.db, { scope: 'system' }, (tx) =>
    fn({ tx, services, afterCommit: (f) => after.push(f) }),
  );
  for (const f of after) {
    try {
      await f();
    } catch (error) {
      console.error('[messaging] after-commit hook failed', error);
    }
  }
  return out;
}

export const dbCtx = (ctx: ActionContext): DbCtx => ({
  tx: ctx.tx,
  services: ctx.services,
  afterCommit: (f) => ctx.afterCommit(f),
});

// ── Realtime ─────────────────────────────────────────────────────────────────────
export const INBOX_TOPIC = defineRealtimeTopic({
  topic: 'inbox',
  level: 'clinic',
  permission: 'messaging.conversation.read',
});
export const CONVERSATION_TOPIC = defineRealtimeTopic({
  topic: 'conversation',
  level: 'record',
  permission: 'messaging.conversation.read',
});

export function publishConversation(
  c: DbCtx,
  conv: { organizationId: string; clinicId: string; id: string },
  type: string,
  data: Record<string, unknown> = {},
): void {
  c.afterCommit(async () => {
    await c.services.realtime.publish(clinicChannel(conv.organizationId, conv.clinicId, INBOX_TOPIC.topic), {
      type: 'conversation.updated',
      data: { conversationId: conv.id, change: type },
    });
    await c.services.realtime.publish(
      recordChannel(conv.organizationId, conv.clinicId, CONVERSATION_TOPIC.topic, conv.id),
      { type, data: { conversationId: conv.id, ...data } },
    );
  });
}

// ── Encryption helpers ───────────────────────────────────────────────────────────
export const seal = (services: Services, table: string, column: string, id: string, value: string) =>
  services.crypto.encrypt(value, aadFor(table, column, id));
export const open = (services: Services, table: string, column: string, id: string, value: string | null) =>
  value ? services.crypto.decrypt(value, aadFor(table, column, id)) : Promise.resolve(null);

/** WhatsApp ids are E.164 digits without "+". */
export const e164FromWaId = (waId: string) => `+${waId.replace(/\D/g, '')}`;
export const waIdFromE164 = (e164: string) => e164.replace(/\D/g, '');
export const phoneBidx = (services: Services, e164: string) => services.crypto.blindIndex('phone', e164);

// ── Settings ─────────────────────────────────────────────────────────────────────
export type SettingsRow = typeof messagingSettings.$inferSelect;

export function defaultSettings(orgId: string, clinicId: string): SettingsRow {
  const now = new Date(0);
  return {
    id: '00000000-0000-0000-0000-000000000000',
    organizationId: orgId,
    clinicId,
    assignmentMode: 'manual',
    defaultAssigneeId: null,
    slaFirstResponseMinutes: 15,
    slaEscalationMinutes: 30,
    escalationUserIds: [],
    openingHours: {},
    autoDraft: false,
    outsideHoursAckEnabled: false,
    outsideHoursAckText: null,
    faqs: [],
    emergencyPhone: null,
    addressText: null,
    emailFallback: true,
    portalFallback: true,
    createdAt: now,
    createdBy: null,
    updatedAt: now,
    updatedBy: null,
    deletedAt: null,
    deletedBy: null,
    deletionReason: null,
  };
}

export async function loadSettings(tx: Tx, orgId: string, clinicId: string): Promise<SettingsRow> {
  const [s] = await tx
    .select()
    .from(messagingSettings)
    .where(and(eq(messagingSettings.clinicId, clinicId), isNull(messagingSettings.deletedAt)));
  return s ?? defaultSettings(orgId, clinicId);
}

export async function clinicInfo(c: Pick<DbCtx, 'tx' | 'services'>, clinicId: string) {
  const [row] = await c.tx
    .select({
      id: clinics.id,
      name: clinics.name,
      timeZone: clinics.timeZone,
      phoneCiphertext: clinics.phoneCiphertext,
      organizationId: clinics.organizationId,
    })
    .from(clinics)
    .where(eq(clinics.id, clinicId));
  if (!row) return null;
  const phone = await open(c.services, 'clinics', 'phone', row.id, row.phoneCiphertext).catch(() => null);
  return { ...row, phone };
}

// ── Opening hours (clinic time zone) ─────────────────────────────────────────────
type Day = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
const minutes = (hhmm: string) => {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

function localParts(at: Date, timeZone: string): { day: Day; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const wd = (parts.find((p) => p.type === 'weekday')?.value ?? 'Sun').toLowerCase().slice(0, 3) as Day;
  return {
    day: wd,
    minute:
      Number(parts.find((p) => p.type === 'hour')?.value ?? 0) * 60 +
      Number(parts.find((p) => p.type === 'minute')?.value ?? 0),
  };
}

/** No hours configured = always open (SLA timers run all the time). */
export function hasOpeningHours(hours: OpeningHours): boolean {
  return Object.values(hours).some((ranges) => (ranges?.length ?? 0) > 0);
}

export function isOpen(hours: OpeningHours, timeZone: string, at: Date): boolean {
  if (!hasOpeningHours(hours)) return true;
  const { day, minute } = localParts(at, timeZone);
  return (hours[day] ?? []).some(([from, to]) => minute >= minutes(from) && minute < minutes(to));
}

/** The next instant the clinic is open (minute precision), at most 8 days ahead. */
export function nextOpening(hours: OpeningHours, timeZone: string, at: Date): Date {
  if (isOpen(hours, timeZone, at)) return at;
  const start = new Date(at);
  start.setUTCSeconds(0, 0);
  for (let i = 1; i <= 8 * 24 * 4; i++) {
    const t = new Date(start.getTime() + i * 15 * 60_000);
    if (isOpen(hours, timeZone, t)) {
      // refine to the minute
      for (let m = 14; m >= 0; m--) {
        const prev = new Date(t.getTime() - (15 - m) * 60_000);
        if (prev > at && isOpen(hours, timeZone, prev)) return prev;
      }
      return t;
    }
  }
  return at;
}

/** When an unanswered inbound at `at` breaches its first-response SLA (opening hours respected). */
export function slaDue(settings: SettingsRow, timeZone: string, at: Date): Date {
  const from = nextOpening(settings.openingHours, timeZone, at);
  return new Date(from.getTime() + settings.slaFirstResponseMinutes * 60_000);
}

// ── Channels ─────────────────────────────────────────────────────────────────────
export type AccountRow = typeof whatsappAccounts.$inferSelect;

export async function clinicAccount(tx: Tx, clinicId: string): Promise<AccountRow | null> {
  const [a] = await tx
    .select()
    .from(whatsappAccounts)
    .where(and(eq(whatsappAccounts.clinicId, clinicId), isNull(whatsappAccounts.deletedAt)));
  return a ?? null;
}

// ── Contacts ─────────────────────────────────────────────────────────────────────
export type ContactRow = typeof messagingContacts.$inferSelect;

/** Finds or creates the contact behind a phone number; links the patient when exactly one matches. */
export async function contactByPhone(
  c: DbCtx,
  orgId: string,
  clinicId: string | null,
  e164: string,
  profileName: string | null,
): Promise<{ contact: ContactRow; created: boolean }> {
  const bidx = phoneBidx(c.services, e164);
  const [existing] = await c.tx
    .select()
    .from(messagingContacts)
    .where(
      and(
        eq(messagingContacts.organizationId, orgId),
        eq(messagingContacts.phoneBidx, bidx),
        isNull(messagingContacts.deletedAt),
      ),
    );
  if (existing) {
    if (profileName && !existing.profileNameCiphertext) {
      await c.tx
        .update(messagingContacts)
        .set({
          profileNameCiphertext: seal(
            c.services,
            'messaging_contacts',
            'profile_name',
            existing.id,
            profileName,
          ),
        })
        .where(eq(messagingContacts.id, existing.id));
    }
    if (!existing.patientId) {
      const patientId = await patientByPhone(c.tx, orgId, bidx);
      if (patientId) {
        await c.tx.update(messagingContacts).set({ patientId }).where(eq(messagingContacts.id, existing.id));
        return { contact: { ...existing, patientId }, created: false };
      }
    }
    return { contact: existing, created: false };
  }
  const id = newId();
  const patientId = await patientByPhone(c.tx, orgId, bidx);
  const [row] = await c.tx
    .insert(messagingContacts)
    .values({
      id,
      organizationId: orgId,
      clinicId,
      patientId,
      phoneCiphertext: seal(c.services, 'messaging_contacts', 'phone', id, e164),
      phoneBidx: bidx,
      phoneHint: hintOf(e164),
      profileNameCiphertext: profileName
        ? seal(c.services, 'messaging_contacts', 'profile_name', id, profileName)
        : null,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [again] = await c.tx
      .select()
      .from(messagingContacts)
      .where(
        and(
          eq(messagingContacts.organizationId, orgId),
          eq(messagingContacts.phoneBidx, bidx),
          isNull(messagingContacts.deletedAt),
        ),
      );
    return { contact: again!, created: false };
  }
  return { contact: row, created: true };
}

async function patientByPhone(tx: Tx, orgId: string, bidx: Buffer): Promise<string | null> {
  const rows = await tx
    .selectDistinct({ patientId: patientContacts.patientId })
    .from(patientContacts)
    .innerJoin(patients, and(eq(patients.id, patientContacts.patientId), isNull(patients.deletedAt)))
    .where(
      and(
        eq(patientContacts.organizationId, orgId),
        eq(patientContacts.kind, 'phone'),
        eq(patientContacts.valueBidx, bidx),
        isNull(patientContacts.deletedAt),
      ),
    )
    .limit(2);
  return rows.length === 1 ? rows[0]!.patientId : null;
}

/** The patient's WhatsApp phone (primary first), decrypted. */
export async function patientWhatsApp(
  c: Pick<DbCtx, 'tx' | 'services'>,
  patientId: string,
): Promise<string | null> {
  const rows = await c.tx
    .select()
    .from(patientContacts)
    .where(
      and(
        eq(patientContacts.patientId, patientId),
        eq(patientContacts.kind, 'phone'),
        isNull(patientContacts.deletedAt),
      ),
    )
    .orderBy(desc(patientContacts.whatsapp), desc(patientContacts.isPrimary));
  const r = rows.find((x) => x.whatsapp) ?? null;
  return r ? open(c.services, 'patient_contacts', 'value', r.id, r.valueCiphertext) : null;
}

export async function patientEmail(
  c: Pick<DbCtx, 'tx' | 'services'>,
  patientId: string,
): Promise<string | null> {
  const rows = await c.tx
    .select()
    .from(patientContacts)
    .where(
      and(
        eq(patientContacts.patientId, patientId),
        eq(patientContacts.kind, 'email'),
        isNull(patientContacts.deletedAt),
      ),
    )
    .orderBy(desc(patientContacts.isPrimary));
  const r = rows[0];
  return r ? open(c.services, 'patient_contacts', 'value', r.id, r.valueCiphertext) : null;
}

/** The contact the clinic uses for a patient: their WhatsApp phone, else a portal-only contact. */
export async function contactForPatient(
  c: DbCtx,
  orgId: string,
  clinicId: string,
  patientId: string,
): Promise<ContactRow> {
  const phone = await patientWhatsApp(c, patientId);
  if (phone) {
    const { contact } = await contactByPhone(c, orgId, clinicId, phone, null);
    if (contact.patientId !== patientId) {
      await c.tx.update(messagingContacts).set({ patientId }).where(eq(messagingContacts.id, contact.id));
      return { ...contact, patientId };
    }
    return contact;
  }
  const [existing] = await c.tx
    .select()
    .from(messagingContacts)
    .where(
      and(
        eq(messagingContacts.organizationId, orgId),
        eq(messagingContacts.patientId, patientId),
        isNull(messagingContacts.phoneBidx),
        isNull(messagingContacts.deletedAt),
      ),
    );
  if (existing) return existing;
  const [row] = await c.tx
    .insert(messagingContacts)
    .values({ id: newId(), organizationId: orgId, clinicId, patientId })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [again] = await c.tx
    .select()
    .from(messagingContacts)
    .where(
      and(
        eq(messagingContacts.organizationId, orgId),
        eq(messagingContacts.patientId, patientId),
        isNull(messagingContacts.phoneBidx),
        isNull(messagingContacts.deletedAt),
      ),
    );
  return again!;
}

// ── Conversations and messages ───────────────────────────────────────────────────
export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;

export async function conversationFor(
  c: DbCtx,
  input: {
    orgId: string;
    clinicId: string;
    contact: ContactRow;
    channel: ConversationRow['channel'];
    firstContact?: boolean;
  },
): Promise<{ conversation: ConversationRow; created: boolean }> {
  const [existing] = await c.tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.clinicId, input.clinicId),
        eq(conversations.contactId, input.contact.id),
        isNull(conversations.deletedAt),
      ),
    )
    .for('update');
  if (existing) {
    const patch: Partial<ConversationRow> = {};
    if (existing.channel !== input.channel && input.channel !== 'portal') patch.channel = input.channel;
    if (!existing.patientId && input.contact.patientId) patch.patientId = input.contact.patientId;
    if (Object.keys(patch).length) {
      const [u] = await c.tx
        .update(conversations)
        .set(patch)
        .where(eq(conversations.id, existing.id))
        .returning();
      return { conversation: u!, created: false };
    }
    return { conversation: existing, created: false };
  }
  const [row] = await c.tx
    .insert(conversations)
    .values({
      id: newId(),
      organizationId: input.orgId,
      clinicId: input.clinicId,
      contactId: input.contact.id,
      patientId: input.contact.patientId,
      channel: input.channel,
      firstContact: input.firstContact ?? false,
    })
    .onConflictDoNothing()
    .returning();
  if (row) return { conversation: row, created: true };
  const [again] = await c.tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.clinicId, input.clinicId),
        eq(conversations.contactId, input.contact.id),
        isNull(conversations.deletedAt),
      ),
    );
  return { conversation: again!, created: false };
}

export interface Preview {
  readonly text: string | null;
  readonly kind: MessageRow['kind'];
  readonly mediaKind?: MessageRow['mediaKind'];
}

export const sealPreview = (services: Services, conversationId: string, p: Preview) =>
  seal(
    services,
    'conversations',
    'last_preview',
    conversationId,
    JSON.stringify({ ...p, text: p.text ? p.text.slice(0, 160) : null }),
  );
export async function openPreview(
  services: Services,
  conversationId: string,
  ciphertext: string | null,
): Promise<Preview | null> {
  const s = await open(services, 'conversations', 'last_preview', conversationId, ciphertext).catch(
    () => null,
  );
  return s ? (JSON.parse(s) as Preview) : null;
}

export type NewMessage = Omit<
  typeof messages.$inferInsert,
  'id' | 'conversationId' | 'organizationId' | 'clinicId' | 'bodyCiphertext' | 'templateParamsCiphertext'
> & {
  readonly id?: string;
  readonly body?: string | null;
  readonly templateParams?: readonly string[] | null;
};

/** Inserts a message (body encrypted) and updates the conversation's summary. Returns null on a duplicate provider id. */
export async function appendMessage(
  c: DbCtx,
  conv: ConversationRow,
  m: NewMessage,
): Promise<MessageRow | null> {
  const id = m.id ?? newId();
  const { body, templateParams, ...rest } = m;
  const [row] = await c.tx
    .insert(messages)
    .values({
      ...rest,
      id,
      conversationId: conv.id,
      organizationId: conv.organizationId,
      clinicId: conv.clinicId,
      bodyCiphertext: body ? seal(c.services, 'messages', 'body', id, body) : null,
      templateParamsCiphertext: templateParams?.length
        ? seal(c.services, 'messages', 'template_params', id, JSON.stringify(templateParams))
        : null,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return null;
  if (row.kind !== 'system' && row.direction !== 'internal') {
    const at = row.createdAt;
    const patch: Partial<ConversationRow> = {
      lastMessageAt: at,
      lastDirection: row.direction,
      lastPreviewCiphertext: sealPreview(c.services, conv.id, {
        text: body ?? null,
        kind: row.kind,
        mediaKind: row.mediaKind ?? null,
      }),
    };
    if (row.direction === 'inbound') {
      patch.lastInboundAt = at;
    } else {
      patch.lastOutboundAt = at;
    }
    await c.tx
      .update(conversations)
      .set({
        ...patch,
        ...(row.direction === 'inbound' ? { unreadCount: sql`${conversations.unreadCount} + 1` } : {}),
      })
      .where(eq(conversations.id, conv.id));
  } else if (row.direction === 'internal') {
    await c.tx.update(conversations).set({ updatedAt: row.createdAt }).where(eq(conversations.id, conv.id));
  }
  publishConversation(c, conv, 'message.created', { messageId: row.id });
  return row;
}

/** A timeline event in the conversation ("atribuída a Rita", "escalada à gerente"). */
export function systemMessage(
  c: DbCtx,
  conv: ConversationRow,
  code: string,
  params: Record<string, string | number | null> = {},
  authorUserId: string | null = null,
) {
  return appendMessage(c, conv, {
    direction: 'internal',
    kind: 'system',
    authorType: authorUserId ? 'user' : 'system',
    authorUserId,
    channel: 'internal',
    systemCode: code,
    systemParams: params,
    status: 'received',
  });
}

export async function messageBody(
  services: Services,
  m: Pick<MessageRow, 'id' | 'bodyCiphertext'>,
): Promise<string | null> {
  return open(services, 'messages', 'body', m.id, m.bodyCiphertext).catch(() => null);
}

// ── People ───────────────────────────────────────────────────────────────────────
/**
 * Active users holding `key` over the clinic (unit grant), or over the whole organization when
 * `orgWide` (organization grants only). Used for notifications and escalation chains.
 */
export async function holders(
  services: Services,
  key: string,
  orgId: string,
  clinicId: string | null,
  opts: { orgWide?: boolean } = {},
): Promise<string[]> {
  const r = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ user_id: string }>(sql`
      select distinct g.user_id from grants g
      join users u on u.id = g.user_id and u.status = 'active' and u.deleted_at is null
      join memberships m on m.user_id = g.user_id and m.organization_id = ${orgId} and m.status = 'active' and m.deleted_at is null
      where g.permission_key = ${key} and g.deleted_at is null and (g.expires_at is null or g.expires_at > now())
        and g.organization_id = ${orgId}
        and (${opts.orgWide ? sql`g.scope_type = 'organization'` : sql`(g.scope_type = 'organization' or (g.scope_type = 'clinic' and g.clinic_id = ${clinicId}))`})
      order by g.user_id
      limit 200`),
  );
  return r.rows.map((x) => x.user_id);
}

export async function userNames(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name]));
}
