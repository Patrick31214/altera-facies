import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  grants,
  invitations,
  leadActivities,
  leads,
  memberships,
  newId,
  organizations,
  paymentPayouts,
  roles,
  salesAgents,
  salesCommissions,
  salesPayoutItems,
  salesTargets,
  settings,
  subscriptions,
  temporaryAccessLinks,
  users,
  waitlistEntries,
  workQueueItems,
  workQueueSettings,
  type LeadStage,
  type Tx,
  type WorkQueue,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext, Services } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { L } from '../i18n/index';
import { divRound, percentOf } from '../money/index';
import { normalizeEmail } from '../validators/index';
import { countryName, loadCountrySettings, normalizePhoneFor, zCountryCode } from '../countries/index';
import { permissionDefinition } from '../permissions/catalog';
import { billingHooks } from '../billing/hooks';
import { notifyNetwork } from '../network/notify';
import { aadWaitlist } from '../growth/waitlist';
import { DEFAULT_SLA, QUEUES, closeQueueItems, openQueueItem, reassignQueueItems } from '../growth/queues';
import { emailAad } from '../auth/users';
import { assertCanGrant, expandRole, insertGrant, rolePermissionList, toGrantSpec } from './team-grants';
import { createInvitation } from './team';
import { createOrganization } from './founder-org';
import { createSubscription, netMrr } from './founder-subscriptions';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';

const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'sales'] };
const P = { kind: 'platform' as const };
export const LEAD_STAGES: readonly LeadStage[] = ['new', 'contacted', 'demo_scheduled', 'demo_done', 'trial', 'won', 'lost'];
const LOST_REASONS = ['price', 'timing', 'competitor', 'no_fit', 'no_response', 'other'] as const;

const leadAad = (column: 'name' | 'email' | 'phone', id: string) => aadFor('leads', column, id);

/** Whether the actor sees every lead (managers) or only their own (agents). */
function seesAll(ctx: ActionContext): boolean {
  return Boolean(ctx.perms?.can('platform.lead.read', P));
}
function manages(ctx: ActionContext): boolean {
  return Boolean(ctx.perms?.can('platform.lead.manage', P));
}

/** The active agent with the fewest open leads among those covering the country (none = unassigned). */
export async function autoAssignee(tx: Tx, country: string): Promise<string | null> {
  const r = await tx.execute<{ user_id: string }>(sql`
    select a.user_id from sales_agents a join users u on u.id = a.user_id and u.status = 'active' and u.deleted_at is null
    where a.deleted_at is null and a.status = 'active' and (cardinality(a.countries) = 0 or ${country} = any(a.countries))
    order by (select count(*) from leads l where l.owner_user_id = a.user_id and l.deleted_at is null and l.stage not in ('won', 'lost')), a.created_at
    limit 1`);
  return r.rows[0]?.user_id ?? null;
}

async function notifyAssigned(tx: Tx, services: Services, leadId: string, owner: string | null, label: string, country: string) {
  if (!owner) return;
  const where = countryName(country, 'pt-BR');
  await notifyNetwork(tx, services, {
    userIds: [owner],
    category: 'sales',
    kind: 'lead.assigned',
    title: L('Novo lead para você', 'A new lead for you', 'Un nuevo lead para usted'),
    body: L(`${label} · ${where}`, `${label} · ${countryName(country, 'en')}`, `${label} · ${countryName(country, 'es')}`),
    link: `/founder/agentes/leads/${leadId}`,
    dedupeKey: `lead.assigned:${leadId}:${owner}`,
  });
}

/** Confirmed waitlist entries feed the pipeline: one lead per entry (idempotent). */
export async function leadFromWaitlist(ctx: ActionContext, entry: typeof waitlistEntries.$inferSelect): Promise<string> {
  if (entry.leadId) return entry.leadId;
  const { crypto } = ctx.services;
  const email = entry.emailCiphertext ? await crypto.decrypt(entry.emailCiphertext, aadWaitlist('email', entry.id)) : null;
  const name = entry.nameCiphertext ? await crypto.decrypt(entry.nameCiphertext, aadWaitlist('name', entry.id)) : '—';
  const phone = entry.phoneCiphertext ? await crypto.decrypt(entry.phoneCiphertext, aadWaitlist('phone', entry.id)) : null;
  const bidx = email ? crypto.blindIndex('email', email) : null;
  const [existing] = bidx ? await ctx.tx.select({ id: leads.id }).from(leads).where(and(eq(leads.emailBidx, bidx), isNull(leads.deletedAt))) : [];
  let leadId = existing?.id;
  const now = ctx.services.now();
  if (!leadId) {
    leadId = newId();
    const owner = await autoAssignee(ctx.tx, entry.countryCode);
    await ctx.tx.insert(leads).values({
      id: leadId,
      source: entry.referredById ? 'referral' : 'waitlist',
      waitlistEntryId: entry.id,
      countryCode: entry.countryCode,
      locale: entry.locale,
      nameCiphertext: crypto.encrypt(name, leadAad('name', leadId)),
      emailCiphertext: email ? crypto.encrypt(email, leadAad('email', leadId)) : null,
      emailBidx: bidx,
      phoneCiphertext: phone ? crypto.encrypt(phone, leadAad('phone', leadId)) : null,
      phoneBidx: phone ? crypto.blindIndex('phone', phone) : null,
      clinicName: entry.clinicName,
      profession: entry.profession,
      ownerUserId: owner,
    });
    await openQueueItem(ctx.tx, { queue: 'lead_contact', subjectType: 'lead', subjectId: leadId, title: entry.clinicName ?? name, assigneeUserId: owner, now });
    await notifyAssigned(ctx.tx, ctx.services, leadId, owner, entry.clinicName ?? name, entry.countryCode);
  }
  await ctx.tx.update(waitlistEntries).set({ leadId }).where(eq(waitlistEntries.id, entry.id));
  return leadId;
}

// ── Leads ─────────────────────────────────────────────────────────────────────────
const zLead = z.object({
  id: zId(),
  source: z.string(),
  countryCode: z.string(),
  locale: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  clinicName: z.string().nullable(),
  profession: z.string().nullable(),
  stage: z.enum(['new', 'contacted', 'demo_scheduled', 'demo_done', 'trial', 'won', 'lost']),
  lostReason: z.string().nullable(),
  lostNote: z.string().nullable(),
  ownerUserId: zId().nullable(),
  ownerName: z.string().nullable(),
  organizationId: zId().nullable(),
  subscriptionId: zId().nullable(),
  nextAction: z.string().nullable(),
  nextActionDueAt: zIso().nullable(),
  demoAt: zIso().nullable(),
  wonAt: zIso().nullable(),
  lostAt: zIso().nullable(),
  mrrCents: z.number().int().nullable(),
  currency: z.string().nullable(),
  waitlistEntryId: zId().nullable(),
  createdAt: zIso(),
  updatedAt: zIso(),
});

async function leadOut(ctx: ActionContext, l: typeof leads.$inferSelect, ownerName: string | null) {
  const { crypto } = ctx.services;
  return {
    id: l.id,
    source: l.source,
    countryCode: l.countryCode,
    locale: l.locale,
    name: await crypto.decrypt(l.nameCiphertext, leadAad('name', l.id)),
    email: l.emailCiphertext ? await crypto.decrypt(l.emailCiphertext, leadAad('email', l.id)) : null,
    phone: l.phoneCiphertext ? await crypto.decrypt(l.phoneCiphertext, leadAad('phone', l.id)) : null,
    clinicName: l.clinicName,
    profession: l.profession,
    stage: l.stage,
    lostReason: l.lostReason,
    lostNote: l.lostNote,
    ownerUserId: l.ownerUserId,
    ownerName,
    organizationId: l.organizationId,
    subscriptionId: l.subscriptionId,
    nextAction: l.nextAction,
    nextActionDueAt: isoOrNull(l.nextActionDueAt),
    demoAt: isoOrNull(l.demoAt),
    wonAt: isoOrNull(l.wonAt),
    lostAt: isoOrNull(l.lostAt),
    mrrCents: l.mrrCents,
    currency: l.currency,
    waitlistEntryId: l.waitlistEntryId,
    createdAt: iso(l.createdAt),
    updatedAt: iso(l.updatedAt),
  };
}

/** The lead, if the actor may act on it (agents: only their own). */
async function leadFor(ctx: ActionContext, id: string, opts: { lock?: boolean } = {}) {
  const q = ctx.tx.select().from(leads).where(and(eq(leads.id, id), isNull(leads.deletedAt)));
  const [l] = opts.lock ? await q.for('update') : await q;
  if (!l) throw new AppError('not_found', { details: { resource: 'lead' } });
  if (!seesAll(ctx) && l.ownerUserId !== requireActor(ctx).userId) throw new AppError('not_found', { details: { resource: 'lead' } });
  return l;
}

async function ownerName(tx: Tx, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [u] = await tx.select({ n: users.displayName }).from(users).where(eq(users.id, userId));
  return u?.n ?? null;
}

async function assertAgent(tx: Tx, userId: string): Promise<void> {
  const [a] = await tx.select({ id: salesAgents.id }).from(salesAgents).where(and(eq(salesAgents.userId, userId), isNull(salesAgents.deletedAt), eq(salesAgents.status, 'active')));
  if (!a) throw new AppError('validation_failed', { details: { fields: { ownerUserId: 'validation.agent' } } });
}

