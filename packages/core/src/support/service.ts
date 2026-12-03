import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import {
  clinics,
  newId,
  organizations,
  settings,
  supportAgents,
  supportCategories,
  supportMessages,
  supportSlaPolicies,
  supportTickets,
  users,
  withContext,
  type SupportAttachment,
  type SupportChannel,
  type Tx,
} from '@af/db';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { L, type LocalizedText } from '../i18n/index';
import { orgUsersWith } from '../network/recipients';
import { notifyNetwork } from '../network/notify';
import { DEFAULT_SLA, addSlaMinutes, type Priority } from './sla';

type TicketRow = typeof supportTickets.$inferSelect;

// ── Configuration (Founder) ───────────────────────────────────────────────────────
export interface SupportConfig {
  /** round_robin: new tickets go to the next available agent; manual: to the duty lead. */
  readonly assignment: 'round_robin' | 'manual';
  /** Breached targets escalate automatically to the assignee's lead. */
  readonly autoEscalate: boolean;
  /** A rule the Founder sets: request an AI-suggested reply for every new ticket (metered). */
  readonly autoSuggestOnNewTicket: boolean;
  /** A resolved ticket reopens when the clinic replies within this many days; afterwards it closes. */
  readonly reopenWindowDays: number;
}

export const DEFAULT_SUPPORT_CONFIG: SupportConfig = { assignment: 'round_robin', autoEscalate: true, autoSuggestOnNewTicket: false, reopenWindowDays: 7 };
export const SUPPORT_CONFIG_KEY = 'support.config';

export async function supportConfig(tx: Tx): Promise<SupportConfig> {
  const [row] = await tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.scopeType, 'platform'), eq(settings.key, SUPPORT_CONFIG_KEY), isNull(settings.deletedAt)));
  return { ...DEFAULT_SUPPORT_CONFIG, ...((row?.value as Partial<SupportConfig> | undefined) ?? {}) };
}

export async function slaPolicy(tx: Tx, priority: Priority) {
  const [row] = await tx.select().from(supportSlaPolicies).where(and(eq(supportSlaPolicies.priority, priority), isNull(supportSlaPolicies.deletedAt)));
  return row ? { firstResponseMinutes: row.firstResponseMinutes, resolutionMinutes: row.resolutionMinutes, businessHours: row.businessHours } : DEFAULT_SLA[priority];
}

// ── Encryption of message bodies (they may carry health data) ─────────────────────
export const bodyAad = (messageId: string) => aadFor('support_messages', 'body', messageId);
export const commentAad = (ticketId: string) => aadFor('support_tickets', 'satisfaction_comment', ticketId);
export const suggestionAad = (id: string) => aadFor('support_reply_suggestions', 'body', id);

// ── Context and automatic diagnostics (non-clinical) ──────────────────────────────
export type DiagnosticCode =
  | 'no_subscription'
  | 'subscription_trial'
  | 'subscription_past_due'
  | 'subscription_paused'
  | 'organization_suspended'
  | 'receiving_account_pending'
  | 'spend_paused';

export async function ticketContext(tx: Tx, organizationId: string | null, clinicId: string | null): Promise<{ context: Record<string, unknown>; diagnostics: DiagnosticCode[] }> {
  if (!organizationId) return { context: {}, diagnostics: [] };
  const r = await tx.execute<{
    org_name: string;
    org_status: string;
    org_created: Date;
    country: string;
    plan_name: string | null;
    sub_status: string | null;
    clinic_name: string | null;
    city: string | null;
    region: string | null;
    pending_accounts: number;
    paused: boolean;
  }>(sql`
    select o.name as org_name, o.status as org_status, o.created_at as org_created, o.country_code as country,
      s.plan_name, s.status as sub_status, c.name as clinic_name, coalesce(c.city, o.city, f.city) as city, coalesce(c.region, o.region, f.region) as region,
      (select count(*)::int from payment_accounts a where a.organization_id = o.id and a.deleted_at is null and a.status in ('pending', 'onboarding', 'restricted')) as pending_accounts,
      exists (select 1 from spend_kill_switches k where k.released_at is null and k.deleted_at is null and (k.scope_type = 'platform' or k.organization_id = o.id)) as paused
    from organizations o
    left join lateral (
      select p.name as plan_name, s.status from subscriptions s join plans p on p.id = s.plan_id
      where s.organization_id = o.id and s.deleted_at is null order by s.created_at desc limit 1
    ) s on true
    left join clinics c on c.id = ${clinicId}
    left join lateral (
      select city, region from clinics where organization_id = o.id and deleted_at is null order by created_at limit 1
    ) f on true
    where o.id = ${organizationId}`);
  const row = r.rows[0];
  if (!row) return { context: {}, diagnostics: [] };
  const diagnostics: DiagnosticCode[] = [];
  if (!row.sub_status || row.sub_status === 'canceled') diagnostics.push('no_subscription');
  if (row.sub_status === 'trialing') diagnostics.push('subscription_trial');
  if (row.sub_status === 'past_due') diagnostics.push('subscription_past_due');
  if (row.sub_status === 'paused') diagnostics.push('subscription_paused');
  if (row.org_status === 'suspended') diagnostics.push('organization_suspended');
  if (Number(row.pending_accounts) > 0) diagnostics.push('receiving_account_pending');
  if (row.paused) diagnostics.push('spend_paused');
  return {
    context: {
      organizationName: row.org_name,
      clinicName: row.clinic_name,
      planName: row.plan_name,
      subscriptionStatus: row.sub_status,
      city: row.city,
      region: row.region,
      countryCode: row.country,
      customerSince: new Date(row.org_created).toISOString(),
    },
    diagnostics,
  };
}

