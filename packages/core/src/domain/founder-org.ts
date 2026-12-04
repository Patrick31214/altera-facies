import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  clinics,
  encodeCursor,
  mfaTotpFactors,
  newId,
  organizations,
  recoveryCodes,
  users,
  webauthnCredentials,
  type Tx,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { emailAad } from '../auth/users';
import { revokeAllSessions } from '../auth/sessions';
import { normalizeEmail, slugify } from '../validators/index';
import { encodeAddress, encodeTaxId, loadCountrySettings, zCountryCode, zTaxIdInput } from '../countries/index';
import { SPEND_TIME_ZONE } from '../spend/guard';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';
import { seedRoleTemplates, createInvitation } from './team';
import { netMrr } from './founder-subscriptions';

const platform = { auth: 'session' as const, tenant: 'none' as const };

// ── Overview (screen 19) ──────────────────────────────────────────────────────────
interface MonthRow extends Record<string, unknown> {
  month: string;
  mrr_cents: number;
}

/** A subscription belongs to its own country, else its clinic's (older rows may not carry one). */
const subCountryIs = (country: string | null, alias = 's'): SQL =>
  country ? sql`and coalesce(${sql.raw(alias)}.country_code, (select oc.country_code from organizations oc where oc.id = ${sql.raw(alias)}.organization_id)) = ${country}` : sql``;

/**
 * MRR at the end of each of the last 12 months: subscriptions live at that instant, past
 * their trial, at their monthly-equivalent net price. One query over indexed columns.
 */

const mrrSql = (at: Date, country: string | null = null) => sql`
  with months as (
    select (date_trunc('month', ${at}::timestamptz) - make_interval(months => g))::date as month_start
    from generate_series(0, 11) g
  )
  select to_char(m.month_start, 'YYYY-MM') as month,
    coalesce(sum(
      case when s.id is null then 0 else
        (case when s.discount_kind is not null and (s.discount_cycles_remaining is null or s.discount_cycles_remaining > 0)
              then greatest(0, s.unit_price_cents - case when s.discount_kind = 'percent'
                     then round(s.unit_price_cents * s.discount_percent_bp / 10000.0)::bigint else s.discount_amount_cents end)
              else s.unit_price_cents end)
        / case when s.billing_cycle = 'annual' then 12 else 1 end
      end), 0)::bigint as mrr_cents
  from months m
  left join subscriptions s
    on s.deleted_at is null
   and s.status not in ('paused')
   and s.started_at < least(m.month_start + interval '1 month', ${at}::timestamptz)
   and (s.ended_at is null or s.ended_at >= least(m.month_start + interval '1 month', ${at}::timestamptz))
   and (s.trial_ends_at is null or s.trial_ends_at <= least(m.month_start + interval '1 month', ${at}::timestamptz))
   ${subCountryIs(country)}
  group by m.month_start
  order by m.month_start`;