export const listLeads = defineAction({
  ...platform,
  id: 'sales.lead.list',
  method: 'GET',
  path: '/founder/leads',
  summary: S('Leads (agentes veem só os seus)', 'Leads (agents see only their own)', 'Leads (los agentes ven solo los suyos)'),
  permission: 'sales.lead.work',
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    stage: z.enum(['new', 'contacted', 'demo_scheduled', 'demo_done', 'trial', 'won', 'lost']).optional(),
    ownerUserId: z.union([zId(), z.literal('me'), z.literal('none')]).optional(),
    countryCode: zCountryCode().optional(),
    email: z.string().max(254).optional(),
  }),
  output: pageOutput(zLead).extend({ stages: z.record(z.string(), z.number().int()) }),
  handler: async (ctx, input) => {
    const me = requireActor(ctx).userId;
    const all = seesAll(ctx);
    const owner = !all || input.ownerUserId === 'me' ? me : input.ownerUserId === 'none' ? null : (input.ownerUserId ?? undefined);
    const email = input.email ? normalizeEmail(input.email) : null;
    const base = and(
      isNull(leads.deletedAt),
      owner === undefined ? undefined : owner === null ? isNull(leads.ownerUserId) : eq(leads.ownerUserId, owner),
      input.countryCode ? eq(leads.countryCode, input.countryCode) : undefined,
      input.email ? (email ? eq(leads.emailBidx, ctx.services.crypto.blindIndex('email', email)) : sql`false`) : undefined,
    );
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ l: leads, owner: users.displayName })
      .from(leads)
      .leftJoin(users, eq(users.id, leads.ownerUserId))
      .where(and(base, input.stage ? eq(leads.stage, input.stage) : undefined, cursor ? sql`(${leads.createdAt}, ${leads.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
      .orderBy(desc(leads.createdAt), desc(leads.id))
      .limit(limit + 1);
    const counts = await ctx.tx.select({ stage: leads.stage, n: sql<number>`count(*)::int` }).from(leads).where(base).groupBy(leads.stage);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await Promise.all(page.map(({ l, owner: n }) => leadOut(ctx, l, n))),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.l.createdAt), last.l.id]) : null,
      stages: Object.fromEntries(counts.map((c) => [c.stage, Number(c.n)])),
    };
  },
});

const zActivity = z.object({ id: zId(), kind: z.string(), body: z.string().nullable(), occurredAt: zIso(), actorName: z.string().nullable(), metadata: z.unknown() });

export const getLead = defineAction({
  ...platform,
  id: 'sales.lead.get',
  method: 'GET',
  path: '/founder/leads/{leadId}',
  summary: S('Um lead com atividades e itens de fila', 'A lead with activities and queue items', 'Un lead con actividades y elementos de cola'),
  permission: 'sales.lead.work',
  audit: 'read',
  ai: 'read',
  input: z.object({ leadId: zId() }),
  output: z.object({
    lead: zLead,
    activities: z.array(zActivity),
    queue: z.array(z.object({ id: zId(), queue: z.string(), title: z.string(), dueAt: zIso(), status: z.string(), breached: z.boolean() })),
  }),
  handler: async (ctx, input) => {
    const l = await leadFor(ctx, input.leadId);
    const acts = await ctx.tx
      .select({ a: leadActivities, actor: users.displayName })
      .from(leadActivities)
      .leftJoin(users, eq(users.id, leadActivities.actorUserId))
      .where(and(eq(leadActivities.leadId, l.id), isNull(leadActivities.deletedAt)))
      .orderBy(desc(leadActivities.occurredAt), desc(leadActivities.id))
      .limit(100);
    const items = await ctx.tx.select().from(workQueueItems).where(and(eq(workQueueItems.subjectId, l.id), isNull(workQueueItems.deletedAt))).orderBy(desc(workQueueItems.createdAt)).limit(20);
    return {
      lead: await leadOut(ctx, l, await ownerName(ctx.tx, l.ownerUserId)),
      activities: acts.map(({ a, actor }) => ({ id: a.id, kind: a.kind, body: a.body, occurredAt: iso(a.occurredAt), actorName: actor, metadata: a.metadata })),
      queue: items.map((i) => ({ id: i.id, queue: i.queue, title: i.title, dueAt: iso(i.dueAt), status: i.status, breached: i.breachedAt !== null })),
    };
  },
});

const zLeadFields = {
  name: z.string().trim().min(2).max(120),
  email: z.string().max(254).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  clinicName: z.string().trim().max(200).nullable().optional(),
  profession: z.string().trim().max(80).nullable().optional(),
};

function contactColumns(ctx: ActionContext, id: string, country: string, input: { name?: string; email?: string | null; phone?: string | null }) {
  const { crypto } = ctx.services;
  const out: Partial<typeof leads.$inferInsert> = {};
  if (input.name !== undefined) out.nameCiphertext = crypto.encrypt(input.name, leadAad('name', id));
  if (input.email !== undefined) {
    const e = input.email ? normalizeEmail(input.email) : null;
    if (input.email && !e) throw new AppError('validation_failed', { details: { fields: { email: 'validation.email' } } });
    out.emailCiphertext = e ? crypto.encrypt(e, leadAad('email', id)) : null;
    out.emailBidx = e ? crypto.blindIndex('email', e) : null;
  }
  if (input.phone !== undefined) {
    const p = input.phone ? normalizePhoneFor(input.phone, country) : null;
    if (input.phone && !p) throw new AppError('validation_failed', { details: { fields: { phone: 'validation.phone' } } });
    out.phoneCiphertext = p ? crypto.encrypt(p, leadAad('phone', id)) : null;
    out.phoneBidx = p ? crypto.blindIndex('phone', p) : null;
  }
  return out;
}

async function insertLead(ctx: ActionContext, input: { name: string; email?: string | null; phone?: string | null; clinicName?: string | null; profession?: string | null; countryCode: string; locale?: string; source: 'manual' | 'import' | 'site'; ownerUserId?: string | null }) {
  const me = requireActor(ctx).userId;
  const id = newId();
  const cols = contactColumns(ctx, id, input.countryCode, input);
  if (cols.emailBidx) {
    const [dup] = await ctx.tx.select({ id: leads.id }).from(leads).where(and(eq(leads.emailBidx, cols.emailBidx), isNull(leads.deletedAt)));
    if (dup) throw new AppError('already_exists', { details: { reason: 'lead_exists', leadId: dup.id } });
  }
  let owner: string | null;
  if (input.ownerUserId !== undefined) {
    if (input.ownerUserId !== me && !manages(ctx)) throw new AppError('permission_denied', { details: { permission: 'platform.lead.manage' } });
    if (input.ownerUserId) await assertAgent(ctx.tx, input.ownerUserId);
    owner = input.ownerUserId;
  } else {
    const [agent] = await ctx.tx.select({ id: salesAgents.id }).from(salesAgents).where(and(eq(salesAgents.userId, me), isNull(salesAgents.deletedAt)));
    owner = agent ? me : await autoAssignee(ctx.tx, input.countryCode);
  }
  const settingsRow = await loadCountrySettings(ctx.tx, input.countryCode);
  await ctx.tx.insert(leads).values({
    id,
    source: input.source,
    countryCode: input.countryCode,
    locale: input.locale ?? settingsRow.defaultLocale,
    nameCiphertext: cols.nameCiphertext!,
    emailCiphertext: cols.emailCiphertext ?? null,
    emailBidx: cols.emailBidx ?? null,
    phoneCiphertext: cols.phoneCiphertext ?? null,
    phoneBidx: cols.phoneBidx ?? null,
    clinicName: input.clinicName ?? null,
    profession: input.profession ?? null,
    ownerUserId: owner,
  });
  const now = ctx.services.now();
  await openQueueItem(ctx.tx, { queue: 'lead_contact', subjectType: 'lead', subjectId: id, title: input.clinicName ?? input.name, assigneeUserId: owner, now });
  if (owner && owner !== me) await notifyAssigned(ctx.tx, ctx.services, id, owner, input.clinicName ?? input.name, input.countryCode);
  return id;
}

export const createLead = defineAction({
  ...platform,
  id: 'sales.lead.create',
  method: 'POST',
  path: '/founder/leads',
  summary: S('Cadastrar um lead', 'Add a lead', 'Registrar un lead'),
  permission: 'sales.lead.work',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ ...zLeadFields, countryCode: zCountryCode(), ownerUserId: zId().nullable().optional() }),
  output: zLead,
  handler: async (ctx, input) => {
    const id = await insertLead(ctx, { ...input, source: 'manual' });
    const [l] = await ctx.tx.select().from(leads).where(eq(leads.id, id));
    const out = await leadOut(ctx, l!, await ownerName(ctx.tx, l!.ownerUserId));
    await ctx.audit({ action: 'sales.lead.create', targetType: 'lead', targetId: id, after: { countryCode: out.countryCode, ownerUserId: out.ownerUserId, stage: out.stage } });
    return out;
  },
});

export const importLeads = defineAction({
  ...platform,
  id: 'sales.lead.import',
  method: 'POST',
  path: '/founder/leads/import',
  summary: S('Importar leads (duplicados pelo e-mail são ignorados)', 'Import leads (duplicates by e-mail are skipped)', 'Importar leads (los duplicados por correo se omiten)'),
  permission: 'platform.lead.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ leads: z.array(z.object({ ...zLeadFields, countryCode: zCountryCode() })).min(1).max(500), ownerUserId: zId().nullable().optional() }),
  output: z.object({ created: z.number().int(), skipped: z.number().int(), errors: z.array(z.object({ index: z.number().int(), code: z.string() })) }),
  handler: async (ctx, input) => {
    let created = 0;
    let skipped = 0;
    const errors: { index: number; code: string }[] = [];
    for (const [index, row] of input.leads.entries()) {
      try {
        await ctx.tx.transaction(async (sp) => {
          await insertLead({ ...ctx, tx: sp }, { ...row, source: 'import', ...(input.ownerUserId !== undefined ? { ownerUserId: input.ownerUserId } : {}) });
        });
        created++;
      } catch (error) {
        if (error instanceof AppError && error.code === 'already_exists') skipped++;
        else if (error instanceof AppError) errors.push({ index, code: error.code });
        else throw error;
      }
    }
    await ctx.audit({ action: 'sales.lead.import', targetType: 'lead', metadata: { created, skipped, errors: errors.length } });
    return { created, skipped, errors };
  },
});

export const updateLead = defineAction({
  ...platform,
  id: 'sales.lead.update',
  method: 'PATCH',
  path: '/founder/leads/{leadId}',
  summary: S('Editar um lead (contato, próxima ação)', 'Edit a lead (contact, next action)', 'Editar un lead (contacto, próxima acción)'),
  permission: 'sales.lead.work',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    leadId: zId(),
    name: zLeadFields.name.optional(),
    email: zLeadFields.email,
    phone: zLeadFields.phone,
    clinicName: zLeadFields.clinicName,
    profession: zLeadFields.profession,
    nextAction: z.string().trim().max(300).nullable().optional(),
    nextActionDueAt: zIso().nullable().optional(),
  }),
  output: zLead,
  handler: async (ctx, input) => {
    const l = await leadFor(ctx, input.leadId, { lock: true });
    const patch: Partial<typeof leads.$inferInsert> = contactColumns(ctx, l.id, l.countryCode, input);
    for (const k of ['clinicName', 'profession', 'nextAction'] as const) if (input[k] !== undefined) patch[k] = input[k];
    if (input.nextActionDueAt !== undefined) patch.nextActionDueAt = input.nextActionDueAt ? new Date(input.nextActionDueAt) : null;
    const [row] = await ctx.tx.update(leads).set(patch).where(eq(leads.id, l.id)).returning();
    await ctx.audit({ action: 'sales.lead.update', targetType: 'lead', targetId: l.id, metadata: { fields: Object.keys(input).filter((k) => k !== 'leadId') } });
    return leadOut(ctx, row!, await ownerName(ctx.tx, row!.ownerUserId));
  },
});

async function addActivity(tx: Tx, leadId: string, actor: string | null, kind: typeof leadActivities.$inferInsert.kind, body: string | null, occurredAt: Date, metadata: Record<string, unknown> = {}) {
  await tx.insert(leadActivities).values({ id: newId(), leadId, kind, body, occurredAt, actorUserId: actor, metadata });
}

export const setLeadStage = defineAction({
  ...platform,
  id: 'sales.lead.set_stage',
  method: 'POST',
  path: '/founder/leads/{leadId}/stage',
  summary: S('Mover o lead no funil', 'Move the lead in the pipeline', 'Mover el lead en el embudo'),
  permission: 'sales.lead.work',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({
    leadId: zId(),
    stage: z.enum(['new', 'contacted', 'demo_scheduled', 'demo_done', 'lost']),
    demoAt: zIso().optional(),
    lostReason: z.enum(LOST_REASONS).optional(),
    lostNote: z.string().trim().max(500).optional(),
  }),
  output: zLead,
  handler: async (ctx, input) => {
    const l = await leadFor(ctx, input.leadId, { lock: true });
    if (l.stage === 'won') throw new AppError('invalid_state', { details: { stage: l.stage } });
    if (input.stage === 'demo_scheduled' && !input.demoAt) throw new AppError('validation_failed', { details: { fields: { demoAt: 'validation.required' } } });
    if (input.stage === 'lost' && !input.lostReason) throw new AppError('validation_failed', { details: { fields: { lostReason: 'validation.required' } } });
    const now = ctx.services.now();
    const me = requireActor(ctx).userId;
    const patch: Partial<typeof leads.$inferInsert> = { stage: input.stage };
    if (input.stage === 'demo_scheduled') patch.demoAt = new Date(input.demoAt!);
    if (input.stage === 'lost') Object.assign(patch, { lostReason: input.lostReason, lostNote: input.lostNote ?? null, lostAt: now });
    else Object.assign(patch, { lostReason: null, lostNote: null, lostAt: null });
    const [row] = await ctx.tx.update(leads).set(patch).where(eq(leads.id, l.id)).returning();
    await addActivity(ctx.tx, l.id, me, 'stage_change', input.lostNote ?? null, now, { from: l.stage, to: input.stage, ...(input.demoAt ? { demoAt: input.demoAt } : {}), ...(input.lostReason ? { lostReason: input.lostReason } : {}) });
    if (input.stage === 'demo_done') await addActivity(ctx.tx, l.id, me, 'demo', null, now);
    // The first contact ends the contact SLA; a scheduled demo opens its follow-up.
    if (input.stage !== 'new') await closeQueueItems(ctx.tx, l.id, me, now, 'lead_contact');
    if (input.stage === 'demo_done') {
      await openQueueItem(ctx.tx, { queue: 'demo_follow_up', subjectType: 'lead', subjectId: l.id, title: l.clinicName ?? 'Demo', assigneeUserId: l.ownerUserId, now });
    }
    if (input.stage === 'lost') await closeQueueItems(ctx.tx, l.id, me, now);
    await ctx.audit({ action: 'sales.lead.set_stage', targetType: 'lead', targetId: l.id, before: { stage: l.stage }, after: { stage: input.stage } });
    return leadOut(ctx, row!, await ownerName(ctx.tx, row!.ownerUserId));
  },
});

export const assignLead = defineAction({
  ...platform,
  id: 'sales.lead.assign',
  method: 'POST',
  path: '/founder/leads/{leadId}/assign',
  summary: S('Atribuir o lead a um agente', 'Assign the lead to an agent', 'Asignar el lead a un agente'),
  permission: 'platform.lead.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ leadId: zId(), ownerUserId: zId().nullable() }),
  output: zLead,
  handler: async (ctx, input) => {
    const l = await leadFor(ctx, input.leadId, { lock: true });
    if (input.ownerUserId) await assertAgent(ctx.tx, input.ownerUserId);
    const [row] = await ctx.tx.update(leads).set({ ownerUserId: input.ownerUserId }).where(eq(leads.id, l.id)).returning();
    await reassignQueueItems(ctx.tx, l.id, input.ownerUserId);
    await addActivity(ctx.tx, l.id, requireActor(ctx).userId, 'assignment', null, ctx.services.now(), { from: l.ownerUserId, to: input.ownerUserId });
    await notifyAssigned(ctx.tx, ctx.services, l.id, input.ownerUserId, l.clinicName ?? '—', l.countryCode);
    await ctx.audit({ action: 'sales.lead.assign', targetType: 'lead', targetId: l.id, before: { ownerUserId: l.ownerUserId }, after: { ownerUserId: input.ownerUserId } });
    return leadOut(ctx, row!, await ownerName(ctx.tx, row!.ownerUserId));
  },
});

export const addLeadActivity = defineAction({
  ...platform,
  id: 'sales.lead.add_activity',
  method: 'POST',
  path: '/founder/leads/{leadId}/activities',
  summary: S('Registrar uma atividade no lead (ligação, nota, reunião)', 'Log an activity on the lead (call, note, meeting)', 'Registrar una actividad en el lead (llamada, nota, reunión)'),
  permission: 'sales.lead.work',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ leadId: zId(), kind: z.enum(['note', 'call', 'email', 'whatsapp', 'meeting']), body: z.string().trim().min(1).max(4000), occurredAt: zIso().optional() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const l = await leadFor(ctx, input.leadId, { lock: true });
    const me = requireActor(ctx).userId;
    const now = ctx.services.now();
    await addActivity(ctx.tx, l.id, me, input.kind, input.body, input.occurredAt ? new Date(input.occurredAt) : now);
    // A real contact (not a note) answers the contact SLA and moves a new lead forward.
    if (input.kind !== 'note') {
      await closeQueueItems(ctx.tx, l.id, me, now, 'lead_contact');
      if (l.stage === 'new') await ctx.tx.update(leads).set({ stage: 'contacted' }).where(eq(leads.id, l.id));
    }
    return OK;
  },
});

/** A trial for the lead: the organization and a trial subscription, through the foundation's actions. */
export const startLeadTrial = defineAction({
  ...platform,
  id: 'sales.lead.start_trial',
  method: 'POST',
  path: '/founder/leads/{leadId}/trial',
  summary: S('Abrir um teste grátis para o lead (cria a clínica e a assinatura em teste)', 'Start a free trial for the lead (creates the clinic and the trial subscription)', 'Abrir una prueba gratuita para el lead (crea la clínica y la suscripción de prueba)'),
  permission: 'sales.lead.work',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ leadId: zId(), organizationName: z.string().trim().min(2).max(200), planId: zId(), billingCycle: z.enum(['monthly', 'annual']).default('monthly'), ownerEmail: z.string().max(320).optional() }),
  output: z.object({ lead: zLead, organizationId: zId(), subscriptionId: zId(), ownerInvitationLink: z.string() }),
  handler: async (ctx, input) => {
    // Opening a clinic and its subscription needs those permissions too (law 4).
    for (const key of ['platform.organization.manage', 'platform.subscription.manage']) {
      if (!ctx.perms?.can(key, P)) throw new AppError('permission_denied', { details: { permission: key } });
    }
    const l = await leadFor(ctx, input.leadId, { lock: true });
    if (l.organizationId) throw new AppError('invalid_state', { details: { reason: 'lead_has_organization' } });
    const email = input.ownerEmail ?? (l.emailCiphertext ? await ctx.services.crypto.decrypt(l.emailCiphertext, leadAad('email', l.id)) : null);
    if (!email) throw new AppError('validation_failed', { details: { fields: { ownerEmail: 'validation.required' } } });
    const name = await ctx.services.crypto.decrypt(l.nameCiphertext, leadAad('name', l.id));
    const org = await createOrganization.handler(ctx, {
      name: input.organizationName,
      countryCode: l.countryCode,
      clinics: [{ name: input.organizationName }],
      owner: { email, displayName: name.length >= 2 ? name : input.organizationName },
    });
    const sub = await createSubscription.handler(ctx, { organizationId: org.organizationId, planId: input.planId, billingCycle: input.billingCycle, startTrial: true });
    const now = ctx.services.now();
    const [row] = await ctx.tx.update(leads).set({ stage: 'trial', organizationId: org.organizationId, subscriptionId: (sub as { id: string }).id }).where(eq(leads.id, l.id)).returning();
    await addActivity(ctx.tx, l.id, requireActor(ctx).userId, 'trial', null, now, { organizationId: org.organizationId, planId: input.planId });
    await closeQueueItems(ctx.tx, l.id, requireActor(ctx).userId, now);
    await openQueueItem(ctx.tx, { queue: 'trial_follow_up', subjectType: 'lead', subjectId: l.id, title: input.organizationName, assigneeUserId: l.ownerUserId, now });
    await ctx.audit({ action: 'sales.lead.start_trial', targetType: 'lead', targetId: l.id, after: { organizationId: org.organizationId, subscriptionId: (sub as { id: string }).id } });
    return { lead: await leadOut(ctx, row!, await ownerName(ctx.tx, row!.ownerUserId)), organizationId: org.organizationId, subscriptionId: (sub as { id: string }).id, ownerInvitationLink: org.ownerInvitationLink };
  },
});

export const deleteLead = defineAction({
  ...platform,
  id: 'sales.lead.delete',
  method: 'POST',
  path: '/founder/leads/{leadId}/delete',
  summary: S('Arquivar um lead (recuperável)', 'Archive a lead (restorable)', 'Archivar un lead (recuperable)'),
  permission: 'platform.lead.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ leadId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const l = await leadFor(ctx, input.leadId, { lock: true });
    await ctx.tx.update(leads).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(leads.id, l.id));
    await closeQueueItems(ctx.tx, l.id, requireActor(ctx).userId, ctx.services.now());
    await ctx.audit({ action: 'sales.lead.delete', targetType: 'lead', targetId: l.id, reason: input.reason });
    return OK;
  },
});

export const restoreLead = defineAction({
  ...platform,
  id: 'sales.lead.restore',
  method: 'POST',
  path: '/founder/leads/{leadId}/restore',
  summary: S('Restaurar um lead arquivado', 'Restore an archived lead', 'Restaurar un lead archivado'),
  permission: 'platform.lead.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ leadId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const r = await ctx.tx.update(leads).set({ deletedAt: null }).where(and(eq(leads.id, input.leadId), sql`${leads.deletedAt} is not null`)).returning({ id: leads.id });
    if (!r.length) throw new AppError('not_found', { details: { resource: 'lead' } });
    return OK;
  },
});

// ── Conversions and agent commissions (billing hooks) ─────────────────────────────
billingHooks.onSubscriptionStarted(async (tx, services, e) => {
  let [lead] = await tx.select().from(leads).where(and(eq(leads.organizationId, e.organizationId), isNull(leads.deletedAt))).limit(1);
  if (!lead && e.userId) {
    const [u] = await tx.select({ bidx: users.emailBidx }).from(users).where(eq(users.id, e.userId));
    if (u) [lead] = await tx.select().from(leads).where(and(eq(leads.emailBidx, u.bidx), isNull(leads.deletedAt), sql`${leads.stage} <> 'won'`)).limit(1);
  }
  if (!lead || lead.stage === 'won') return;
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, e.subscriptionId));
  const patch: Partial<typeof leads.$inferInsert> = { organizationId: e.organizationId, subscriptionId: e.subscriptionId };
  if (!e.trial) Object.assign(patch, { stage: 'won', wonAt: e.at, mrrCents: sub ? netMrr({ ...sub, status: 'active' }) : null, currency: sub?.currency ?? null, lostReason: null, lostAt: null });
  else patch.stage = 'trial';
  await tx.update(leads).set(patch).where(eq(leads.id, lead.id));
  await tx.insert(leadActivities).values({ id: newId(), leadId: lead.id, kind: e.trial ? 'trial' : 'stage_change', occurredAt: e.at, metadata: { from: lead.stage, to: e.trial ? 'trial' : 'won', subscriptionId: e.subscriptionId } });
  if (!e.trial) {
    await closeQueueItems(tx, lead.id, null, e.at);
    if (lead.waitlistEntryId) await tx.update(waitlistEntries).set({ status: 'converted' }).where(eq(waitlistEntries.id, lead.waitlistEntryId));
  }
  void services;
});

billingHooks.onInvoicePaid(async (tx, services, e) => {
  const [lead] = await tx.select().from(leads).where(and(eq(leads.organizationId, e.organizationId), isNull(leads.deletedAt))).limit(1);
  if (!lead) return;
  // A trial converts on its first paid invoice.
  if (lead.stage !== 'won') {
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, e.subscriptionId));
    await tx
      .update(leads)
      .set({ stage: 'won', wonAt: e.paidAt, subscriptionId: e.subscriptionId, mrrCents: sub ? netMrr({ ...sub, status: 'active' }) : null, currency: e.currency })
      .where(eq(leads.id, lead.id));
    await closeQueueItems(tx, lead.id, null, e.paidAt);
    if (lead.waitlistEntryId) await tx.update(waitlistEntries).set({ status: 'converted' }).where(eq(waitlistEntries.id, lead.waitlistEntryId));
  }
  if (!lead.ownerUserId) return;
  const [agent] = await tx.select().from(salesAgents).where(and(eq(salesAgents.userId, lead.ownerUserId), isNull(salesAgents.deletedAt)));
  if (!agent || agent.commissionBp <= 0) return;
  const wonAt = lead.wonAt ?? e.paidAt;
  const months = agent.commissionMonths;
  const eligible = months === 0 ? e.sequence === 1 : e.periodStart.getTime() < new Date(Date.UTC(wonAt.getUTCFullYear(), wonAt.getUTCMonth() + months, wonAt.getUTCDate())).getTime();
  if (!eligible) return;
  const amount = percentOf(e.amountCents, agent.commissionBp);
  if (amount <= 0) return;
  await tx
    .insert(salesCommissions)
    .values({ id: newId(), agentId: agent.id, leadId: lead.id, organizationId: e.organizationId, invoiceRef: e.invoiceId, kind: 'accrual', baseCents: e.amountCents, rateBp: agent.commissionBp, amountCents: amount, currency: e.currency, idempotencyKey: `accrual:${e.invoiceId}:${agent.id}` })
    .onConflictDoNothing();
  void services;
});

billingHooks.onInvoiceRefunded(async (tx, _services, e) => {
  const accruals = await tx.select().from(salesCommissions).where(and(eq(salesCommissions.invoiceRef, e.invoiceId), eq(salesCommissions.kind, 'accrual')));
  for (const a of accruals) {
    const reverse = -Math.min(a.amountCents, divRound(a.amountCents * e.refundedCents, Math.max(1, a.baseCents)));
    if (reverse === 0) continue;
    await tx
      .insert(salesCommissions)
      .values({ id: newId(), agentId: a.agentId, leadId: a.leadId, organizationId: a.organizationId, invoiceRef: e.invoiceId, kind: 'reversal', baseCents: e.refundedCents, rateBp: a.rateBp, amountCents: reverse, currency: a.currency, reason: 'invoice refunded', idempotencyKey: `reversal:${e.invoiceId}:${a.id}:${e.refundedCents}:${e.at.toISOString()}` })
      .onConflictDoNothing();
  }
});

// ── Agents ────────────────────────────────────────────────────────────────────────
const zAgent = z.object({
  id: zId(),
  userId: zId(),
  name: z.string(),
  kind: z.enum(['autonomous', 'employee']),
  level: z.enum(['manager', 'lead', 'agent']),
  managerUserId: zId().nullable(),
  managerName: z.string().nullable(),
  countries: z.array(z.string()),
  region: z.string().nullable(),
  commissionBp: z.number().int(),
  commissionMonths: z.number().int(),
  status: z.enum(['active', 'paused']),
  mfaEnabled: z.boolean(),
  demo: z.object({ organizationId: zId(), name: z.string(), active: z.boolean() }).nullable(),
  stats: z.object({
    openLeads: z.number().int(),
    clinics: z.number().int(),
    mrr: z.array(z.object({ currency: z.string(), cents: z.number().int() })),
    commission: z.array(z.object({ currency: z.string(), accruedCents: z.number().int(), availableCents: z.number().int() })),
  }),
});

async function agentsOut(tx: Tx, where: ReturnType<typeof and>) {
  const rows = await tx
    .select({ a: salesAgents, name: users.displayName, mfa: users.mfaEnrolledAt, demoName: organizations.name, demoStatus: organizations.status })
    .from(salesAgents)
    .innerJoin(users, eq(users.id, salesAgents.userId))
    .leftJoin(organizations, eq(organizations.id, salesAgents.demoOrganizationId))
    .where(where)
    .orderBy(asc(users.displayName));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.a.userId);
  const agentIds = rows.map((r) => r.a.id);
  const leadStats = await tx.execute<{ owner_user_id: string; open: number; won: number }>(sql`
    select owner_user_id, count(*) filter (where stage not in ('won', 'lost'))::int as open, count(*) filter (where stage = 'won')::int as won
    from leads where deleted_at is null and owner_user_id in ${ids} group by owner_user_id`);
  const mrr = await tx.execute<{ owner_user_id: string; currency: string; cents: number }>(sql`
    select owner_user_id, currency, sum(mrr_cents)::bigint as cents from leads
    where deleted_at is null and stage = 'won' and owner_user_id in ${ids} and currency is not null group by owner_user_id, currency`);
  const comm = await commissionBalances(tx, agentIds);
  const managers = await tx.select({ id: users.id, n: users.displayName }).from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.a.managerUserId).filter((m): m is string => !!m)), '00000000-0000-0000-0000-000000000000']));
  return rows.map(({ a, name, mfa, demoName, demoStatus }) => {
    const ls = leadStats.rows.find((r) => r.owner_user_id === a.userId);
    return {
      id: a.id,
      userId: a.userId,
      name,
      kind: a.kind,
      level: a.level,
      managerUserId: a.managerUserId,
      managerName: managers.find((m) => m.id === a.managerUserId)?.n ?? null,
      countries: a.countries,
      region: a.region,
      commissionBp: a.commissionBp,
      commissionMonths: a.commissionMonths,
      status: a.status,
      mfaEnabled: mfa !== null,
      demo: a.demoOrganizationId && demoName ? { organizationId: a.demoOrganizationId, name: demoName, active: demoStatus === 'active' } : null,
      stats: {
        openLeads: Number(ls?.open ?? 0),
        clinics: Number(ls?.won ?? 0),
        mrr: mrr.rows.filter((r) => r.owner_user_id === a.userId).map((r) => ({ currency: r.currency, cents: Number(r.cents) })),
        commission: comm.filter((c) => c.agentId === a.id).map((c) => ({ currency: c.currency, accruedCents: c.accrued, availableCents: c.available })),
      },
    };
  });
}

/** Commission balances per agent and currency: accrued (net of reversals) and still available for payout. */
export async function commissionBalances(tx: Tx, agentIds: readonly string[]) {
  if (!agentIds.length) return [];
  const r = await tx.execute<{ agent_id: string; currency: string; accrued: number; paid_out: number }>(sql`
    select c.agent_id, c.currency, sum(c.amount_cents)::bigint as accrued,
      coalesce(sum(c.amount_cents) filter (where exists (
        select 1 from sales_payout_items i join payment_payouts p on p.id = i.payout_id
        where i.commission_id = c.id and p.status not in ('failed', 'canceled'))), 0)::bigint as paid_out
    from sales_commissions c where c.agent_id in ${agentIds} group by c.agent_id, c.currency`);
  return r.rows.map((x) => ({ agentId: x.agent_id, currency: x.currency, accrued: Number(x.accrued), available: Number(x.accrued) - Number(x.paid_out) }));
}

export const listAgents = defineAction({
  ...platform,
  id: 'sales.agent.list',
  method: 'GET',
  path: '/founder/agents',
  summary: S('Agentes de vendas e trabalhadores, com demo, MRR trazido e comissão', 'Sales agents and workers, with demo, MRR brought and commission', 'Agentes de ventas y trabajadores, con demo, MRR traído y comisión'),
  permission: 'platform.agent.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ countryCode: zCountryCode().optional() }),
  output: z.object({ items: z.array(zAgent), countries: z.array(z.object({ code: z.string(), clinics: z.number().int() })) }),
  handler: async (ctx, input) => {
    const items = await agentsOut(ctx.tx, and(isNull(salesAgents.deletedAt), input.countryCode ? sql`(cardinality(${salesAgents.countries}) = 0 or ${input.countryCode} = any(${salesAgents.countries}))` : undefined));
    const c = await ctx.tx.execute<{ country_code: string; n: number }>(sql`
      select country_code, count(*)::int as n from organizations where deleted_at is null group by country_code order by n desc`);
    return { items, countries: c.rows.map((r) => ({ code: r.country_code, clinics: Number(r.n) })) };
  },
});

export const myAgentProfile = defineAction({
  ...platform,
  id: 'sales.agent.me',
  method: 'GET',
  path: '/founder/agents/me',
  summary: S('Meu perfil de agente, metas e comissões', 'My agent profile, targets and commissions', 'Mi perfil de agente, metas y comisiones'),
  permission: 'sales.lead.work',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ agent: zAgent.nullable() }),
  handler: async (ctx) => {
    const [a] = await agentsOut(ctx.tx, and(eq(salesAgents.userId, requireActor(ctx).userId), isNull(salesAgents.deletedAt)));
    return { agent: a ?? null };
  },
});

export const upsertAgent = defineAction({
  ...platform,
  id: 'sales.agent.upsert',
  method: 'PUT',
  path: '/founder/agents/{userId}',
  summary: S('Cadastrar ou editar um agente (região, comissão, gestor)', 'Register or edit an agent (region, commission, manager)', 'Registrar o editar un agente (región, comisión, gestor)'),
  permission: 'platform.agent.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    userId: zId(),
    kind: z.enum(['autonomous', 'employee']),
    level: z.enum(['manager', 'lead', 'agent']).default('agent'),
    managerUserId: zId().nullable().default(null),
    countries: z.array(zCountryCode()).max(50).default([]),
    region: z.string().trim().max(120).nullable().default(null),
    commissionBp: z.number().int().min(0).max(10_000),
    commissionMonths: z.number().int().min(0).max(120),
    status: z.enum(['active', 'paused']).default('active'),
  }),
  output: zAgent,
  handler: async (ctx, input) => {
    const [u] = await ctx.tx.select({ id: users.id }).from(users).where(and(eq(users.id, input.userId), isNull(users.deletedAt)));
    if (!u) throw new AppError('not_found', { details: { resource: 'user' } });
    if (input.managerUserId === input.userId) throw new AppError('validation_failed', { details: { fields: { managerUserId: 'self_reference' } } });
    if (input.managerUserId) {
      // No cycles in the hierarchy.
      let cur: string | null = input.managerUserId;
      for (let i = 0; cur && i < 20; i++) {
        if (cur === input.userId) throw new AppError('validation_failed', { details: { fields: { managerUserId: 'self_reference' } } });
        const [m] = await ctx.tx.select({ m: salesAgents.managerUserId }).from(salesAgents).where(and(eq(salesAgents.userId, cur), isNull(salesAgents.deletedAt)));
        cur = m?.m ?? null;
      }
    }
    const values = { kind: input.kind, level: input.level, managerUserId: input.managerUserId, countries: [...new Set(input.countries)], region: input.region, commissionBp: input.commissionBp, commissionMonths: input.commissionMonths, status: input.status };
    const [existing] = await ctx.tx.select().from(salesAgents).where(and(eq(salesAgents.userId, input.userId), isNull(salesAgents.deletedAt)));
    if (existing) await ctx.tx.update(salesAgents).set(values).where(eq(salesAgents.id, existing.id));
    else await ctx.tx.insert(salesAgents).values({ id: newId(), userId: input.userId, ...values });
    const [out] = await agentsOut(ctx.tx, and(eq(salesAgents.userId, input.userId), isNull(salesAgents.deletedAt)));
    await ctx.audit({ action: 'sales.agent.upsert', targetType: 'sales_agent', targetId: out!.id, before: existing ? { ...existing } : null, after: values });
    return out!;
  },
});

/** A demo clinic for the agent (real organization, marked as demo), with the agent as its owner. */
export const createAgentDemo = defineAction({
  ...platform,
  id: 'sales.agent.create_demo',
  method: 'POST',
  path: '/founder/agents/{agentId}/demo',
  summary: S('Criar a conta demo do agente', 'Create the agent’s demo account', 'Crear la cuenta demo del agente'),
  permission: 'platform.agent.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ agentId: zId() }),
  output: zAgent,
  handler: async (ctx, input) => {
    if (!ctx.perms?.can('platform.organization.manage', P)) throw new AppError('permission_denied', { details: { permission: 'platform.organization.manage' } });
    const [a] = await ctx.tx.select({ a: salesAgents, name: users.displayName, emailCt: users.emailCiphertext }).from(salesAgents).innerJoin(users, eq(users.id, salesAgents.userId)).where(and(eq(salesAgents.id, input.agentId), isNull(salesAgents.deletedAt)));
    if (!a) throw new AppError('not_found', { details: { resource: 'sales_agent' } });
    if (a.a.demoOrganizationId) {
      const [o] = await agentsOut(ctx.tx, eq(salesAgents.id, a.a.id));
      return o!;
    }
    const email = await ctx.services.crypto.decrypt(a.emailCt, emailAad(a.a.userId));
    const country = a.a.countries[0] ?? 'BR';
    const org = await createOrganization.handler(ctx, { name: `Demo · ${a.name}`, countryCode: country, clinics: [{ name: 'Demo · Centro' }, { name: 'Demo · Jardins' }], owner: { email, displayName: a.name } });
    // The agent already has an account: the demo's owner role is applied directly (law 6 checked).
    const [owner] = await ctx.tx.select({ id: roles.id }).from(roles).where(and(eq(roles.organizationId, org.organizationId), eq(roles.systemKey, 'owner'), isNull(roles.deletedAt)));
    await ctx.tx.update(invitations).set({ revokedAt: ctx.services.now(), revokedBy: requireActor(ctx).userId }).where(eq(invitations.organizationId, org.organizationId));
    await ctx.tx.insert(memberships).values({ id: newId(), organizationId: org.organizationId, userId: a.a.userId, title: 'Demo', invitedBy: requireActor(ctx).userId });
    if (owner) {
      for (const g of expandRole(await rolePermissionList(ctx.tx, owner.id), org.clinicIds)) {
        const spec = toGrantSpec({ kind: 'organization', orgId: org.organizationId }, g);
        assertCanGrant(ctx.perms, spec);
        await insertGrant(ctx.tx, { userId: a.a.userId, spec, grantedBy: requireActor(ctx).userId, sourceRoleId: owner.id, note: `demo:${a.a.id}` });
      }
    }
    await ctx.tx.insert(settings).values({ id: newId(), scopeType: 'organization', organizationId: org.organizationId, key: 'growth.demo', value: { agentId: a.a.id, demo: true } });
    await ctx.tx.update(salesAgents).set({ demoOrganizationId: org.organizationId }).where(eq(salesAgents.id, a.a.id));
    ctx.services.permissions.invalidate(a.a.userId);
    const [out] = await agentsOut(ctx.tx, eq(salesAgents.id, a.a.id));
    await ctx.audit({ action: 'sales.agent.create_demo', targetType: 'sales_agent', targetId: a.a.id, after: { organizationId: org.organizationId } });
    return out!;
  },
});

export const agentHierarchy = defineAction({
  ...platform,
  id: 'sales.agent.hierarchy',
  method: 'GET',
  path: '/founder/agents/hierarchy',
  summary: S('Equipe da plataforma: hierarquia, funções, permissões e 2FA', 'Platform team: hierarchy, roles, permissions and 2FA', 'Equipo de la plataforma: jerarquía, funciones, permisos y 2FA'),
  permission: 'platform.agent.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({ userId: zId(), name: z.string(), level: z.enum(['founder', 'manager', 'lead', 'agent', 'staff']), managerUserId: zId().nullable(), title: z.string().nullable(), permissions: z.number().int(), mfaEnabled: z.boolean(), temporaryUntil: zIso().nullable() })),
  }),
  handler: async (ctx) => {
    const r = await ctx.tx.execute<{ user_id: string; name: string; mfa: Date | null; perms: number; level: string | null; manager: string | null; is_founder: boolean; temp_until: Date | null }>(sql`
      with team as (
        select g.user_id, count(*)::int as perms, max(g.expires_at) filter (where g.expires_at is not null) as temp_until
        from grants g where g.deleted_at is null and g.scope_type = 'platform' and (g.expires_at is null or g.expires_at > now())
        group by g.user_id
        union all select f.user_id, 0, null from founder f
      )
      select u.id as user_id, u.display_name as name, u.mfa_enrolled_at as mfa, max(t.perms)::int as perms,
        a.level, a.manager_user_id as manager, (u.id = (select user_id from founder)) as is_founder, max(t.temp_until) as temp_until
      from team t join users u on u.id = t.user_id and u.deleted_at is null
      left join sales_agents a on a.user_id = u.id and a.deleted_at is null
      group by u.id, u.display_name, u.mfa_enrolled_at, a.level, a.manager_user_id
      order by is_founder desc, a.level nulls last, u.display_name`);
    return {
      items: r.rows.map((x) => ({
        userId: x.user_id,
        name: x.name,
        level: (x.is_founder ? 'founder' : (x.level ?? 'staff')) as 'founder',
        managerUserId: x.manager,
        title: null,
        permissions: Number(x.perms),
        mfaEnabled: x.mfa !== null,
        temporaryUntil: x.temp_until ? iso(new Date(x.temp_until)) : null,
      })),
    };
  },
});

// ── Targets and performance ───────────────────────────────────────────────────────
export const setTarget = defineAction({
  ...platform,
  id: 'sales.target.set',
  method: 'PUT',
  path: '/founder/agents/{agentId}/targets',
  summary: S('Definir a meta de um agente no período', 'Set an agent’s target for a period', 'Definir la meta de un agente en el período'),
  permission: 'platform.agent.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ agentId: zId(), periodStart: z.iso.date(), periodEnd: z.iso.date(), metric: z.enum(['conversions', 'demos', 'mrr_cents']), target: z.number().int().min(1).max(1_000_000_000_000), currency: z.string().length(3).optional() }),
  output: okOutput,
  handler: async (ctx, input) => {
    if (input.periodEnd < input.periodStart) throw new AppError('validation_failed', { details: { fields: { periodEnd: 'must_be_after_available_from' } } });
    if ((input.metric === 'mrr_cents') !== Boolean(input.currency)) throw new AppError('validation_failed', { details: { fields: { currency: 'validation.currency' } } });
    const [a] = await ctx.tx.select({ id: salesAgents.id }).from(salesAgents).where(and(eq(salesAgents.id, input.agentId), isNull(salesAgents.deletedAt)));
    if (!a) throw new AppError('not_found', { details: { resource: 'sales_agent' } });
    const now = ctx.services.now();
    await ctx.tx
      .update(salesTargets)
      .set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: 'replaced' })
      .where(and(eq(salesTargets.agentId, a.id), eq(salesTargets.periodStart, input.periodStart), eq(salesTargets.metric, input.metric), isNull(salesTargets.deletedAt)));
    await ctx.tx.insert(salesTargets).values({ id: newId(), agentId: a.id, periodStart: input.periodStart, periodEnd: input.periodEnd, metric: input.metric, target: input.target, currency: input.currency?.toUpperCase() ?? null });
    return OK;
  },
});

export const performance = defineAction({
  ...platform,
  id: 'sales.performance.get',
  method: 'GET',
  path: '/founder/agents/performance',
  summary: S('Desempenho por agente e por país no período', 'Performance per agent and per country in the period', 'Desempeño por agente y por país en el período'),
  permission: 'platform.agent.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ from: z.iso.date(), to: z.iso.date() }),
  output: z.object({
    agents: z.array(
      z.object({
        agentId: zId(),
        name: z.string(),
        leads: z.number().int(),
        demos: z.number().int(),
        conversions: z.number().int(),
        mrr: z.array(z.object({ currency: z.string(), cents: z.number().int() })),
        commission: z.array(z.object({ currency: z.string(), cents: z.number().int() })),
        slaBreaches: z.number().int(),
        targets: z.array(z.object({ metric: z.string(), target: z.number().int(), actual: z.number().int(), currency: z.string().nullable() })),
      }),
    ),
    countries: z.array(z.object({ countryCode: z.string(), leads: z.number().int(), demos: z.number().int(), conversions: z.number().int() })),
  }),
  handler: async (ctx, input) => {
    const from = `${input.from}T00:00:00Z`;
    const to = new Date(new Date(`${input.to}T00:00:00Z`).getTime() + 86_400_000).toISOString();
    const agents = await ctx.tx.select({ a: salesAgents, name: users.displayName }).from(salesAgents).innerJoin(users, eq(users.id, salesAgents.userId)).where(isNull(salesAgents.deletedAt));
    const lead = await ctx.tx.execute<{ owner_user_id: string | null; country_code: string; leads: number; conversions: number }>(sql`
      select owner_user_id, country_code,
        count(*) filter (where created_at >= ${from}::timestamptz and created_at < ${to}::timestamptz)::int as leads,
        count(*) filter (where won_at >= ${from}::timestamptz and won_at < ${to}::timestamptz)::int as conversions
      from leads where deleted_at is null group by owner_user_id, country_code`);
    const demos = await ctx.tx.execute<{ owner_user_id: string | null; country_code: string; n: number }>(sql`
      select l.owner_user_id, l.country_code, count(*)::int as n from lead_activities a join leads l on l.id = a.lead_id
      where a.kind = 'demo' and a.deleted_at is null and a.occurred_at >= ${from}::timestamptz and a.occurred_at < ${to}::timestamptz
      group by l.owner_user_id, l.country_code`);
    const mrr = await ctx.tx.execute<{ owner_user_id: string; currency: string; cents: number }>(sql`
      select owner_user_id, currency, sum(mrr_cents)::bigint as cents from leads
      where deleted_at is null and won_at >= ${from}::timestamptz and won_at < ${to}::timestamptz and currency is not null and owner_user_id is not null
      group by owner_user_id, currency`);
    const comm = await ctx.tx.execute<{ agent_id: string; currency: string; cents: number }>(sql`
      select agent_id, currency, sum(amount_cents)::bigint as cents from sales_commissions
      where occurred_at >= ${from}::timestamptz and occurred_at < ${to}::timestamptz group by agent_id, currency`);
    const breaches = await ctx.tx.execute<{ assignee_user_id: string; n: number }>(sql`
      select assignee_user_id, count(*)::int as n from work_queue_items
      where breached_at >= ${from}::timestamptz and breached_at < ${to}::timestamptz and assignee_user_id is not null group by assignee_user_id`);
    const targets = await ctx.tx.select().from(salesTargets).where(and(isNull(salesTargets.deletedAt), sql`${salesTargets.periodStart} <= ${input.to}::date and ${salesTargets.periodEnd} >= ${input.from}::date`));
    const sumBy = <T extends Record<string, unknown>>(rows: T[], match: (r: T) => boolean, k: keyof T) => rows.filter(match).reduce((n, r) => n + Number(r[k]), 0);
    return {
      agents: agents.map(({ a, name }) => {
        const own = (r: { owner_user_id: string | null }) => r.owner_user_id === a.userId;
        const conversions = sumBy(lead.rows, own, 'conversions');
        const demoCount = sumBy(demos.rows, own, 'n');
        const agentMrr = mrr.rows.filter((r) => r.owner_user_id === a.userId).map((r) => ({ currency: r.currency, cents: Number(r.cents) }));
        return {
          agentId: a.id,
          name,
          leads: sumBy(lead.rows, own, 'leads'),
          demos: demoCount,
          conversions,
          mrr: agentMrr,
          commission: comm.rows.filter((r) => r.agent_id === a.id).map((r) => ({ currency: r.currency, cents: Number(r.cents) })),
          slaBreaches: Number(breaches.rows.find((b) => b.assignee_user_id === a.userId)?.n ?? 0),
          targets: targets
            .filter((t) => t.agentId === a.id)
            .map((t) => ({
              metric: t.metric,
              target: t.target,
              currency: t.currency,
              actual: t.metric === 'conversions' ? conversions : t.metric === 'demos' ? demoCount : (agentMrr.find((m) => m.currency === t.currency)?.cents ?? 0),
            })),
        };
      }),
      countries: [...new Set([...lead.rows.map((r) => r.country_code), ...demos.rows.map((r) => r.country_code)])].map((c) => ({
        countryCode: c,
        leads: sumBy(lead.rows, (r) => r.country_code === c, 'leads'),
        demos: sumBy(demos.rows, (r) => r.country_code === c, 'n'),
        conversions: sumBy(lead.rows, (r) => r.country_code === c, 'conversions'),
      })),
    };
  },
});

/** Pays an agent's available commissions through the payments layer (approval follows). */
export const createAgentPayout = defineAction({
  ...platform,
  id: 'sales.agent.payout_create',
  method: 'POST',
  path: '/founder/agents/{agentId}/payouts',
  summary: S('Gerar o repasse das comissões disponíveis de um agente (para aprovação)', 'Create a payout of an agent’s available commissions (for approval)', 'Generar el pago de las comisiones disponibles de un agente (para aprobación)'),
  permission: 'platform.agent.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ agentId: zId(), currency: z.string().length(3), reason: zReason() }),
  output: z.object({ payoutId: zId(), amountCents: z.number().int(), currency: z.string(), commissions: z.number().int() }),
  handler: async (ctx, input) => {
    const currency = input.currency.toUpperCase();
    const [a] = await ctx.tx.select().from(salesAgents).where(and(eq(salesAgents.id, input.agentId), isNull(salesAgents.deletedAt))).for('update');
    if (!a) throw new AppError('not_found', { details: { resource: 'sales_agent' } });
    const open = await ctx.tx.execute<{ id: string; amount_cents: number }>(sql`
      select c.id, c.amount_cents from sales_commissions c
      where c.agent_id = ${a.id} and c.currency = ${currency}
        and not exists (select 1 from sales_payout_items i join payment_payouts p on p.id = i.payout_id
                        where i.commission_id = c.id and p.status not in ('failed', 'canceled'))`);
    const amount = open.rows.reduce((n, r) => n + Number(r.amount_cents), 0);
    if (amount <= 0) throw new AppError('invalid_state', { details: { reason: 'nothing_available' } });
    const country = a.countries[0] ?? 'BR';
    const cs = await loadCountrySettings(ctx.tx, country);
    const provider = cs.payoutProviders[0];
    if (!provider) throw new AppError('provider_unavailable', { details: { country, purpose: 'payouts' } });
    const payoutId = newId();
    await ctx.tx.insert(paymentPayouts).values({
      id: payoutId,
      direction: 'outgoing',
      beneficiaryType: 'partner',
      beneficiaryUserId: a.userId,
      provider,
      amountCents: amount,
      currency,
      method: provider === 'stripe' ? 'connected_account' : 'pix',
      status: 'pending_approval',
      description: `Comissões de vendas · ${input.reason}`.slice(0, 300),
      requestedBy: requireActor(ctx).userId,
      idempotencyKey: `agent-payout:${payoutId}`,
    });
    for (const r of open.rows) await ctx.tx.insert(salesPayoutItems).values({ id: newId(), payoutId, commissionId: r.id });
    await ctx.audit({ action: 'sales.agent.payout_create', targetType: 'payment_payout', targetId: payoutId, reason: input.reason, after: { agentId: a.id, amountCents: amount, currency, commissions: open.rows.length } });
    return { payoutId, amountCents: amount, currency, commissions: open.rows.length };
  },
});

export const adjustCommission = defineAction({
  ...platform,
  id: 'sales.commission.adjust',
  method: 'POST',
  path: '/founder/agents/{agentId}/commissions/adjust',
  summary: S('Ajustar a comissão de um agente (crédito ou débito, com motivo)', 'Adjust an agent’s commission (credit or debit, with a reason)', 'Ajustar la comisión de un agente (crédito o débito, con motivo)'),
  permission: 'platform.agent.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ agentId: zId(), amountCents: z.number().int().min(-100_000_000_000).max(100_000_000_000).refine((v) => v !== 0, 'validation.required'), currency: z.string().length(3), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [a] = await ctx.tx.select({ id: salesAgents.id }).from(salesAgents).where(and(eq(salesAgents.id, input.agentId), isNull(salesAgents.deletedAt)));
    if (!a) throw new AppError('not_found', { details: { resource: 'sales_agent' } });
    const id = newId();
    await ctx.tx.insert(salesCommissions).values({ id, agentId: a.id, kind: 'adjustment', baseCents: 0, amountCents: input.amountCents, currency: input.currency.toUpperCase(), reason: input.reason, idempotencyKey: `adjustment:${id}`, createdBy: requireActor(ctx).userId });
    return OK;
  },
});

// ── Work queues ───────────────────────────────────────────────────────────────────
const zItem = z.object({ id: zId(), queue: z.string(), subjectType: z.string(), subjectId: zId().nullable(), title: z.string(), assigneeUserId: zId().nullable(), assigneeName: z.string().nullable(), dueAt: zIso(), status: z.string(), warned: z.boolean(), breached: z.boolean(), escalatedToName: z.string().nullable(), createdAt: zIso() });

export const listQueue = defineAction({
  ...platform,
  id: 'sales.queue.list',
  method: 'GET',
  path: '/founder/queues',
  summary: S('Filas de trabalho com SLA (agentes veem as suas)', 'Work queues with SLAs (agents see their own)', 'Colas de trabajo con SLA (los agentes ven las suyas)'),
  permission: 'sales.lead.work',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, queue: z.enum(['lead_contact', 'demo_follow_up', 'trial_follow_up', 'waitlist_invite', 'custom']).optional(), status: z.enum(['open', 'done', 'canceled']).default('open'), mine: z.coerce.boolean().optional(), breached: z.coerce.boolean().optional() }),
  output: pageOutput(zItem).extend({ summary: z.object({ open: z.number().int(), breached: z.number().int(), dueToday: z.number().int() }) }),
  handler: async (ctx, input) => {
    const me = requireActor(ctx).userId;
    const all = Boolean(ctx.perms?.can('platform.queue.read', P));
    const mine = !all || input.mine;
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const base = and(isNull(workQueueItems.deletedAt), eq(workQueueItems.status, input.status), mine ? sql`(${workQueueItems.assigneeUserId} = ${me} or ${workQueueItems.escalatedToUserId} = ${me})` : undefined, input.queue ? eq(workQueueItems.queue, input.queue) : undefined);
    const esc = sql`(select display_name from users where id = ${workQueueItems.escalatedToUserId})`;
    const rows = await ctx.tx
      .select({ i: workQueueItems, assignee: users.displayName, escalatedTo: sql<string | null>`${esc}` })
      .from(workQueueItems)
      .leftJoin(users, eq(users.id, workQueueItems.assigneeUserId))
      .where(and(base, input.breached ? sql`${workQueueItems.breachedAt} is not null` : undefined, cursor ? sql`(${workQueueItems.dueAt}, ${workQueueItems.id}) > (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
      .orderBy(asc(workQueueItems.dueAt), asc(workQueueItems.id))
      .limit(limit + 1);
    const now = ctx.services.now();
    const [s] = await ctx.tx
      .select({
        open: sql<number>`count(*)::int`,
        breached: sql<number>`count(*) filter (where ${workQueueItems.breachedAt} is not null)::int`,
        dueToday: sql<number>`count(*) filter (where ${workQueueItems.dueAt} < ${new Date(now.getTime() + 86_400_000)})::int`,
      })
      .from(workQueueItems)
      .where(base);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(({ i, assignee, escalatedTo }) => ({
        id: i.id,
        queue: i.queue,
        subjectType: i.subjectType,
        subjectId: i.subjectId,
        title: i.title,
        assigneeUserId: i.assigneeUserId,
        assigneeName: assignee,
        dueAt: iso(i.dueAt),
        status: i.status,
        warned: i.warnedAt !== null,
        breached: i.breachedAt !== null,
        escalatedToName: escalatedTo,
        createdAt: iso(i.createdAt),
      })),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.i.dueAt), last.i.id]) : null,
      summary: { open: Number(s?.open ?? 0), breached: Number(s?.breached ?? 0), dueToday: Number(s?.dueToday ?? 0) },
    };
  },
});