// ── Assignment and escalation (law 10: every ticket has a named owner) ────────────
async function holdsReply(services: Services, userId: string): Promise<boolean> {
  const perms = await services.permissions.forUser(userId);
  return perms.can('platform.ticket.reply', { kind: 'platform' });
}

/** The next available agent (round robin: least recently assigned, below their open limit). */
export async function pickAssignee(tx: Tx, services: Services, exclude: readonly string[] = []): Promise<string | null> {
  const rows = await tx.execute<{ user_id: string; open: number; max_open: number }>(sql`
    select a.user_id, a.max_open,
      (select count(*)::int from support_tickets t where t.assignee_user_id = a.user_id and t.deleted_at is null
         and t.status in ('open', 'pending_internal', 'pending_customer')) as open
    from support_agents a join users u on u.id = a.user_id
    where a.deleted_at is null and a.status = 'available' and u.status = 'active' and u.deleted_at is null
    order by a.last_assigned_at asc nulls first, a.created_at asc`);
  for (const r of rows.rows) {
    if (exclude.includes(r.user_id) || Number(r.open) >= Number(r.max_open)) continue;
    if (await holdsReply(services, r.user_id)) return r.user_id;
  }
  return null;
}

/** Whom a ticket escalates to: the assignee's lead, then an available manager, then the Founder. */
export async function escalationTarget(tx: Tx, services: Services, current: string | null): Promise<string | null> {
  if (current) {
    const [me] = await tx.select().from(supportAgents).where(and(eq(supportAgents.userId, current), isNull(supportAgents.deletedAt)));
    if (me?.leadUserId && me.leadUserId !== current && (await holdsReply(services, me.leadUserId))) return me.leadUserId;
  }
  const managers = await tx
    .select({ userId: supportAgents.userId })
    .from(supportAgents)
    .where(and(isNull(supportAgents.deletedAt), inArray(supportAgents.level, ['manager', 'lead']), sql`${supportAgents.status} <> 'offline'`))
    .orderBy(sql`case ${supportAgents.level} when 'manager' then 0 else 1 end`, asc(supportAgents.lastAssignedAt));
  for (const m of managers) {
    if (m.userId !== current && (await holdsReply(services, m.userId))) return m.userId;
  }
  const founder = await services.permissions.founderId();
  return founder && founder !== current ? founder : null;
}

/** Ensures the ticket has a named owner; returns the assignee. */
export async function assignTicket(tx: Tx, services: Services, ticket: TicketRow, to: string | null, by: string): Promise<string | null> {
  const config = await supportConfig(tx);
  let assignee = to;
  if (!assignee) assignee = config.assignment === 'round_robin' ? await pickAssignee(tx, services) : null;
  // Nobody available, or manual assignment: the duty lead/manager, ultimately the Founder.
  assignee ??= await escalationTarget(tx, services, null);
  if (!assignee) return null;
  const now = services.now();
  await tx.update(supportTickets).set({ assigneeUserId: assignee, assignedAt: now }).where(eq(supportTickets.id, ticket.id));
  await tx.update(supportAgents).set({ lastAssignedAt: now }).where(and(eq(supportAgents.userId, assignee), isNull(supportAgents.deletedAt)));
  if (assignee !== ticket.assigneeUserId && assignee !== by) {
    await notifyNetwork(tx, services, {
      userIds: [assignee],
      category: 'support',
      kind: 'ticket.assigned',
      title: L('Chamado atribuído a você', 'Ticket assigned to you', 'Solicitud asignada a usted'),
      body: L(`#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`),
      link: `/founder/suporte?chamado=${ticket.id}`,
      organizationId: ticket.organizationId,
      dedupeKey: `ticket.assigned:${ticket.id}:${assignee}:${now.getTime()}`,
    });
  }
  return assignee;
}

