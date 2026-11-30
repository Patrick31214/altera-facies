import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, newId, settings, siteContents, waitlistEntries, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { normalizeEmail } from '../validators/index';
import { t } from '../i18n/index';
import { loadCountrySettings, normalizePhoneFor, zCountryCode } from '../countries/index';
import {
  GROWTH_SETTINGS_KEY,
  SITE_LOCALES,
  defaultSiteContent,
  latestDraft,
  loadGrowthSettings,
  nextContentVersion,
  publishedContent,
  zGrowthSettings,
  zSiteContentInput,
  type SiteLocale,
} from '../growth/content';
import {
  aadWaitlist,
  activeTotal,
  confirmationMail,
  consentIpHash,
  eraseEntry,
  opaqueToken,
  positionOf,
  recordConsent,
  referralCode,
  referralUrl,
  rescoreAll,
  siteUrl,
  tokenHash,
} from '../growth/waitlist';
import { SITE_EVENT_TYPES, ingestEvents } from '../growth/analytics';
import { leadFromWaitlist } from './growth-sales';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, zId, zIso, zPageInput, zReason } from './shared';

const zLocale = z.enum(SITE_LOCALES);
const pub = { auth: 'public' as const, tenant: 'none' as const, permission: null, audit: 'none' as const, ai: 'never' as const, dbScope: 'system' as const, tags: ['public', 'growth'] };

// ── Public: the pre-launch site (apps/site) ──────────────────────────────────────
const zSiteOut = z.object({
  country: z.string(),
  locale: zLocale,
  available: z.boolean(),
  content: z.object({
    hero: z.object({ title: z.string(), emphasis: z.string(), subtitle: z.string(), ctaLabel: z.string(), filmUrl: z.string().nullable(), filmDuration: z.string().nullable() }),
    countdown: z.object({ launchAt: zIso().nullable(), waitlistCount: z.number().int() }),
    features: z.array(z.object({ icon: z.string(), title: z.string(), body: z.string() })),
    audiences: z.array(z.string()),
    videos: z.array(z.object({ title: z.string(), posterUrl: z.string().nullable(), url: z.string().nullable() })),
    referral: z.object({ title: z.string(), body: z.string(), bonusPositions: z.number().int() }),
    founderOffer: z.string().nullable(),
    legal: z.object({ privacyUrl: z.string(), termsUrl: z.string() }),
  }),
  plans: z.array(z.object({ code: z.string(), name: z.string(), priceMonthlyCents: z.number().int(), currency: z.string() })),
});

/** Active public plans with a price in the country (the plan's own price applies in Brazil). */
async function publicPlans(tx: Tx, country: string) {
  const r = await tx.execute<{ code: string; name: string; monthly: number; currency: string }>(sql`
    select p.code, p.name,
      coalesce(pr.price_monthly_cents, case when ${country} = 'BR' then p.price_monthly_cents end)::bigint as monthly,
      coalesce(pr.currency, case when ${country} = 'BR' then p.currency end) as currency
    from plans p
    left join plan_country_prices pr on pr.plan_id = p.id and pr.country_code = ${country} and pr.deleted_at is null
    where p.deleted_at is null and p.status = 'active' and p.visibility = 'public'
      and (p.available_from is null or p.available_from <= now()) and (p.available_until is null or p.available_until > now())
      and (pr.id is not null or ${country} = 'BR')
    order by p.display_order, p.name`);
  return r.rows.map((p) => ({ code: p.code, name: p.name, priceMonthlyCents: Number(p.monthly), currency: p.currency }));
}

export const publicSite = defineAction({
  ...pub,
  id: 'public.site.get',
  method: 'GET',
  path: '/public/site',
  summary: S('Conteúdo da página de pré-lançamento de um país e idioma', 'Pre-launch page content of a country and language', 'Contenido de la página de prelanzamiento de un país e idioma'),
  rateLimit: { max: 240, windowSeconds: 60, by: 'ip' },
  input: z.object({ country: zCountryCode(), locale: zLocale }),
  output: zSiteOut,
  handler: async (ctx, input) => {
    const cs = await loadCountrySettings(ctx.tx, input.country);
    const growth = await loadGrowthSettings(ctx.tx);
    const pc = await publishedContent(ctx.tx, input.country, input.locale, cs.defaultLocale);
    const c = pc.content;
    return {
      country: input.country,
      locale: pc.locale,
      available: cs.saleEnabled,
      content: {
        hero: c.hero,
        countdown: { launchAt: isoOrNull(pc.launchAt), waitlistCount: await activeTotal(ctx.tx, input.country) },
        features: c.features,
        audiences: c.audiences,
        videos: c.videos,
        referral: { title: c.referral.title, body: c.referral.body.replace('{n}', String(growth.referralBonusPositions)), bonusPositions: growth.referralBonusPositions },
        founderOffer: c.founderOffer,
        legal: c.legal,
      },
      plans: await publicPlans(ctx.tx, input.country),
    };
  },
});

const zUtm = z
  .object({ source: z.string().max(100).optional(), medium: z.string().max(100).optional(), campaign: z.string().max(100).optional(), content: z.string().max(100).optional(), term: z.string().max(100).optional() })
  .optional();