export const overview = defineAction({
  ...platform,
  id: 'platform.overview.get',
  method: 'GET',
  path: '/founder/overview',
  summary: S('Visão geral da plataforma (de todos os países ou de um país)', 'Platform overview (every country or one country)', 'Visión general de la plataforma (de todos los países o de un país)'),
  tags: ['founder'],
  permission: 'platform.overview.read',
  audit: 'none',
  ai: 'read',
  /** With a country, every figure is that country's: clinics, people, subscriptions, revenue, spend, WhatsApp and activity (limits and the kill switch stay platform-wide). */
  input: z.object({ country: zCountryCode().optional() }),
  output: z.object({
    organizations: z.number().int(),
    newOrganizations30d: z.number().int(),
    clinics: z.number().int(),
    users: z.number().int(),
    activeSubscriptions: z.number().int(),
    trialingSubscriptions: z.number().int(),
    mrrCents: z.number().int(),
    mrrChangeBp: z.number().int().nullable(),
    averageTicketCents: z.number().int(),
    churn30dBp: z.number().int().nullable(),
    mrrHistory: z.array(z.object({ month: z.string(), mrrCents: z.number().int() })),
    planMix: z.array(z.object({ planId: zId(), planName: z.string(), mrrCents: z.number().int(), subscriptions: z.number().int() })),
    spend: z.object({
      todayCostCents: z.number().int(),
      monthCostCents: z.number().int(),
      monthAmountCents: z.number().int(),
      dayLimitCents: z.number().int().nullable(),
      monthLimitCents: z.number().int().nullable(),
      paused: z.boolean(),
      pausedReason: z.string().nullable(),
    }),
    whatsapp: z.object({ monthCostCents: z.number().int(), monthChargedCents: z.number().int(), monthMessages: z.number().int() }),
    recentActivity: z.array(z.object({ id: zId(), occurredAt: zIso(), action: z.string(), actorName: z.string().nullable(), organizationName: z.string().nullable(), organizationId: zId().nullable(), targetType: z.string().nullable(), targetId: z.string().nullable(), outcome: z.string() })),
  }),
  handler: async (ctx, input) => {
    const { tx } = ctx;
    const country = input.country ?? null;
    const orgIn: SQL = country ? sql`and o.country_code = ${country}` : sql``;
    const subIn = subCountryIs(country);
    const counts = await tx.execute<Record<string, number>>(sql`
      select
        (select count(*)::int from organizations o where o.deleted_at is null ${orgIn}) as organizations,
        (select count(*)::int from organizations o where o.deleted_at is null and o.created_at > now() - interval '30 days' ${orgIn}) as new_orgs,
        (select count(*)::int from clinics c join organizations o on o.id = c.organization_id where c.deleted_at is null ${orgIn}) as clinics,
        ${
          country
            ? sql`(select count(distinct m.user_id)::int from memberships m join organizations o on o.id = m.organization_id join users u on u.id = m.user_id
                 where m.deleted_at is null and u.deleted_at is null and u.status = 'active' ${orgIn})`
            : sql`(select count(*)::int from users where deleted_at is null and status = 'active')`
        } as users,
        (select count(*)::int from subscriptions s where s.deleted_at is null and s.status in ('active', 'past_due') ${subIn}) as active_subs,
        (select count(*)::int from subscriptions s where s.deleted_at is null and s.status = 'trialing' ${subIn}) as trialing_subs,
        (select count(*)::int from subscriptions s where s.deleted_at is null and s.canceled_at > now() - interval '30 days' ${subIn}) as canceled_30d,
        (select count(*)::int from subscriptions s where s.deleted_at is null and s.started_at <= now() - interval '30 days'
           and (s.ended_at is null or s.ended_at > now() - interval '30 days') and s.status <> 'trialing' ${subIn}) as base_30d`);
    const c = counts.rows[0] ?? {};
    const history = await tx.execute<MonthRow>(mrrSql(ctx.services.now(), country));
    const mrrHistory = history.rows.map((r) => ({ month: r.month, mrrCents: Number(r.mrr_cents) }));
    const live = await tx.execute<{
      plan_id: string; plan_name: string; unit_price_cents: number; billing_cycle: 'monthly' | 'annual'; status: 'active' | 'past_due' | 'trialing' | 'paused' | 'canceled';
      discount_kind: 'percent' | 'fixed' | null; discount_percent_bp: number | null; discount_amount_cents: number | null; discount_cycles_remaining: number | null;
    }>(sql`
      select s.plan_id, p.name as plan_name, s.unit_price_cents, s.billing_cycle, s.status, s.discount_kind, s.discount_percent_bp,
             s.discount_amount_cents, s.discount_cycles_remaining
      from subscriptions s join plans p on p.id = s.plan_id
      where s.deleted_at is null and s.status in ('active', 'past_due') ${subIn}`);
    const mix = new Map<string, { planId: string; planName: string; mrrCents: number; subscriptions: number }>();
    let mrr = 0;
    for (const s of live.rows) {
      const v = netMrr({
        unitPriceCents: Number(s.unit_price_cents),
        billingCycle: s.billing_cycle,
        status: s.status,
        discountKind: s.discount_kind,
        discountPercentBp: s.discount_percent_bp,
        discountAmountCents: s.discount_amount_cents === null ? null : Number(s.discount_amount_cents),
        discountCyclesRemaining: s.discount_cycles_remaining,
      });
      mrr += v;
      const e = mix.get(s.plan_id) ?? { planId: s.plan_id, planName: s.plan_name, mrrCents: 0, subscriptions: 0 };
      e.mrrCents += v;
      e.subscriptions += 1;
      mix.set(s.plan_id, e);
    }
    const prev = mrrHistory[mrrHistory.length - 2]?.mrrCents ?? 0;
    const activeSubs = Number(c.active_subs ?? 0);
    // Spend of one country is the sum of its clinics' counters; of every country, the platform counter.
    const scope: SQL = country
      ? sql`scope_key <> 'platform' and organization_id in (select o.id from organizations o where o.country_code = ${country})`
      : sql`scope_key = 'platform'`;
    const day = sql`(now() at time zone ${SPEND_TIME_ZONE})::date`;
    const month = sql`date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date`;
    const spend = await tx.execute<{ today: number; month: number; month_amount: number; wa_cost: number; wa_amount: number; wa_qty: number }>(sql`
      select
        coalesce((select sum(cost_cents) from spend_counters where ${scope} and meter_key = '*' and period = 'day' and period_start = ${day}), 0)::bigint as today,
        coalesce((select sum(cost_cents) from spend_counters where ${scope} and meter_key = '*' and period = 'month' and period_start = ${month}), 0)::bigint as month,
        coalesce((select sum(amount_cents) from spend_counters where ${scope} and meter_key = '*' and period = 'month' and period_start = ${month}), 0)::bigint as month_amount,
        coalesce((select sum(cost_cents) from spend_counters where ${scope} and meter_key like 'whatsapp.%' and period = 'month' and period_start = ${month}), 0)::bigint as wa_cost,
        coalesce((select sum(amount_cents) from spend_counters where ${scope} and meter_key like 'whatsapp.%' and period = 'month' and period_start = ${month}), 0)::bigint as wa_amount,
        coalesce((select sum(quantity) from spend_counters where ${scope} and meter_key like 'whatsapp.%' and period = 'month' and period_start = ${month}), 0)::bigint as wa_qty`);
    const limits = await tx.execute<{ period: string; limit_cents: number }>(sql`
      select period, limit_cents from spend_limits where scope_type = 'platform' and meter_key = '*' and measure = 'cost' and deleted_at is null`);
    const kill = await tx.execute<{ reason: string }>(sql`
      select reason from spend_kill_switches where scope_type = 'platform' and released_at is null and deleted_at is null limit 1`);
    const activity = await tx.execute<{ id: string; occurred_at: Date; action: string; actor_name: string | null; org_name: string | null; organization_id: string | null; target_type: string | null; target_id: string | null; outcome: string }>(sql`
      select a.id, a.occurred_at, a.action, u.display_name as actor_name, o.name as org_name, a.organization_id, a.target_type, a.target_id, a.outcome
      from audit_events a
      left join users u on u.id = a.actor_user_id
      left join organizations o on o.id = a.organization_id
      where a.occurred_at > now() - interval '30 days'
        and (a.action like 'platform.%' or a.action like 'team.invitation.accept')
        and a.action not like '%.list' and a.action not like '%.get'
        ${country ? sql`and o.country_code = ${country}` : sql``}
      order by a.occurred_at desc, a.id desc limit 8`);
    const s = spend.rows[0];
    return {
      organizations: Number(c.organizations ?? 0),
      newOrganizations30d: Number(c.new_orgs ?? 0),
      clinics: Number(c.clinics ?? 0),
      users: Number(c.users ?? 0),
      activeSubscriptions: activeSubs,
      trialingSubscriptions: Number(c.trialing_subs ?? 0),
      mrrCents: mrr,
      mrrChangeBp: prev > 0 ? Math.round(((mrr - prev) * 10_000) / prev) : null,
      averageTicketCents: activeSubs > 0 ? Math.round(mrr / activeSubs) : 0,
      churn30dBp: Number(c.base_30d ?? 0) > 0 ? Math.round((Number(c.canceled_30d ?? 0) * 10_000) / Number(c.base_30d)) : null,
      mrrHistory,
      planMix: [...mix.values()].sort((a, b) => b.mrrCents - a.mrrCents),
      spend: {
        todayCostCents: Number(s?.today ?? 0),
        monthCostCents: Number(s?.month ?? 0),
        monthAmountCents: Number(s?.month_amount ?? 0),
        dayLimitCents: limits.rows.find((l) => l.period === 'day') ? Number(limits.rows.find((l) => l.period === 'day')!.limit_cents) : null,
        monthLimitCents: limits.rows.find((l) => l.period === 'month') ? Number(limits.rows.find((l) => l.period === 'month')!.limit_cents) : null,
        paused: kill.rows.length > 0,
        pausedReason: kill.rows[0]?.reason ?? null,
      },
      whatsapp: { monthCostCents: Number(s?.wa_cost ?? 0), monthChargedCents: Number(s?.wa_amount ?? 0), monthMessages: Number(s?.wa_qty ?? 0) },
      recentActivity: activity.rows.map((a) => ({ id: a.id, occurredAt: iso(new Date(a.occurred_at)), action: a.action, actorName: a.actor_name, organizationName: a.org_name, organizationId: a.organization_id, targetType: a.target_type, targetId: a.target_id, outcome: a.outcome })),
    };
  },
});