export const completeQueueItem = defineAction({
  ...platform,
  id: 'sales.queue.complete',
  method: 'POST',
  path: '/founder/queues/{itemId}/done',
  summary: S('Concluir um item da fila', 'Complete a queue item', 'Completar un elemento de la cola'),
  permission: 'sales.lead.work',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ itemId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const me = requireActor(ctx).userId;
    const [i] = await ctx.tx.select().from(workQueueItems).where(and(eq(workQueueItems.id, input.itemId), isNull(workQueueItems.deletedAt))).for('update');
    if (!i) throw new AppError('not_found', { details: { resource: 'queue_item' } });
    if (!ctx.perms?.can('platform.queue.manage', P) && i.assigneeUserId !== me && i.escalatedToUserId !== me) throw new AppError('not_found', { details: { resource: 'queue_item' } });
    if (i.status !== 'open') throw new AppError('invalid_state', { details: { status: i.status } });
    await ctx.tx.update(workQueueItems).set({ status: 'done', doneAt: ctx.services.now(), doneBy: me }).where(eq(workQueueItems.id, i.id));
    return OK;
  },
});

export const createQueueItem = defineAction({
  ...platform,
  id: 'sales.queue.create',
  method: 'POST',
  path: '/founder/queues',
  summary: S('Criar um item de trabalho com prazo', 'Create a work item with a deadline', 'Crear un elemento de trabajo con plazo'),
  permission: 'platform.queue.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ title: z.string().trim().min(2).max(300), assigneeUserId: zId(), dueAt: zIso(), leadId: zId().optional() }),
  output: z.object({ id: zId() }),
  handler: async (ctx, input) => {
    const id = await openQueueItem(ctx.tx, { queue: 'custom', subjectType: input.leadId ? 'lead' : 'none', subjectId: input.leadId ?? null, title: input.title, assigneeUserId: input.assigneeUserId, now: ctx.services.now(), dueAt: new Date(input.dueAt) });
    if (!id) throw new AppError('conflict', { details: { reason: 'open_item_exists' } });
    return { id };
  },
});