export const publicWaitlistJoin = defineAction({
  ...pub,
  id: 'public.waitlist.join',
  method: 'POST',
  path: '/public/waitlist',
  summary: S('Entrar na lista de espera (confirmação por e-mail)', 'Join the waitlist (confirmed by e-mail)', 'Unirse a la lista de espera (confirmación por correo)'),
  successStatus: 202,
  rateLimit: { max: 10, windowSeconds: 600, by: 'ip' },
  input: z.object({
    email: z.string().max(254),
    name: z.string().trim().min(2).max(120),
    countryCode: zCountryCode(),
    locale: zLocale,
    profession: z.string().trim().max(80).optional(),
    clinicName: z.string().trim().max(200).optional(),
    phone: z.string().max(40).optional(),
    referralCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,16}$/).optional(),
    consent: z.object({ privacy: z.literal(true), marketing: z.boolean(), version: z.string().trim().min(1).max(40) }),
    utm: zUtm,
    website: z.string().max(200).optional(),
  }),
  output: z.object({ status: z.literal('pending_confirmation') }),
  handler: async (ctx, input) => {
    const done = { status: 'pending_confirmation' as const };
    // Honeypot: bots fill the hidden field; they get the same answer and nothing happens.
    if (input.website) return done;
    const email = normalizeEmail(input.email);
    if (!email) throw new AppError('validation_failed', { details: { fields: { email: 'validation.email' } } });
    const phone = input.phone ? normalizePhoneFor(input.phone, input.countryCode) : null;
    if (input.phone && !phone) throw new AppError('validation_failed', { details: { fields: { phone: 'validation.phone' } } });
    const { crypto } = ctx.services;
    const now = ctx.services.now();
    const growth = await loadGrowthSettings(ctx.tx);
    const ipHash = consentIpHash(ctx.services, ctx.request.ip);
    const bidx = crypto.blindIndex('email', email);
    const [existing] = await ctx.tx
      .select()
      .from(waitlistEntries)
      .where(and(eq(waitlistEntries.emailBidx, bidx), isNull(waitlistEntries.deletedAt)))
      .for('update');
    const confirm = opaqueToken();
    const unsubscribe = opaqueToken();
    let entryId: string;
    if (existing) {
      // Same answer whatever the state (no enumeration). Pending: a new link at most every 10 minutes.
      if (existing.status !== 'pending' && existing.status !== 'unsubscribed') return done;
      if (existing.status === 'pending' && existing.confirmationSentAt && now.getTime() - existing.confirmationSentAt.getTime() < 10 * 60_000) return done;
      entryId = existing.id;
      await ctx.tx
        .update(waitlistEntries)
        .set({ status: 'pending', confirmTokenHash: confirm.hash, unsubscribeTokenHash: unsubscribe.hash, confirmationSentAt: now, locale: input.locale, unsubscribedAt: null })
        .where(eq(waitlistEntries.id, existing.id));
    } else {
      entryId = newId();
      const seq = await ctx.tx.execute<{ n: number }>(sql`select nextval('waitlist_signup_seq')::bigint as n`);
      const signupSeq = Number(seq.rows[0]!.n);
      let referredById: string | null = null;
      if (input.referralCode) {
        const [ref] = await ctx.tx.select({ id: waitlistEntries.id }).from(waitlistEntries).where(and(eq(waitlistEntries.referralCode, input.referralCode), isNull(waitlistEntries.deletedAt)));
        referredById = ref?.id ?? null;
      }
      let code = referralCode();
      for (let i = 0; i < 5; i++) {
        const [taken] = await ctx.tx.select({ id: waitlistEntries.id }).from(waitlistEntries).where(eq(waitlistEntries.referralCode, code));
        if (!taken) break;
        code = referralCode();
      }
      const utm = Object.fromEntries(Object.entries(input.utm ?? {}).filter(([, v]) => typeof v === 'string' && v.length > 0)) as Record<string, string>;
      await ctx.tx.insert(waitlistEntries).values({
        id: entryId,
        countryCode: input.countryCode,
        locale: input.locale,
        emailCiphertext: crypto.encrypt(email, aadWaitlist('email', entryId)),
        emailBidx: bidx,
        nameCiphertext: crypto.encrypt(input.name, aadWaitlist('name', entryId)),
        phoneCiphertext: phone ? crypto.encrypt(phone, aadWaitlist('phone', entryId)) : null,
        profession: input.profession ?? null,
        clinicName: input.clinicName ?? null,
        signupSeq,
        priorityScore: signupSeq,
        referralCode: code,
        referredById,
        confirmTokenHash: confirm.hash,
        unsubscribeTokenHash: unsubscribe.hash,
        confirmationSentAt: now,
        utm,
        ipHash,
      });
    }
    await recordConsent(ctx.tx, { subjectId: entryId, purpose: 'privacy', granted: true, version: input.consent.version, locale: input.locale, country: input.countryCode, source: 'site', ipHash });
    await recordConsent(ctx.tx, { subjectId: entryId, purpose: 'marketing', granted: input.consent.marketing, version: input.consent.version, locale: input.locale, country: input.countryCode, source: 'site', ipHash });
    const mail = confirmationMail(ctx.services, { locale: input.locale, name: input.name, email, token: confirm.token, unsubscribeToken: unsubscribe.token, bonus: growth.referralBonusPositions });
    ctx.afterCommit(() => ctx.services.mailer.send(mail));
    return done;
  },
});