// ── Organizations ─────────────────────────────────────────────────────────────────
const zOrgRow = z.object({
  id: zId(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(['active', 'suspended']),
  clinicsCount: z.number().int(),
  membersCount: z.number().int(),
  planName: z.string().nullable(),
  subscriptionStatus: z.string().nullable(),
  createdAt: zIso(),
  deleted: z.boolean(),
});

export const listOrganizations = defineAction({
  ...platform,
  id: 'platform.organization.list',
  method: 'GET',
  path: '/founder/organizations',
  summary: S('Listar clínicas assinantes', 'List subscribing clinics', 'Listar clínicas suscriptoras'),
  tags: ['founder'],
  permission: 'platform.organization.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, q: z.string().trim().min(2).max(100).optional(), status: z.enum(['active', 'suspended', 'deleted']).optional() }),
  output: pageOutput(zOrgRow),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const r = await ctx.tx.execute<{
      id: string; name: string; slug: string; status: 'active' | 'suspended'; created_at: Date; deleted: boolean;
      clinics_count: number; members_count: number; plan_name: string | null; sub_status: string | null;
    }>(sql`
      select o.id, o.name, o.slug, o.status, o.created_at, (o.deleted_at is not null) as deleted,
        (select count(*)::int from clinics c where c.organization_id = o.id and c.deleted_at is null) as clinics_count,
        (select count(*)::int from memberships m where m.organization_id = o.id and m.deleted_at is null) as members_count,
        s.plan_name, s.status as sub_status
      from organizations o
      left join lateral (
        select p.name as plan_name, s.status from subscriptions s join plans p on p.id = s.plan_id
        where s.organization_id = o.id and s.deleted_at is null order by s.created_at desc limit 1
      ) s on true
      where ${input.status === 'deleted' ? sql`o.deleted_at is not null` : sql`o.deleted_at is null`}
        ${input.status && input.status !== 'deleted' ? sql`and o.status = ${input.status}` : sql``}
        ${input.q ? sql`and o.name ilike ${'%' + input.q.replace(/[%_\\]/g, '\\$&') + '%'}` : sql``}
        ${cursor ? sql`and (o.created_at, o.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
      order by o.created_at desc, o.id desc
      limit ${limit + 1}`);
    const page = r.rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        status: o.status,
        clinicsCount: Number(o.clinics_count),
        membersCount: Number(o.members_count),
        planName: o.plan_name,
        subscriptionStatus: o.sub_status,
        createdAt: iso(new Date(o.created_at)),
        deleted: o.deleted,
      })),
      nextCursor: r.rows.length > limit && last ? encodeCursor([iso(new Date(last.created_at)), last.id]) : null,
    };
  },
});

async function uniqueOrgSlug(tx: Tx, name: string): Promise<string> {
  const base = slugify(name) || 'clinica';
  let slug = base;
  for (let i = 2; ; i++) {
    const [taken] = await tx.select({ id: organizations.id }).from(organizations).where(and(eq(organizations.slug, slug), isNull(organizations.deletedAt)));
    if (!taken) return slug;
    slug = `${base}-${i}`;
  }
}

export const getOrganizationDetail = defineAction({
  ...platform,
  id: 'platform.organization.get',
  method: 'GET',
  path: '/founder/organizations/{organizationId}',
  summary: S('Ver uma clínica assinante', 'View a subscribing clinic', 'Ver una clínica suscriptora'),
  tags: ['founder'],
  permission: 'platform.organization.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ organizationId: zId() }),
  output: z.object({
    id: zId(),
    name: z.string(),
    legalName: z.string().nullable(),
    slug: z.string(),
    status: z.enum(['active', 'suspended']),
    timeZone: z.string(),
    createdAt: zIso(),
    membersCount: z.number().int(),
    clinics: z.array(z.object({ id: zId(), name: z.string(), city: z.string().nullable(), region: z.string().nullable(), countryCode: z.string(), status: z.string() })),
    subscriptionId: zId().nullable(),
    countryCode: z.string(),
  }),
  handler: async (ctx, input) => {
    const [o] = await ctx.tx.select().from(organizations).where(and(eq(organizations.id, input.organizationId), isNull(organizations.deletedAt)));
    if (!o) throw new AppError('not_found');
    const units = await ctx.tx.select().from(clinics).where(and(eq(clinics.organizationId, o.id), isNull(clinics.deletedAt))).orderBy(clinics.name);
    const counts = await ctx.tx.execute<{ members: number; subscription_id: string | null }>(sql`
      select (select count(*)::int from memberships where organization_id = ${o.id} and deleted_at is null) as members,
             (select id from subscriptions where organization_id = ${o.id} and deleted_at is null order by created_at desc limit 1) as subscription_id`);
    return {
      id: o.id,
      name: o.name,
      legalName: o.legalName,
      slug: o.slug,
      status: o.status,
      timeZone: o.timeZone,
      createdAt: iso(o.createdAt),
      membersCount: Number(counts.rows[0]?.members ?? 0),
      clinics: units.map((c) => ({ id: c.id, name: c.name, city: c.city, region: c.region, countryCode: c.countryCode, status: c.status })),
      subscriptionId: counts.rows[0]?.subscription_id ?? null,
      countryCode: o.countryCode,
    };
  },
});

export const createOrganization = defineAction({
  ...platform,
  id: 'platform.organization.create',
  method: 'POST',
  path: '/founder/organizations',
  summary: S('Cadastrar uma organização com suas unidades e convidar o proprietário', 'Create an organization with its units and invite the owner', 'Registrar una organización con sus unidades e invitar al propietario'),
  tags: ['founder'],
  permission: 'platform.organization.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    name: z.string().trim().min(2).max(200),
    legalName: z.string().trim().max(200).optional(),
    /** ISO 3166-1 country (Brazil by default); sets the currency, formats and defaults. */
    countryCode: zCountryCode().default('BR'),
    taxId: zTaxIdInput().optional(),
    /** Brazilian CNPJ shorthand for `taxId: { type: 'br.cnpj', value }`. */
    cnpj: z.string().max(30).optional(),
    timeZone: z.string().optional(),
    clinics: z
      .array(z.object({ name: z.string().trim().min(2).max(200), city: z.string().trim().max(100).optional(), region: z.string().trim().max(120).optional() }))
      .min(1)
      .max(50),
    owner: z.object({ email: z.string().max(320), displayName: z.string().trim().min(2).max(120) }),
  }),
  output: z.object({ organizationId: zId(), clinicIds: z.array(zId()), ownerInvitationLink: z.string() }),
  handler: async (ctx, input) => {
    if (!normalizeEmail(input.owner.email)) throw new AppError('validation_failed', { details: { fields: { 'owner.email': 'validation.email' } } });
    const country = await loadCountrySettings(ctx.tx, input.countryCode);
    const timeZone = input.timeZone ?? country.defaultTimeZone;
    if (!Intl.supportedValuesOf('timeZone').includes(timeZone)) throw new AppError('validation_failed', { details: { fields: { timeZone: 'validation.time_zone' } } });
    const orgId = newId();
    const taxInput = input.taxId ?? (input.cnpj ? { type: 'br.cnpj', value: input.cnpj } : null);
    await ctx.tx.insert(organizations).values({
      id: orgId,
      name: input.name,
      legalName: input.legalName ?? null,
      countryCode: input.countryCode,
      locale: country.defaultLocale,
      ...encodeTaxId(ctx.services.crypto, 'organizations', orgId, input.countryCode, taxInput, input.cnpj && !input.taxId ? 'cnpj' : 'taxId'),
      slug: await uniqueOrgSlug(ctx.tx, input.name),
      timeZone,
    });
    const clinicIds: string[] = [];
    for (const [i, c] of input.clinics.entries()) {
      const id = newId();
      clinicIds.push(id);
      let slug = slugify(c.name) || 'unidade';
      if (clinicIds.length > 1) slug = `${slug}-${clinicIds.length}`;
      const address = encodeAddress(input.countryCode, { city: c.city ?? null, region: c.region ?? null }, { field: `clinics.${i}` });
      await ctx.tx.insert(clinics).values({ id, organizationId: orgId, name: c.name, slug, countryCode: input.countryCode, timeZone, ...address });
    }
    const roleIds = await seedRoleTemplates(ctx.tx, orgId, ctx.locale);
    await ctx.audit({ action: 'platform.organization.create', organizationId: orgId, targetType: 'organization', targetId: orgId, after: { name: input.name, clinics: input.clinics } });
    // The owner invitation is created inside the new organization (the Founder holds everything).
    const invitation = await createInvitation.handler(
      { ...ctx, tenant: { orgId, clinicId: null } },
      { email: input.owner.email, displayName: input.owner.displayName, title: undefined, message: undefined, roleId: roleIds.get('owner') ?? null, clinicIds, grants: [], expiresInDays: undefined },
    );
    return { organizationId: orgId, clinicIds, ownerInvitationLink: invitation.link };
  },
});

export const setOrganizationStatus = defineAction({
  ...platform,
  id: 'platform.organization.set_status',
  method: 'POST',
  path: '/founder/organizations/{organizationId}/status',
  summary: S('Suspender ou reativar uma organização', 'Suspend or reactivate an organization', 'Suspender o reactivar una organización'),
  tags: ['founder'],
  permission: 'platform.organization.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ organizationId: zId(), status: z.enum(['active', 'suspended']), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [o] = await ctx.tx.select().from(organizations).where(and(eq(organizations.id, input.organizationId), isNull(organizations.deletedAt)));
    if (!o) throw new AppError('not_found');
    await ctx.tx.update(organizations).set({ status: input.status }).where(eq(organizations.id, o.id));
    await ctx.audit({ action: 'platform.organization.set_status', organizationId: o.id, targetType: 'organization', targetId: o.id, reason: input.reason, before: { status: o.status }, after: { status: input.status } });
    ctx.services.permissions.invalidate('*');
    return OK;
  },
});

// ── Users (platform administration) ───────────────────────────────────────────────
const zUserRow = z.object({
  id: zId(),
  email: z.string(),
  displayName: z.string(),
  status: z.enum(['active', 'disabled']),
  lockedUntil: zIso().nullable(),
  mfaEnrolled: z.boolean(),
  lastSignInAt: zIso().nullable(),
  organizations: z.number().int(),
  isFounder: z.boolean(),
  createdAt: zIso(),
});

export const listUsers = defineAction({
  ...platform,
  id: 'platform.user.list',
  method: 'GET',
  path: '/founder/users',
  summary: S('Listar contas', 'List accounts', 'Listar cuentas'),
  tags: ['founder'],
  permission: 'platform.user.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ ...zPageInput, email: z.string().max(320).optional(), q: z.string().trim().min(2).max(100).optional() }),
  output: pageOutput(zUserRow),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const email = input.email ? normalizeEmail(input.email) : null;
    const fid = await ctx.services.permissions.founderId();
    const r = await ctx.tx.execute<{
      id: string; email_ciphertext: string; display_name: string; status: 'active' | 'disabled'; locked_until: Date | null;
      mfa_enrolled_at: Date | null; last_sign_in_at: Date | null; created_at: Date; orgs: number;
    }>(sql`
      select u.id, u.email_ciphertext, u.display_name, u.status, u.locked_until, u.mfa_enrolled_at, u.last_sign_in_at, u.created_at,
        (select count(*)::int from memberships m where m.user_id = u.id and m.deleted_at is null) as orgs
      from users u
      where u.deleted_at is null
        ${email ? sql`and u.email_bidx = ${ctx.services.crypto.blindIndex('email', email)}` : sql``}
        ${input.q ? sql`and u.display_name ilike ${'%' + input.q.replace(/[%_\\]/g, '\\$&') + '%'}` : sql``}
        ${cursor ? sql`and (u.created_at, u.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
      order by u.created_at desc, u.id desc limit ${limit + 1}`);
    const page = r.rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await Promise.all(
        page.map(async (u) => ({
          id: u.id,
          email: await ctx.services.crypto.decrypt(u.email_ciphertext, emailAad(u.id)),
          displayName: u.display_name,
          status: u.status,
          lockedUntil: u.locked_until ? iso(new Date(u.locked_until)) : null,
          mfaEnrolled: u.mfa_enrolled_at !== null,
          lastSignInAt: u.last_sign_in_at ? iso(new Date(u.last_sign_in_at)) : null,
          organizations: Number(u.orgs),
          isFounder: u.id === fid,
          createdAt: iso(new Date(u.created_at)),
        })),
      ),
      nextCursor: r.rows.length > limit && last ? encodeCursor([iso(new Date(last.created_at)), last.id]) : null,
    };
  },
});

/** Law 5 guard shared by every administrative action on accounts. */
async function assertActOnUser(ctx: ActionContext, userId: string): Promise<typeof users.$inferSelect> {
  const fid = await ctx.services.permissions.founderId();
  if (fid && userId === fid) throw new AppError('founder_protected', { details: { targetUserId: userId } });
  if (userId === requireActor(ctx).userId) throw new AppError('cannot_grant_self');
  const [u] = await ctx.tx.select().from(users).where(and(eq(users.id, userId), isNull(users.deletedAt))).for('update');
  if (!u) throw new AppError('not_found');
  return u;
}

export const manageUser = defineAction({
  ...platform,
  id: 'platform.user.manage',
  method: 'POST',
  path: '/founder/users/{userId}/manage',
  summary: S('Bloquear, desbloquear, desativar ou reativar uma conta', 'Lock, unlock, disable or enable an account', 'Bloquear, desbloquear, desactivar o reactivar una cuenta'),
  tags: ['founder'],
  permission: 'platform.user.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ userId: zId(), operation: z.enum(['lock', 'unlock', 'disable', 'enable']), minutes: z.number().int().min(1).max(60 * 24 * 30).optional(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const u = await assertActOnUser(ctx, input.userId);
    const now = ctx.services.now();
    const before = { status: u.status, lockedUntil: isoOrNull(u.lockedUntil) };
    switch (input.operation) {
      case 'lock':
        await ctx.tx.update(users).set({ lockedUntil: new Date(now.getTime() + (input.minutes ?? 60) * 60_000) }).where(eq(users.id, u.id));
        await revokeAllSessions(ctx.tx, u.id, requireActor(ctx).userId, `locked: ${input.reason}`, now);
        break;
      case 'unlock':
        await ctx.tx.update(users).set({ lockedUntil: null, failedSignInCount: 0 }).where(eq(users.id, u.id));
        break;
      case 'disable':
        await ctx.tx.update(users).set({ status: 'disabled' }).where(eq(users.id, u.id));
        await revokeAllSessions(ctx.tx, u.id, requireActor(ctx).userId, `disabled: ${input.reason}`, now);
        break;
      case 'enable':
        await ctx.tx.update(users).set({ status: 'active' }).where(eq(users.id, u.id));
        break;
    }
    const [after] = await ctx.tx.select({ status: users.status, lockedUntil: users.lockedUntil }).from(users).where(eq(users.id, u.id));
    await ctx.audit({ action: `platform.user.${input.operation}`, targetType: 'user', targetId: u.id, reason: input.reason, before, after: { status: after?.status, lockedUntil: isoOrNull(after?.lockedUntil) } });
    ctx.services.permissions.invalidate(u.id);
    return OK;
  },
});