export const queueSettingsAction = defineAction({
  ...platform,
  id: 'sales.queue.settings',
  method: 'PUT',
  path: '/founder/queues/settings',
  summary: S('Prazos (SLA) e escalonamento das filas', 'Queue deadlines (SLA) and escalation', 'Plazos (SLA) y escalamiento de las colas'),
  permission: 'platform.queue.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ queues: z.array(z.object({ queue: z.enum(['lead_contact', 'demo_follow_up', 'trial_follow_up', 'waitlist_invite', 'custom']), slaMinutes: z.number().int().min(5).max(43_200), warnMinutes: z.number().int().min(0).max(43_200), escalate: z.boolean() })).max(5) }),
  output: z.object({ queues: z.array(z.object({ queue: z.string(), slaMinutes: z.number().int(), warnMinutes: z.number().int(), escalate: z.boolean() })) }),
  handler: async (ctx, input) => {
    const now = ctx.services.now();
    for (const q of input.queues) {
      if (q.warnMinutes >= q.slaMinutes) throw new AppError('validation_failed', { details: { fields: { warnMinutes: 'validation.range' } } });
      await ctx.tx.update(workQueueSettings).set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: 'replaced' }).where(and(eq(workQueueSettings.queue, q.queue), isNull(workQueueSettings.deletedAt)));
      await ctx.tx.insert(workQueueSettings).values({ id: newId(), ...q });
    }
    const rows = await ctx.tx.select().from(workQueueSettings).where(isNull(workQueueSettings.deletedAt));
    return { queues: QUEUES.map((q: WorkQueue) => ({ queue: q, ...(rows.find((r) => r.queue === q) ?? DEFAULT_SLA[q]) })).map((r) => ({ queue: r.queue, slaMinutes: r.slaMinutes, warnMinutes: r.warnMinutes, escalate: r.escalate })) };
  },
});