const zPosition = z.object({ position: z.number().int(), referralCode: z.string(), referralUrl: z.string(), total: z.number().int() });

export const publicWaitlistConfirm = defineAction({
  ...pub,
  id: 'public.waitlist.confirm',
  method: 'POST',
  path: '/public/waitlist/confirm',
  summary: S('Confirmar a vaga na lista de espera', 'Confirm the place on the waitlist', 'Confirmar el lugar en la lista de espera'),
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 600, by: 'ip' },
  input: z.object({ token: z.string().min(20).max(200) }),
  output: zPosition,
  handler: async (ctx, input) => {
    const [e] = await ctx.tx
      .select()
      .from(waitlistEntries)
      .where(and(eq(waitlistEntries.confirmTokenHash, tokenHash(input.token)), isNull(waitlistEntries.deletedAt)))
      .for('update');
    if (!e || e.status === 'unsubscribed' || e.status === 'erased') throw new AppError('token_invalid');
    const now = ctx.services.now();
    let entry = e;
    if (e.status === 'pending') {
      const growth = await loadGrowthSettings(ctx.tx);
      const [updated] = await ctx.tx.update(waitlistEntries).set({ status: 'confirmed', confirmedAt: now }).where(eq(waitlistEntries.id, e.id)).returning();
      entry = updated!;
      if (e.referredById) {
        // The referrer moves up only for confirmed referrals.
        await ctx.tx
          .update(waitlistEntries)
          .set({ referralsCount: sql`${waitlistEntries.referralsCount} + 1`, priorityScore: sql`${waitlistEntries.priorityScore} - ${growth.referralBonusPositions}::bigint` })
          .where(and(eq(waitlistEntries.id, e.referredById), sql`${waitlistEntries.status} in ('confirmed', 'invited')`));
      }
      await leadFromWaitlist(ctx, entry);
    }
    const pos = await positionOf(ctx.tx, entry);
    return { position: pos.position, referralCode: entry.referralCode, referralUrl: referralUrl(ctx.services, entry.locale, entry.referralCode), total: pos.total };
  },
});

export const publicWaitlistStatus = defineAction({
  ...pub,
  id: 'public.waitlist.status',
  method: 'GET',
  path: '/public/waitlist/status',
  summary: S('Posição na lista de espera por código de indicação', 'Waitlist position by referral code', 'Posición en la lista de espera por código de referido'),
  rateLimit: { max: 60, windowSeconds: 60, by: 'ip' },
  input: z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,16}$/) }),
  output: z.object({ position: z.number().int(), referrals: z.number().int(), total: z.number().int() }),
  handler: async (ctx, input) => {
    const [e] = await ctx.tx
      .select()
      .from(waitlistEntries)
      .where(and(eq(waitlistEntries.referralCode, input.code), isNull(waitlistEntries.deletedAt), sql`${waitlistEntries.status} in ('confirmed', 'invited')`));
    if (!e) throw new AppError('not_found', { details: { resource: 'waitlist_entry' } });
    const pos = await positionOf(ctx.tx, e);
    return { position: pos.position, referrals: e.referralsCount, total: pos.total };
  },
});

export const publicWaitlistUnsubscribe = defineAction({
  ...pub,
  id: 'public.waitlist.unsubscribe',
  method: 'POST',
  path: '/public/waitlist/unsubscribe',
  summary: S('Sair da lista de espera (consentimento retirado, dados apagados)', 'Leave the waitlist (consent withdrawn, data erased)', 'Salir de la lista de espera (consentimiento retirado, datos borrados)'),
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 600, by: 'ip' },
  input: z.object({ token: z.string().min(20).max(200) }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [e] = await ctx.tx.select().from(waitlistEntries).where(eq(waitlistEntries.unsubscribeTokenHash, tokenHash(input.token))).for('update');
    if (!e) throw new AppError('token_invalid');
    if (e.status === 'erased') return OK;
    const growth = await loadGrowthSettings(ctx.tx);
    const ipHash = consentIpHash(ctx.services, ctx.request.ip);
    for (const purpose of ['privacy', 'marketing'] as const) {
      await recordConsent(ctx.tx, { subjectId: e.id, purpose, granted: false, version: growth.consentVersion, locale: e.locale, country: e.countryCode, source: 'email_link', ipHash });
    }
    // Withdrawn consent: the entry and its lead lose their personal data (the counts stay).
    await ctx.tx.update(waitlistEntries).set({ status: 'unsubscribed', unsubscribedAt: ctx.services.now() }).where(eq(waitlistEntries.id, e.id));
    await eraseEntry(ctx.tx, e.id, 'unsubscribed by the person', ctx.services.now());
    if (e.leadId) await eraseLeadContact(ctx, e.leadId);
    return OK;
  },
});