export const resetUserMfa = defineAction({
  ...platform,
  id: 'platform.user.reset_mfa',
  method: 'POST',
  path: '/founder/users/{userId}/reset-mfa',
  summary: S('Redefinir o segundo fator de uma conta (nova configuração obrigatória)', 'Reset an account’s second factor (setup required again)', 'Restablecer el segundo factor de una cuenta (nueva configuración obligatoria)'),
  tags: ['founder'],
  permission: 'platform.user.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ userId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const u = await assertActOnUser(ctx, input.userId);
    const now = ctx.services.now();
    await ctx.tx.delete(mfaTotpFactors).where(eq(mfaTotpFactors.userId, u.id));
    await ctx.tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, u.id));
    await ctx.tx.update(webauthnCredentials).set({ deletedAt: now, deletionReason: `mfa reset: ${input.reason}` }).where(and(eq(webauthnCredentials.userId, u.id), isNull(webauthnCredentials.deletedAt)));
    await ctx.tx.update(users).set({ mfaEnrolledAt: null }).where(eq(users.id, u.id));
    await revokeAllSessions(ctx.tx, u.id, requireActor(ctx).userId, `mfa reset: ${input.reason}`, now);
    await ctx.audit({ action: 'platform.user.reset_mfa', targetType: 'user', targetId: u.id, reason: input.reason });
    return OK;
  },
});