export async function escalateTicket(tx: Tx, services: Services, ticket: TicketRow, by: string | null, reason: 'manual' | 'first_response_breached' | 'resolution_breached' | 'unanswered'): Promise<string | null> {
  const target = await escalationTarget(tx, services, ticket.assigneeUserId);
  if (!target) return null;
  const now = services.now();
  await tx
    .update(supportTickets)
    .set({ assigneeUserId: target, assignedAt: now, escalationLevel: Math.min(10, ticket.escalationLevel + 1), escalatedAt: now, escalatedBy: by })
    .where(eq(supportTickets.id, ticket.id));
  const recipients = [...new Set([target, ticket.assigneeUserId].filter((u): u is string => !!u && u !== by))];
  await notifyNetwork(tx, services, {
    userIds: recipients,
    category: 'support',
    kind: reason === 'manual' ? 'ticket.escalated' : 'ticket.sla_breached',
    title:
      reason === 'manual'
        ? L('Chamado escalado para você', 'Ticket escalated to you', 'Solicitud escalada a usted')
        : L('SLA estourado · chamado escalado', 'SLA breached · ticket escalated', 'SLA vencido · solicitud escalada'),
    body: L(`#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`),
    link: `/founder/suporte?chamado=${ticket.id}`,
    organizationId: ticket.organizationId,
    dedupeKey: `ticket.escalated:${ticket.id}:${ticket.escalationLevel + 1}`,
  });
  return target;
}

// ── Tickets and messages ──────────────────────────────────────────────────────────
export interface NewTicketInput {
  readonly organizationId: string | null;
  readonly clinicId?: string | null;
  readonly requesterUserId?: string | null;
  readonly channel: SupportChannel;
  readonly categoryId?: string | null;
  readonly priority?: Priority | null;
  readonly subject: string;
  readonly body: string;
  readonly locale?: 'pt-BR' | 'en' | 'es';
  readonly attachments?: readonly SupportAttachment[];
  /** The message is the customer's (a clinic) or the team's (a ticket opened on the clinic's behalf). */
  readonly authorType?: 'customer' | 'agent';
  readonly authorUserId?: string | null;
  /** Provider message id (WhatsApp, e-mail) for dedupe. */
  readonly externalRef?: string | null;
}

export async function createTicket(tx: Tx, services: Services, input: NewTicketInput): Promise<TicketRow> {
  if (input.externalRef) {
    const [dup] = await tx.select().from(supportTickets).where(and(eq(supportTickets.channel, input.channel), eq(supportTickets.externalRef, input.externalRef)));
    if (dup) return dup;
  }
  let priority: Priority = input.priority ?? 'normal';
  if (input.categoryId) {
    const [cat] = await tx.select().from(supportCategories).where(and(eq(supportCategories.id, input.categoryId), isNull(supportCategories.deletedAt), eq(supportCategories.active, true)));
    if (!cat) throw new AppError('validation_failed', { details: { fields: { categoryId: 'validation.required' } } });
    priority = input.priority ?? cat.defaultPriority;
  }
  const policy = await slaPolicy(tx, priority);
  const now = services.now();
  const { context, diagnostics } = await ticketContext(tx, input.organizationId, input.clinicId ?? null);
  const id = newId();
  const [ticket] = await tx
    .insert(supportTickets)
    .values({
      id,
      organizationId: input.organizationId,
      clinicId: input.clinicId ?? null,
      requesterUserId: input.requesterUserId ?? null,
      channel: input.channel,
      categoryId: input.categoryId ?? null,
      priority,
      subject: input.subject,
      locale: input.locale ?? 'pt-BR',
      firstResponseDueAt: addSlaMinutes(now, policy.firstResponseMinutes, policy.businessHours),
      resolutionDueAt: addSlaMinutes(now, policy.resolutionMinutes, policy.businessHours),
      lastCustomerMessageAt: input.authorType === 'agent' ? null : now,
      awaiting: input.authorType === 'agent' ? 'customer' : 'agent',
      context,
      diagnostics,
      attachments: [...(input.attachments ?? [])],
      externalRef: input.externalRef ?? null,
      createdAt: now,
    })
    .returning();
  await addMessage(tx, services, ticket!, { authorType: input.authorType ?? 'customer', authorUserId: input.authorUserId ?? input.requesterUserId ?? null, visibility: 'public', body: input.body, attachments: input.attachments, silent: true });
  const assignee = await assignTicket(tx, services, ticket!, null, 'rule');
  const [fresh] = await tx.select().from(supportTickets).where(eq(supportTickets.id, id));
  const team = await tx.select({ userId: supportAgents.userId }).from(supportAgents).where(and(isNull(supportAgents.deletedAt), inArray(supportAgents.level, ['lead', 'manager'])));
  await notifyNetwork(tx, services, {
    userIds: [...new Set(team.map((t) => t.userId))].filter((u) => u !== assignee),
    category: 'support',
    kind: 'ticket.created',
    title: L('Novo chamado de suporte', 'New support ticket', 'Nueva solicitud de soporte'),
    body: L(`#${ticket!.number} · ${ticket!.subject}`, `#${ticket!.number} · ${ticket!.subject}`, `#${ticket!.number} · ${ticket!.subject}`),
    link: `/founder/suporte?chamado=${id}`,
    organizationId: input.organizationId,
    dedupeKey: `ticket.created:${id}`,
  });
  return fresh!;
}