async function eraseLeadContact(ctx: ActionContext, leadId: string) {
  await ctx.tx.execute(sql`
    update leads set name_ciphertext = ${ctx.services.crypto.encrypt('—', `leads.name:${leadId}`)}, email_ciphertext = null, email_bidx = null,
      phone_ciphertext = null, phone_bidx = null,
      stage = case when stage in ('won') then stage else 'lost' end,
      lost_reason = case when stage in ('won') then lost_reason else 'other' end,
      lost_note = case when stage in ('won') then lost_note else 'consent withdrawn' end,
      lost_at = case when stage in ('won', 'lost') then lost_at else now() end
    where id = ${leadId}`);
}

export const publicAnalytics = defineAction({
  ...pub,
  id: 'public.analytics.collect',
  method: 'POST',
  path: '/public/analytics',
  summary: S('Eventos anônimos da página de pré-lançamento (sem cookies)', 'Anonymous pre-launch page events (no cookies)', 'Eventos anónimos de la página de prelanzamiento (sin cookies)'),
  successStatus: 204,
  rateLimit: { max: 120, windowSeconds: 60, by: 'ip' },
  input: z.object({
    events: z
      .array(
        z.object({
          type: z.enum(SITE_EVENT_TYPES),
          path: z.string().min(1).max(500),
          country: z.string().max(2).nullable().optional(),
          locale: z.string().max(8).nullable().optional(),
          referrer: z.string().max(1000).nullable().optional(),
          utm: z.object({ source: z.string().max(100).optional(), medium: z.string().max(100).optional(), campaign: z.string().max(100).optional() }).optional(),
          sessionId: z.string().min(8).max(64),
        }),
      )
      .min(1)
      .max(20),
  }),
  output: z.object({}).optional(),
  handler: async (ctx, input) => {
    await ingestEvents(
      ctx.tx,
      input.events.map((e) => ({ ...e, country: e.country?.toUpperCase() ?? null, locale: e.locale ?? null })),
      { ip: ctx.request.ip, userAgent: ctx.request.userAgent, now: ctx.services.now() },
    );
    return undefined;
  },
});

// ── The Founder's Pré-lançamento ──────────────────────────────────────────────────
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'growth'] };

const zVersion = z.object({
  id: zId(),
  version: z.number().int(),
  status: z.enum(['draft', 'published', 'archived']),
  content: zSiteContentInput,
  launchAt: zIso().nullable(),
  note: z.string().nullable(),
  publishedAt: zIso().nullable(),
  updatedAt: zIso(),
});

const versionOut = (r: typeof siteContents.$inferSelect): z.input<typeof zVersion> => ({
  id: r.id,
  version: r.version,
  status: r.status,
  content: zSiteContentInput.parse(r.content),
  launchAt: isoOrNull(r.launchAt),
  note: r.note,
  publishedAt: isoOrNull(r.publishedAt),
  updatedAt: iso(r.updatedAt),
});

const zContentParams = { countryCode: zCountryCode(), locale: zLocale };

export const founderSiteContent = defineAction({
  ...platform,
  id: 'platform.site.content_get',
  method: 'GET',
  path: '/founder/site/{countryCode}/{locale}',
  summary: S('Conteúdo da página de pré-lançamento (rascunho, publicado e histórico)', 'Pre-launch page content (draft, published and history)', 'Contenido de la página de prelanzamiento (borrador, publicado e historial)'),
  permission: 'platform.site.read',
  audit: 'none',
  ai: 'read',
  input: z.object(zContentParams),
  output: z.object({
    countryCode: z.string(),
    locale: zLocale,
    draft: zVersion.nullable(),
    published: zVersion.nullable(),
    history: z.array(zVersion.pick({ id: true, version: true, status: true, publishedAt: true, updatedAt: true, note: true })),
    defaults: zSiteContentInput,
    settings: zGrowthSettings,
    siteUrl: z.string(),
  }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(siteContents)
      .where(and(eq(siteContents.countryCode, input.countryCode), eq(siteContents.locale, input.locale), isNull(siteContents.deletedAt)))
      .orderBy(desc(siteContents.version))
      .limit(50);
    const draft = rows.find((r) => r.status === 'draft') ?? null;
    const published = rows.find((r) => r.status === 'published') ?? null;
    return {
      countryCode: input.countryCode,
      locale: input.locale,
      draft: draft ? versionOut(draft) : null,
      published: published ? versionOut(published) : null,
      history: rows.map((r) => ({ id: r.id, version: r.version, status: r.status, publishedAt: isoOrNull(r.publishedAt), updatedAt: iso(r.updatedAt), note: r.note })),
      defaults: defaultSiteContent(input.locale),
      settings: await loadGrowthSettings(ctx.tx),
      siteUrl: `${siteUrl(ctx.services)}/${input.locale.toLowerCase()}`,
    };
  },
});