// ── Audit ─────────────────────────────────────────────────────────────────────────
export const zAuditEvent = z.object({
  id: zId(),
  occurredAt: zIso(),
  organizationId: zId().nullable(),
  clinicId: zId().nullable(),
  actorType: z.string(),
  actorUserId: zId().nullable(),
  actorName: z.string().nullable(),
  aiProposalId: zId().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  outcome: z.string(),
  reason: z.string().nullable(),
  before: z.unknown(),
  after: z.unknown(),
  metadata: z.unknown(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
});

export const zAuditFilters = {
  ...zPageInput,
  actorUserId: zId().optional(),
  action: z.string().max(120).optional(),
  targetType: z.string().max(60).optional(),
  targetId: z.string().max(120).optional(),
  outcome: z.enum(['success', 'denied', 'failure']).optional(),
};

export async function auditPage(
  tx: Tx,
  input: { limit?: number; cursor?: string; organizationId?: string | null; clinicId?: string | null; actorUserId?: string; action?: string; targetType?: string; targetId?: string; outcome?: string },
) {
  const limit = pageLimit(input.limit);
  const cursor = readCursor(input.cursor, 2);
  const r = await tx.execute<Record<string, unknown> & { id: string; occurred_at: Date }>(sql`
    select a.*, u.display_name as actor_name from audit_events a left join users u on u.id = a.actor_user_id
    where true
      ${input.organizationId ? sql`and a.organization_id = ${input.organizationId}` : sql``}
      ${input.clinicId ? sql`and a.clinic_id = ${input.clinicId}` : sql``}
      ${input.actorUserId ? sql`and a.actor_user_id = ${input.actorUserId}` : sql``}
      ${input.action ? sql`and a.action = ${input.action}` : sql``}
      ${input.targetType ? sql`and a.target_type = ${input.targetType}` : sql``}
      ${input.targetId ? sql`and a.target_id = ${input.targetId}` : sql``}
      ${input.outcome ? sql`and a.outcome = ${input.outcome}` : sql``}
      ${cursor ? sql`and (a.occurred_at, a.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
    order by a.occurred_at desc, a.id desc
    limit ${limit + 1}`);
  const page = r.rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((a) => ({
      id: a.id,
      occurredAt: iso(new Date(a.occurred_at)),
      organizationId: (a.organization_id as string | null) ?? null,
      clinicId: (a.clinic_id as string | null) ?? null,
      actorType: a.actor_type as string,
      actorUserId: (a.actor_user_id as string | null) ?? null,
      actorName: (a.actor_name as string | null) ?? null,
      aiProposalId: (a.ai_proposal_id as string | null) ?? null,
      action: a.action as string,
      targetType: (a.target_type as string | null) ?? null,
      targetId: (a.target_id as string | null) ?? null,
      outcome: a.outcome as string,
      reason: (a.reason as string | null) ?? null,
      before: a.before ?? null,
      after: a.after ?? null,
      metadata: a.metadata ?? null,
      ip: (a.ip as string | null) ?? null,
      userAgent: (a.user_agent as string | null) ?? null,
      requestId: (a.request_id as string | null) ?? null,
    })),
    nextCursor: r.rows.length > limit && last ? encodeCursor([iso(new Date(last.occurred_at)), last.id]) : null,
  };
}

export const platformAudit = defineAction({
  ...platform,
  id: 'platform.audit.list',
  method: 'GET',
  path: '/founder/audit',
  summary: S('Auditoria da plataforma', 'Platform audit log', 'Auditoría de la plataforma'),
  tags: ['founder', 'audit'],
  permission: 'platform.audit.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ ...zAuditFilters, organizationId: zId().optional() }),
  output: pageOutput(zAuditEvent),
  handler: async (ctx, input) => auditPage(ctx.tx, input),
});

export const founderOrgActions = [overview, listOrganizations, getOrganizationDetail, createOrganization, setOrganizationStatus, listUsers, manageUser, resetUserMfa, platformAudit];