/**
 * For Build 2's channels (WhatsApp, e-mail): an inbound message becomes a ticket (or a reply on the
 * open ticket of the same external thread), with the channel recorded. Runs in its own transaction.
 */
export async function createTicketFromChannel(
  services: Services,
  input: NewTicketInput & { readonly threadRef?: string | null },
): Promise<{ ticketId: string; number: number; created: boolean }> {
  return withContext(services.db, { scope: 'system' }, (tx) => ticketFromChannel(tx, services, input));
}

/** The same, inside the caller's transaction. */
export async function ticketFromChannel(tx: Tx, services: Services, input: NewTicketInput & { readonly threadRef?: string | null }): Promise<{ ticketId: string; number: number; created: boolean }> {
  if (input.threadRef) {
    const [open] = await tx
      .select()
      .from(supportTickets)
      .where(and(eq(supportTickets.channel, input.channel), eq(supportTickets.externalRef, input.threadRef), inArray(supportTickets.status, ['open', 'pending_customer', 'pending_internal', 'resolved'])));
    if (open) {
      await customerReply(tx, services, open, { body: input.body, authorUserId: input.requesterUserId ?? null, attachments: input.attachments });
      return { ticketId: open.id, number: open.number, created: false };
    }
  }
  const t = await createTicket(tx, services, { ...input, externalRef: input.threadRef ?? input.externalRef ?? null });
  return { ticketId: t.id, number: t.number, created: true };
}

export async function addMessage(
  tx: Tx,
  services: Services,
  ticket: TicketRow,
  m: {
    authorType: 'customer' | 'agent' | 'system';
    authorUserId: string | null;
    visibility: 'public' | 'internal';
    body: string;
    attachments?: readonly SupportAttachment[] | undefined;
    macroId?: string | null;
    suggestionId?: string | null;
    silent?: boolean;
  },
): Promise<string> {
  const id = newId();
  await tx.insert(supportMessages).values({
    id,
    ticketId: ticket.id,
    organizationId: ticket.organizationId,
    authorType: m.authorType,
    authorUserId: m.authorUserId,
    visibility: m.visibility,
    bodyCiphertext: services.crypto.encrypt(m.body, bodyAad(id)),
    macroId: m.macroId ?? null,
    suggestionId: m.suggestionId ?? null,
    attachments: [...(m.attachments ?? [])],
    createdAt: services.now(),
  });
  return id;
}