export const founderSaveDraft = defineAction({
  ...platform,
  id: 'platform.site.content_save',
  method: 'PUT',
  path: '/founder/site/{countryCode}/{locale}/draft',
  summary: S('Salvar o rascunho da página de pré-lançamento', 'Save the pre-launch page draft', 'Guardar el borrador de la página de prelanzamiento'),
  permission: 'platform.site.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ ...zContentParams, content: zSiteContentInput, launchAt: zIso().nullable().optional(), note: z.string().trim().max(500).nullable().optional() }),
  output: zVersion,
  handler: async (ctx, input) => {
    const draft = await latestDraft(ctx.tx, input.countryCode, input.locale);
    let row: typeof siteContents.$inferSelect;
    if (draft) {
      const [u] = await ctx.tx
        .update(siteContents)
        .set({ content: input.content, launchAt: input.launchAt ? new Date(input.launchAt) : null, note: input.note ?? draft.note })
        .where(eq(siteContents.id, draft.id))
        .returning();
      row = u!;
    } else {
      const [i] = await ctx.tx
        .insert(siteContents)
        .values({
          id: newId(),
          countryCode: input.countryCode,
          locale: input.locale,
          version: await nextContentVersion(ctx.tx, input.countryCode, input.locale),
          content: input.content,
          launchAt: input.launchAt ? new Date(input.launchAt) : null,
          note: input.note ?? null,
        })
        .returning();
      row = i!;
    }
    const out = versionOut(row);
    await ctx.audit({ action: 'platform.site.content_save', targetType: 'site_content', targetId: row.id, after: { countryCode: input.countryCode, locale: input.locale, version: row.version } });
    return out;
  },
});

export const founderPublish = defineAction({
  ...platform,
  id: 'platform.site.content_publish',
  method: 'POST',
  path: '/founder/site/{countryCode}/{locale}/publish',
  summary: S('Publicar o rascunho da página de pré-lançamento', 'Publish the pre-launch page draft', 'Publicar el borrador de la página de prelanzamiento'),
  permission: 'platform.site.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ...zContentParams, versionId: zId().optional() }),
  output: zVersion,
  handler: async (ctx, input) => {
    const [target] = input.versionId
      ? await ctx.tx.select().from(siteContents).where(and(eq(siteContents.id, input.versionId), eq(siteContents.countryCode, input.countryCode), eq(siteContents.locale, input.locale), isNull(siteContents.deletedAt)))
      : [await latestDraft(ctx.tx, input.countryCode, input.locale)];
    if (!target) throw new AppError('not_found', { details: { resource: 'site_content' } });
    if (target.status === 'published') return versionOut(target);
    const now = ctx.services.now();
    const previous = await ctx.tx
      .update(siteContents)
      .set({ status: 'archived' })
      .where(and(eq(siteContents.countryCode, input.countryCode), eq(siteContents.locale, input.locale), eq(siteContents.status, 'published')))
      .returning({ id: siteContents.id, version: siteContents.version });
    // An archived version republished becomes a new version (published versions are never edited).
    let row: typeof siteContents.$inferSelect;
    if (target.status === 'archived') {
      const [i] = await ctx.tx
        .insert(siteContents)
        .values({ id: newId(), countryCode: target.countryCode, locale: target.locale, version: await nextContentVersion(ctx.tx, target.countryCode, target.locale), content: target.content, launchAt: target.launchAt, note: `republished v${target.version}`, status: 'published', publishedAt: now, publishedBy: ctx.actor?.userId ?? null })
        .returning();
      row = i!;
    } else {
      const [u] = await ctx.tx.update(siteContents).set({ status: 'published', publishedAt: now, publishedBy: ctx.actor?.userId ?? null }).where(eq(siteContents.id, target.id)).returning();
      row = u!;
    }
    await ctx.audit({ action: 'platform.site.content_publish', targetType: 'site_content', targetId: row.id, before: { published: previous.map((p) => p.version) }, after: { version: row.version } });
    return versionOut(row);
  },
});

export const founderGrowthSettings = defineAction({
  ...platform,
  id: 'platform.site.settings_update',
  method: 'PUT',
  path: '/founder/site/settings',
  summary: S('Regras da lista de espera (bônus por indicação, lembretes, limpeza, versão do consentimento)', 'Waitlist rules (referral bonus, reminders, purge, consent version)', 'Reglas de la lista de espera (bono por referido, recordatorios, limpieza, versión del consentimiento)'),
  permission: 'platform.site.manage',
  audit: 'mutation',
  ai: 'propose',
  input: zGrowthSettings,
  output: zGrowthSettings,
  handler: async (ctx, input) => {
    const before = await loadGrowthSettings(ctx.tx);
    const [row] = await ctx.tx.select({ id: settings.id }).from(settings).where(and(eq(settings.scopeType, 'platform'), eq(settings.key, GROWTH_SETTINGS_KEY), isNull(settings.deletedAt)));
    if (row) await ctx.tx.update(settings).set({ value: input }).where(eq(settings.id, row.id));
    else await ctx.tx.insert(settings).values({ id: newId(), scopeType: 'platform', key: GROWTH_SETTINGS_KEY, value: input });
    if (before.referralBonusPositions !== input.referralBonusPositions) await rescoreAll(ctx.tx, input.referralBonusPositions);
    await ctx.audit({ action: 'platform.site.settings_update', targetType: 'settings', targetId: GROWTH_SETTINGS_KEY, before, after: input });
    return input;
  },
});