// ── Temporary access by link (screen 17) ──────────────────────────────────────────
const zTemp = z.object({ id: zId(), name: z.string(), permissions: z.array(z.string()), accessExpiresAt: zIso(), status: z.enum(['pending', 'active', 'expired', 'revoked']), acceptedName: z.string().nullable(), createdAt: zIso() });

export const createTemporaryAccess = defineAction({
  ...platform,
  id: 'sales.temporary_access.create',
  method: 'POST',
  path: '/founder/temporary-access',
  summary: S('Acesso temporário por link (nome, telefone, expira em horas, só o que você liberar)', 'Temporary access by link (name, phone, expires in hours, only what you release)', 'Acceso temporal por enlace (nombre, teléfono, expira en horas, solo lo que usted libere)'),
  permission: 'team.member.invite',
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().max(320),
    phone: z.string().max(40).optional(),
    hours: z.number().int().min(1).max(24).default(8),
    permissions: z.array(z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/)).min(1).max(100),
  }),
  output: z.object({ id: zId(), link: z.string(), accessExpiresAt: zIso() }),
  handler: async (ctx, input) => {
    const phone = input.phone ? normalizePhoneFor(input.phone, 'BR') : null;
    if (input.phone && !phone) throw new AppError('validation_failed', { details: { fields: { phone: 'validation.phone' } } });
    for (const key of input.permissions) {
      const def = permissionDefinition(key);
      if (!def || def.selfService || !def.allowedScopes.includes('platform')) throw new AppError('validation_failed', { details: { fields: { permissions: 'unknown_permission' } } });
    }
    const accessExpiresAt = new Date(ctx.services.now().getTime() + input.hours * 3_600_000);
    const specs = [...new Set(input.permissions)].map((permissionKey) => ({ permissionKey, scopeType: 'platform' as const, clinicId: null, expiresAt: iso(accessExpiresAt) }));
    // Law 6: only what the creator holds; the invitation re-checks on acceptance.
    for (const s of specs) assertCanGrant(ctx.perms!, toGrantSpec({ kind: 'platform' }, s));
    const inv = await createInvitation.handler({ ...ctx, tenant: { orgId: null, clinicId: null } }, { email: input.email, displayName: input.name, title: 'Acesso temporário', message: undefined, roleId: null, clinicIds: [], grants: specs, expiresInDays: 1 });
    // The grants carry their expiry (the foundation's invitation stores the spec as given here).
    await ctx.tx.update(invitations).set({ grantSpec: specs }).where(eq(invitations.id, inv.id));
    const id = newId();
    await ctx.tx.insert(temporaryAccessLinks).values({ id, invitationId: inv.id, name: input.name, phoneCiphertext: phone ? ctx.services.crypto.encrypt(phone, aadFor('temporary_access_links', 'phone', id)) : null, permissions: specs.map((s) => s.permissionKey), accessExpiresAt });
    await ctx.audit({ action: 'sales.temporary_access.create', targetType: 'temporary_access', targetId: id, after: { permissions: specs.map((s) => s.permissionKey), accessExpiresAt: iso(accessExpiresAt) } });
    return { id, link: inv.link, accessExpiresAt: iso(accessExpiresAt) };
  },
});