/** The clinic answered: back to the team, reopening a resolved ticket inside the reopen window. */
export async function customerReply(tx: Tx, services: Services, ticket: TicketRow, m: { body: string; authorUserId: string | null; attachments?: readonly SupportAttachment[] | undefined }): Promise<TicketRow> {
  if (ticket.status === 'closed') throw new AppError('invalid_state', { details: { reason: 'ticket_closed' } });
  const now = services.now();
  const config = await supportConfig(tx);
  if (ticket.status === 'resolved' && ticket.resolvedAt && now.getTime() - ticket.resolvedAt.getTime() > config.reopenWindowDays * 86_400_000) {
    throw new AppError('invalid_state', { details: { reason: 'reopen_window_passed' } });
  }
  await addMessage(tx, services, ticket, { authorType: 'customer', authorUserId: m.authorUserId, visibility: 'public', body: m.body, attachments: m.attachments });
  const reopened = ticket.status === 'resolved';
  const patch: Partial<typeof supportTickets.$inferInsert> = { lastCustomerMessageAt: now, awaiting: 'agent', status: 'open' };
  if (reopened) {
    const policy = await slaPolicy(tx, ticket.priority);
    Object.assign(patch, { reopenedCount: ticket.reopenedCount + 1, resolvedAt: null, resolutionDueAt: addSlaMinutes(now, policy.resolutionMinutes, policy.businessHours), resolutionBreachedAt: null });
  }
  const [after] = await tx.update(supportTickets).set(patch).where(eq(supportTickets.id, ticket.id)).returning();
  if (!after!.assigneeUserId) await assignTicket(tx, services, after!, null, 'rule');
  else {
    await notifyNetwork(tx, services, {
      userIds: [after!.assigneeUserId],
      category: 'support',
      kind: reopened ? 'ticket.reopened' : 'ticket.customer_replied',
      title: reopened ? L('Chamado reaberto pela clínica', 'Ticket reopened by the clinic', 'Solicitud reabierta por la clínica') : L('A clínica respondeu', 'The clinic replied', 'La clínica respondió'),
      body: L(`#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`),
      link: `/founder/suporte?chamado=${ticket.id}`,
      organizationId: ticket.organizationId,
      dedupeKey: `ticket.customer:${ticket.id}:${now.getTime()}`,
    });
  }
  const [fresh] = await tx.select().from(supportTickets).where(eq(supportTickets.id, ticket.id));
  return fresh!;
}

const STATUS_LABEL: Record<string, LocalizedText> = {
  resolved: L('Chamado resolvido', 'Ticket resolved', 'Solicitud resuelta'),
  answered: L('O suporte respondeu', 'Support replied', 'Soporte respondió'),
};

/** The team answered publicly (first response stamps the SLA) and/or changed the status. */
export async function teamReply(
  tx: Tx,
  services: Services,
  ticket: TicketRow,
  m: { body: string | null; visibility: 'public' | 'internal'; authorUserId: string; status?: 'pending_customer' | 'pending_internal' | 'resolved' | null; macroId?: string | null; suggestionId?: string | null },
): Promise<TicketRow> {
  if (ticket.status === 'closed') throw new AppError('invalid_state', { details: { reason: 'ticket_closed' } });
  const now = services.now();
  const patch: Partial<typeof supportTickets.$inferInsert> = {};
  if (m.body) {
    await addMessage(tx, services, ticket, { authorType: 'agent', authorUserId: m.authorUserId, visibility: m.visibility, body: m.body, macroId: m.macroId ?? null, suggestionId: m.suggestionId ?? null });
    if (m.visibility === 'public') {
      patch.lastAgentMessageAt = now;
      patch.awaiting = 'customer';
      patch.status = 'pending_customer';
      if (!ticket.firstRespondedAt) {
        patch.firstRespondedAt = now;
        if (now > ticket.firstResponseDueAt && !ticket.firstResponseBreachedAt) patch.firstResponseBreachedAt = ticket.firstResponseDueAt;
      }
    }
  }
  if (m.status) {
    patch.status = m.status;
    if (m.status === 'resolved') {
      patch.resolvedAt = now;
      patch.awaiting = 'none';
      if (now > ticket.resolutionDueAt && !ticket.resolutionBreachedAt) patch.resolutionBreachedAt = ticket.resolutionDueAt;
    }
    if (m.status === 'pending_internal') patch.awaiting = 'agent';
  }
  if (!ticket.assigneeUserId) {
    patch.assigneeUserId = m.authorUserId;
    patch.assignedAt = now;
  }
  const [after] = Object.keys(patch).length
    ? await tx.update(supportTickets).set(patch).where(eq(supportTickets.id, ticket.id)).returning()
    : await tx.select().from(supportTickets).where(eq(supportTickets.id, ticket.id));
  const answered = m.body && m.visibility === 'public';
  // The requester hears the answer; a ticket that came from a channel without a signed-in requester
  // (WhatsApp, e-mail) reaches the organization's people who follow its support tickets (law 10).
  const recipients = ticket.requesterUserId ? [ticket.requesterUserId] : ticket.organizationId ? await orgUsersWith(tx, ticket.organizationId, 'support.ticket.read') : [];
  if ((answered || m.status === 'resolved') && recipients.length) {
    const label = m.status === 'resolved' ? STATUS_LABEL.resolved! : STATUS_LABEL.answered!;
    await notifyNetwork(tx, services, {
      userIds: recipients,
      category: 'support',
      kind: m.status === 'resolved' ? 'ticket.resolved' : 'ticket.answered',
      title: label,
      body: L(`#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`, `#${ticket.number} · ${ticket.subject}`),
      link: `/ajuda/chamados/${ticket.id}`,
      organizationId: ticket.organizationId,
      dedupeKey: `ticket.answered:${ticket.id}:${now.getTime()}`,
    });
  }
  return after!;
}