// ── Waitlist management ───────────────────────────────────────────────────────────
const zEntry = z.object({
  id: zId(),
  countryCode: z.string(),
  locale: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  profession: z.string().nullable(),
  clinicName: z.string().nullable(),
  status: z.string(),
  referralCode: z.string(),
  referrals: z.number().int(),
  marketingConsent: z.boolean(),
  utmSource: z.string().nullable(),
  leadId: zId().nullable(),
  createdAt: zIso(),
  confirmedAt: zIso().nullable(),
});

async function entryOut(ctx: ActionContext, e: typeof waitlistEntries.$inferSelect & { marketing?: boolean | null }) {
  const dec = (c: string | null, col: 'email' | 'name' | 'phone') => (c ? ctx.services.crypto.decrypt(c, aadWaitlist(col, e.id)) : Promise.resolve(null));
  return {
    id: e.id,
    countryCode: e.countryCode,
    locale: e.locale,
    name: await dec(e.nameCiphertext, 'name'),
    email: await dec(e.emailCiphertext, 'email'),
    phone: await dec(e.phoneCiphertext, 'phone'),
    profession: e.profession,
    clinicName: e.clinicName,
    status: e.status,
    referralCode: e.referralCode,
    referrals: e.referralsCount,
    marketingConsent: e.marketing === true,
    utmSource: e.utm.source ?? null,
    leadId: e.leadId,
    createdAt: iso(e.createdAt),
    confirmedAt: isoOrNull(e.confirmedAt),
  };
}

const marketingSql = sql<boolean | null>`(select c.granted from consent_records c where c.subject_type = 'waitlist_entry' and c.subject_id = ${waitlistEntries.id} and c.purpose = 'marketing' order by c.occurred_at desc limit 1)`;

const zWaitlistFilters = {
  countryCode: zCountryCode().optional(),
  status: z.enum(['pending', 'confirmed', 'invited', 'converted', 'unsubscribed', 'erased']).optional(),
  email: z.string().max(254).optional(),
};

function waitlistWhere(ctx: ActionContext, input: { countryCode?: string; status?: string; email?: string }) {
  const email = input.email ? normalizeEmail(input.email) : null;
  return and(
    input.status === 'erased' ? undefined : isNull(waitlistEntries.deletedAt),
    input.countryCode ? eq(waitlistEntries.countryCode, input.countryCode) : undefined,
    input.status ? eq(waitlistEntries.status, input.status as 'pending') : undefined,
    input.email ? (email ? eq(waitlistEntries.emailBidx, ctx.services.crypto.blindIndex('email', email)) : sql`false`) : undefined,
  );
}