export const listTemporaryAccess = defineAction({
  ...platform,
  id: 'sales.temporary_access.list',
  method: 'GET',
  path: '/founder/temporary-access',
  summary: S('Acessos temporários', 'Temporary access links', 'Accesos temporales'),
  permission: 'team.member.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ items: z.array(zTemp) }),
  handler: async (ctx) => {
    const rows = await ctx.tx
      .select({ t: temporaryAccessLinks, acceptedAt: invitations.acceptedAt, acceptedName: users.displayName })
      .from(temporaryAccessLinks)
      .innerJoin(invitations, eq(invitations.id, temporaryAccessLinks.invitationId))
      .leftJoin(users, eq(users.id, invitations.acceptedUserId))
      .where(isNull(temporaryAccessLinks.deletedAt))
      .orderBy(desc(temporaryAccessLinks.createdAt))
      .limit(100);
    const now = ctx.services.now();
    return {
      items: rows.map(({ t, acceptedAt, acceptedName }) => ({
        id: t.id,
        name: t.name,
        permissions: t.permissions,
        accessExpiresAt: iso(t.accessExpiresAt),
        status: (t.revokedAt ? 'revoked' : t.accessExpiresAt <= now ? 'expired' : acceptedAt ? 'active' : 'pending') as 'active',
        acceptedName,
        createdAt: iso(t.createdAt),
      })),
    };
  },
});