// ── The scan job: nobody is left unanswered (law 10) ──────────────────────────────
export async function scanSupport(services: Services, opts: { limit?: number } = {}): Promise<{ assigned: number; firstResponseBreaches: number; resolutionBreaches: number; escalated: number; closed: number }> {
  const now = services.now();
  const out = { assigned: 0, firstResponseBreaches: 0, resolutionBreaches: 0, escalated: 0, closed: 0 };
  const limit = opts.limit ?? 500;
  await withContext(services.db, { scope: 'system' }, async (tx) => {
    const config = await supportConfig(tx);
    // 1. Every open ticket gets a named owner (or the duty lead, ultimately the Founder).
    const unassigned = await tx
      .select()
      .from(supportTickets)
      .where(and(isNull(supportTickets.deletedAt), isNull(supportTickets.assigneeUserId), inArray(supportTickets.status, ['open', 'pending_internal', 'pending_customer'])))
      .limit(limit)
      .for('update', { skipLocked: true });
    for (const t of unassigned) if (await assignTicket(tx, services, t, null, 'rule')) out.assigned++;
    // 2. First-response breaches.
    const late = await tx
      .select()
      .from(supportTickets)
      .where(
        and(
          isNull(supportTickets.deletedAt),
          isNull(supportTickets.firstRespondedAt),
          isNull(supportTickets.firstResponseBreachedAt),
          inArray(supportTickets.status, ['open', 'pending_internal']),
          lt(supportTickets.firstResponseDueAt, now),
        ),
      )
      .limit(limit)
      .for('update', { skipLocked: true });
    for (const t of late) {
      await tx.update(supportTickets).set({ firstResponseBreachedAt: now }).where(eq(supportTickets.id, t.id));
      out.firstResponseBreaches++;
      if (config.autoEscalate && (await escalateTicket(tx, services, t, null, 'first_response_breached'))) out.escalated++;
    }
    // 3. Resolution breaches (the clinic is not waiting on itself).
    const overdue = await tx
      .select()
      .from(supportTickets)
      .where(
        and(
          isNull(supportTickets.deletedAt),
          isNull(supportTickets.resolutionBreachedAt),
          inArray(supportTickets.status, ['open', 'pending_internal']),
          lt(supportTickets.resolutionDueAt, now),
        ),
      )
      .limit(limit)
      .for('update', { skipLocked: true });
    for (const t of overdue) {
      const [fresh] = await tx.select().from(supportTickets).where(eq(supportTickets.id, t.id));
      await tx.update(supportTickets).set({ resolutionBreachedAt: now }).where(eq(supportTickets.id, t.id));
      out.resolutionBreaches++;
      if (config.autoEscalate && (await escalateTicket(tx, services, fresh!, null, 'resolution_breached'))) out.escalated++;
    }
    // 4. Resolved tickets close after the reopen window.
    const closed = await tx
      .update(supportTickets)
      .set({ status: 'closed', closedAt: now, awaiting: 'none' })
      .where(and(eq(supportTickets.status, 'resolved'), lt(supportTickets.resolvedAt, new Date(now.getTime() - config.reopenWindowDays * 86_400_000))))
      .returning({ id: supportTickets.id });
    out.closed = closed.length;
  });
  return out;
}

/** Display names of users (for authors, assignees and the team view). */
export async function userNames(tx: Tx, ids: readonly (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map();
  const rows = await tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function orgNames(tx: Tx, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map();
  const rows = await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(inArray(organizations.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function clinicNames(tx: Tx, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map();
  const rows = await tx.select({ id: clinics.id, name: clinics.name }).from(clinics).where(inArray(clinics.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