export const founderWaitlist = defineAction({
  ...platform,
  id: 'platform.waitlist.list',
  method: 'GET',
  path: '/founder/waitlist',
  summary: S('Lista de espera', 'The waitlist', 'La lista de espera'),
  permission: 'platform.site.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ ...zPageInput, ...zWaitlistFilters }),
  output: pageOutput(zEntry).extend({ totals: z.record(z.string(), z.number().int()) }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ e: waitlistEntries, marketing: marketingSql })
      .from(waitlistEntries)
      .where(and(waitlistWhere(ctx, input), cursor ? sql`(${waitlistEntries.createdAt}, ${waitlistEntries.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
      .orderBy(desc(waitlistEntries.createdAt), desc(waitlistEntries.id))
      .limit(limit + 1);
    const totals = await ctx.tx.execute<{ status: string; n: number }>(sql`
      select status, count(*)::int as n from waitlist_entries
      where true ${input.countryCode ? sql`and country_code = ${input.countryCode}` : sql``} group by status`);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await Promise.all(page.map(({ e, marketing }) => entryOut(ctx, { ...e, marketing }))),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.e.createdAt), last.e.id]) : null,
      totals: Object.fromEntries(totals.rows.map((r) => [r.status, Number(r.n)])),
    };
  },
});

const csvCell = (v: string | number | boolean | null) => {
  const s = v === null ? '' : String(v);
  // Formula-injection safe: cells starting with = + - @ are quoted with a leading apostrophe.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const founderWaitlistExport = defineAction({
  ...platform,
  id: 'platform.waitlist.export',
  method: 'POST',
  path: '/founder/waitlist/export',
  summary: S('Exportar a lista de espera (CSV)', 'Export the waitlist (CSV)', 'Exportar la lista de espera (CSV)'),
  permission: 'platform.waitlist.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ ...zWaitlistFilters, reason: zReason() }),
  output: z.object({ filename: z.string(), csv: z.string(), rows: z.number().int() }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select({ e: waitlistEntries, marketing: marketingSql })
      .from(waitlistEntries)
      .where(waitlistWhere(ctx, input))
      .orderBy(waitlistEntries.createdAt)
      .limit(100_000);
    const header = ['created_at', 'confirmed_at', 'status', 'country', 'locale', 'name', 'email', 'phone', 'profession', 'clinic', 'referrals', 'marketing_consent', 'utm_source'];
    const lines = [header.join(',')];
    for (const { e, marketing } of rows) {
      const o = await entryOut(ctx, { ...e, marketing });
      lines.push([o.createdAt, o.confirmedAt, o.status, o.countryCode, o.locale, o.name, o.email, o.phone, o.profession, o.clinicName, o.referrals, o.marketingConsent, o.utmSource].map(csvCell).join(','));
    }
    await ctx.audit({ action: 'platform.waitlist.export', targetType: 'waitlist', reason: input.reason, metadata: { rows: rows.length, filters: { countryCode: input.countryCode ?? null, status: input.status ?? null } } });
    return { filename: `lista-de-espera-${iso(ctx.services.now()).slice(0, 10)}.csv`, csv: lines.join('\n'), rows: rows.length };
  },
});

export const founderWaitlistErase = defineAction({
  ...platform,
  id: 'platform.waitlist.erase',
  method: 'POST',
  path: '/founder/waitlist/{entryId}/erase',
  summary: S('Apagar os dados pessoais de uma inscrição (pedido do titular)', 'Erase an entry’s personal data (data subject request)', 'Borrar los datos personales de una inscripción (solicitud del titular)'),
  permission: 'platform.waitlist.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ entryId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [e] = await ctx.tx.select().from(waitlistEntries).where(eq(waitlistEntries.id, input.entryId)).for('update');
    if (!e) throw new AppError('not_found', { details: { resource: 'waitlist_entry' } });
    const growth = await loadGrowthSettings(ctx.tx);
    for (const purpose of ['privacy', 'marketing'] as const) {
      await recordConsent(ctx.tx, { subjectId: e.id, purpose, granted: false, version: growth.consentVersion, locale: e.locale, country: e.countryCode, source: 'founder', ipHash: null });
    }
    await eraseEntry(ctx.tx, e.id, `erasure request: ${input.reason}`, ctx.services.now());
    if (e.leadId) await eraseLeadContact(ctx, e.leadId);
    await ctx.audit({ action: 'platform.waitlist.erase', targetType: 'waitlist_entry', targetId: e.id, reason: input.reason });
    return OK;
  },
});

export const founderWaitlistInvite = defineAction({
  ...platform,
  id: 'platform.waitlist.invite',
  method: 'POST',
  path: '/founder/waitlist/{entryId}/invite',
  summary: S('Convidar uma inscrição para assinar (cria ou atualiza o lead)', 'Invite an entry to subscribe (creates or updates the lead)', 'Invitar una inscripción a suscribirse (crea o actualiza el lead)'),
  permission: 'platform.waitlist.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ entryId: zId() }),
  output: z.object({ leadId: zId(), status: z.string() }),
  handler: async (ctx, input) => {
    const [e] = await ctx.tx.select().from(waitlistEntries).where(and(eq(waitlistEntries.id, input.entryId), isNull(waitlistEntries.deletedAt))).for('update');
    if (!e) throw new AppError('not_found', { details: { resource: 'waitlist_entry' } });
    if (e.status !== 'confirmed' && e.status !== 'invited') throw new AppError('invalid_state', { details: { status: e.status } });
    const leadId = await leadFromWaitlist(ctx, e);
    await ctx.tx.update(waitlistEntries).set({ status: 'invited', invitedAt: ctx.services.now() }).where(eq(waitlistEntries.id, e.id));
    const email = e.emailCiphertext ? await ctx.services.crypto.decrypt(e.emailCiphertext, aadWaitlist('email', e.id)) : null;
    const name = e.nameCiphertext ? await ctx.services.crypto.decrypt(e.nameCiphertext, aadWaitlist('name', e.id)) : '';
    if (email) {
      const unsubscribe = opaqueToken();
      await ctx.tx.update(waitlistEntries).set({ unsubscribeTokenHash: unsubscribe.hash }).where(eq(waitlistEntries.id, e.id));
      const [lead] = await ctx.tx.execute<{ name: string | null }>(sql`select u.display_name as name from leads l left join users u on u.id = l.owner_user_id where l.id = ${leadId}`).then((r) => r.rows);
      const base = `${siteUrl(ctx.services)}/${e.locale.toLowerCase()}`;
      const mail = {
        to: email,
        kind: 'waitlist' as const,
        subject: t(e.locale, 'growth.mail.invite.subject' as never),
        text: t(e.locale, 'growth.mail.invite.body' as never, { name, agent: lead?.name ?? t(e.locale, 'growth.mail.invite.team' as never), link: `${base}/assinar?ref=${e.referralCode}`, unsubscribe: `${base}/sair?token=${unsubscribe.token}` }),
      };
      ctx.afterCommit(() => ctx.services.mailer.send(mail));
    }
    await ctx.audit({ action: 'platform.waitlist.invite', targetType: 'waitlist_entry', targetId: e.id, after: { leadId } });
    return { leadId, status: 'invited' };
  },
});

// ── Analytics dashboard ───────────────────────────────────────────────────────────
export const founderSiteAnalytics = defineAction({
  ...platform,
  id: 'platform.site.analytics',
  method: 'GET',
  path: '/founder/site/analytics',
  summary: S('Métricas da página de pré-lançamento e da lista de espera', 'Pre-launch page and waitlist metrics', 'Métricas de la página de prelanzamiento y de la lista de espera'),
  permission: 'platform.site.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ days: z.coerce.number().int().min(1).max(365).default(30), countryCode: zCountryCode().optional() }),
  output: z.object({
    totals: z.object({ pageviews: z.number().int(), visitors: z.number().int(), ctaClicks: z.number().int(), formStarts: z.number().int(), formSubmits: z.number().int(), signups: z.number().int(), confirmed: z.number().int(), conversionBp: z.number().int().nullable() }),
    daily: z.array(z.object({ day: z.string(), pageviews: z.number().int(), visitors: z.number().int(), formSubmits: z.number().int(), confirmed: z.number().int() })),
    byCountry: z.array(z.object({ countryCode: z.string(), pageviews: z.number().int(), formSubmits: z.number().int(), confirmed: z.number().int() })),
    bySource: z.array(z.object({ source: z.string(), campaign: z.string(), pageviews: z.number().int(), formSubmits: z.number().int() })),
  }),
  handler: async (ctx, input) => {
    const from = new Date(ctx.services.now().getTime() - input.days * 86_400_000).toISOString().slice(0, 10);
    const cc = input.countryCode ?? null;
    const m = await ctx.tx.execute<{ day: string; country_code: string; utm_source: string; utm_campaign: string; pageviews: number; visitors: number; cta_clicks: number; form_starts: number; form_submits: number }>(sql`
      select day::text, country_code, utm_source, utm_campaign, pageviews, visitors, cta_clicks, form_starts, form_submits
      from site_metrics_daily where day >= ${from}::date ${cc ? sql`and country_code = ${cc}` : sql``}`);
    const w = await ctx.tx.execute<{ day: string; country_code: string; signups: number; confirmed: number }>(sql`
      select (created_at at time zone 'UTC')::date::text as day, country_code,
        count(*)::int as signups, count(*) filter (where confirmed_at is not null)::int as confirmed
      from waitlist_entries where created_at >= ${from}::date ${cc ? sql`and country_code = ${cc}` : sql``}
      group by 1, 2`);
    const sum = (k: 'pageviews' | 'visitors' | 'cta_clicks' | 'form_starts' | 'form_submits') => m.rows.reduce((n, r) => n + Number(r[k]), 0);
    const signups = w.rows.reduce((n, r) => n + Number(r.signups), 0);
    const confirmed = w.rows.reduce((n, r) => n + Number(r.confirmed), 0);
    const pageviews = sum('pageviews');
    const days = new Map<string, { day: string; pageviews: number; visitors: number; formSubmits: number; confirmed: number }>();
    const day = (d: string) => days.get(d) ?? days.set(d, { day: d, pageviews: 0, visitors: 0, formSubmits: 0, confirmed: 0 }).get(d)!;
    for (const r of m.rows) {
      const d = day(r.day);
      d.pageviews += Number(r.pageviews);
      d.visitors += Number(r.visitors);
      d.formSubmits += Number(r.form_submits);
    }
    for (const r of w.rows) day(r.day).confirmed += Number(r.confirmed);
    const countries = new Map<string, { countryCode: string; pageviews: number; formSubmits: number; confirmed: number }>();
    const country = (c: string) => countries.get(c) ?? countries.set(c, { countryCode: c, pageviews: 0, formSubmits: 0, confirmed: 0 }).get(c)!;
    for (const r of m.rows) {
      const c = country(r.country_code || '—');
      c.pageviews += Number(r.pageviews);
      c.formSubmits += Number(r.form_submits);
    }
    for (const r of w.rows) country(r.country_code).confirmed += Number(r.confirmed);
    const sources = new Map<string, { source: string; campaign: string; pageviews: number; formSubmits: number }>();
    for (const r of m.rows) {
      const k = `${r.utm_source}|${r.utm_campaign}`;
      const s = sources.get(k) ?? sources.set(k, { source: r.utm_source || '(direto)', campaign: r.utm_campaign, pageviews: 0, formSubmits: 0 }).get(k)!;
      s.pageviews += Number(r.pageviews);
      s.formSubmits += Number(r.form_submits);
    }
    return {
      totals: { pageviews, visitors: sum('visitors'), ctaClicks: sum('cta_clicks'), formStarts: sum('form_starts'), formSubmits: sum('form_submits'), signups, confirmed, conversionBp: pageviews > 0 ? Math.round((confirmed * 10_000) / pageviews) : null },
      daily: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
      byCountry: [...countries.values()].sort((a, b) => b.pageviews - a.pageviews),
      bySource: [...sources.values()].sort((a, b) => b.pageviews - a.pageviews).slice(0, 20),
    };
  },
});

export const growthSiteActions = [
  publicSite,
  publicWaitlistJoin,
  publicWaitlistConfirm,
  publicWaitlistStatus,
  publicWaitlistUnsubscribe,
  publicAnalytics,
  founderSiteContent,
  founderSaveDraft,
  founderPublish,
  founderGrowthSettings,
  founderWaitlist,
  founderWaitlistExport,
  founderWaitlistErase,
  founderWaitlistInvite,
  founderSiteAnalytics,
];

export type { SiteLocale };