export const revokeTemporaryAccess = defineAction({
  ...platform,
  id: 'sales.temporary_access.revoke',
  method: 'POST',
  path: '/founder/temporary-access/{accessId}/revoke',
  summary: S('Encerrar um acesso temporário agora', 'End a temporary access now', 'Terminar un acceso temporal ahora'),
  permission: 'team.grant.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ accessId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [t] = await ctx.tx.select().from(temporaryAccessLinks).where(and(eq(temporaryAccessLinks.id, input.accessId), isNull(temporaryAccessLinks.deletedAt))).for('update');
    if (!t) throw new AppError('not_found', { details: { resource: 'temporary_access' } });
    if (t.revokedAt) return OK;
    const now = ctx.services.now();
    const me = requireActor(ctx).userId;
    const [inv] = await ctx.tx.select().from(invitations).where(eq(invitations.id, t.invitationId)).for('update');
    if (inv && !inv.acceptedAt && !inv.revokedAt) await ctx.tx.update(invitations).set({ revokedAt: now, revokedBy: me }).where(eq(invitations.id, inv.id));
    if (inv?.acceptedUserId) {
      await ctx.tx
        .update(grants)
        .set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: `temporary access revoked: ${input.reason}` })
        .where(and(eq(grants.userId, inv.acceptedUserId), eq(grants.note, `invitation:${inv.id}`), isNull(grants.deletedAt)));
      ctx.services.permissions.invalidate(inv.acceptedUserId);
    }
    await ctx.tx.update(temporaryAccessLinks).set({ revokedAt: now, revokedBy: me }).where(eq(temporaryAccessLinks.id, t.id));
    await ctx.audit({ action: 'sales.temporary_access.revoke', targetType: 'temporary_access', targetId: t.id, reason: input.reason });
    return OK;
  },
});

export const growthSalesActions = [
  listLeads,
  getLead,
  createLead,
  importLeads,
  updateLead,
  setLeadStage,
  assignLead,
  addLeadActivity,
  startLeadTrial,
  deleteLead,
  restoreLead,
  listAgents,
  myAgentProfile,
  upsertAgent,
  createAgentDemo,
  agentHierarchy,
  setTarget,
  performance,
  createAgentPayout,
  adjustCommission,
  listQueue,
  completeQueueItem,
  createQueueItem,
  queueSettingsAction,
  createTemporaryAccess,
  listTemporaryAccess,
  revokeTemporaryAccess,
];
