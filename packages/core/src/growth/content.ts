import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { settings, siteContents, type Tx } from '@af/db';
import { L, localizedText, type LocalizedText } from '../i18n/index';

/**
 * Pre-launch site content per country and language (screen 14), edited by the Founder. A country and
 * language without a published version falls back to the country's default language, then to the
 * built-in default below (catalog texts — no commercial terms: offers are always the Founder's).
 */
export const SITE_LOCALES = ['pt-BR', 'en', 'es'] as const;
export type SiteLocale = (typeof SITE_LOCALES)[number];

const zText = (max: number) => z.string().trim().min(1).max(max);
const zUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https:\/\//.test(v) || /^\/[\w\-/.]*$/.test(v), 'validation.url');

/** What the Founder edits (the countdown's count, the referral bonus and the plans are computed). */
export const zSiteContentInput = z.object({
  hero: z.object({
    title: zText(120),
    emphasis: z.string().trim().max(60).default(''),
    subtitle: zText(400),
    ctaLabel: zText(60),
    filmUrl: zUrl.nullable().default(null),
    filmDuration: z.string().trim().regex(/^\d{1,2}:\d{2}$/).nullable().default(null),
  }),
  features: z.array(z.object({ icon: z.string().regex(/^[A-Z][A-Za-z]{1,40}$/), title: zText(60), body: zText(200) })).max(12),
  audiences: z.array(zText(40)).max(12),
  videos: z.array(z.object({ title: zText(80), posterUrl: zUrl.nullable().default(null), url: zUrl.nullable().default(null) })).max(6),
  referral: z.object({ title: zText(80), body: zText(240) }),
  founderOffer: z.string().trim().max(200).nullable().default(null),
  legal: z.object({ privacyUrl: zUrl, termsUrl: zUrl }),
});
export type SiteContentInput = z.output<typeof zSiteContentInput>;

const t = (text: LocalizedText, locale: SiteLocale) => localizedText(text, locale);

const FEATURES: { icon: string; title: LocalizedText; body: LocalizedText }[] = [
  { icon: 'Cube', title: L('Anatomia 3D + AR', '3D anatomy + AR', 'Anatomía 3D + AR'), body: L('camadas sobre o rosto real do paciente', 'layers over the patient’s real face', 'capas sobre el rostro real del paciente') },
  { icon: 'ScanSmiley', title: L('Face AI', 'Face AI', 'Face AI'), body: L('proporções, assimetrias e propostas', 'proportions, asymmetries and proposals', 'proporciones, asimetrías y propuestas') },
  { icon: 'IdentificationCard', title: L('Beauty Passport', 'Beauty Passport', 'Beauty Passport'), body: L('histórico, produtos e lotes', 'history, products and lots', 'historial, productos y lotes') },
  { icon: 'Heartbeat', title: L('Care AI', 'Care AI', 'Care AI'), body: L('acompanhamento do dia 0 ao 5', 'follow-up from day 0 to 5', 'seguimiento del día 0 al 5') },
  { icon: 'ChatCircle', title: L('Secretary AI', 'Secretary AI', 'Secretary AI'), body: L('WhatsApp com sugestões', 'WhatsApp with suggestions', 'WhatsApp con sugerencias') },
  { icon: 'Wallet', title: L('Finance AI', 'Finance AI', 'Finance AI'), body: L('custo, margem e preço certo', 'cost, margin and the right price', 'costo, margen y precio correcto') },
];

const AUDIENCES: LocalizedText[] = [
  L('Cirurgiões-dentistas', 'Dentists', 'Odontólogos'),
  L('Médicos', 'Physicians', 'Médicos'),
  L('Biomédicos', 'Biomedical scientists', 'Biomédicos'),
  L('Farmacêuticos', 'Pharmacists', 'Farmacéuticos'),
  L('Enfermeiros', 'Nurses', 'Enfermeros'),
  L('Cursos de HOF', 'Facial aesthetics courses', 'Cursos de estética facial'),
];

const VIDEOS: LocalizedText[] = [
  L('Estúdio 3D em 60 s', '3D Studio in 60 s', 'Estudio 3D en 60 s'),
  L('Do escaneamento ao Beauty Plan', 'From the scan to the Beauty Plan', 'Del escaneo al Beauty Plan'),
  L('AR ao vivo na consulta', 'Live AR in the appointment', 'AR en vivo en la consulta'),
];

/** The built-in content of a language (used until the Founder publishes one). */
export function defaultSiteContent(locale: SiteLocale): SiteContentInput {
  const prefix = `/${locale.toLowerCase()}`;
  return {
    hero: {
      title: t(L('O rosto, em todas as camadas.', 'The face, in every layer.', 'El rostro, en todas las capas.'), locale),
      emphasis: t(L('todas', 'every', 'todas'), locale),
      subtitle: t(
        L(
          'Anatomia 3D do próprio paciente, inteligência artificial e a gestão completa da clínica — numa única plataforma feita para a estética facial.',
          'The patient’s own 3D anatomy, artificial intelligence and complete clinic management — in one platform built for facial aesthetics.',
          'Anatomía 3D del propio paciente, inteligencia artificial y la gestión completa de la clínica — en una única plataforma hecha para la estética facial.',
        ),
        locale,
      ),
      ctaLabel: t(L('Entrar na lista de espera', 'Join the waitlist', 'Unirse a la lista de espera'), locale),
      filmUrl: null,
      filmDuration: null,
    },
    features: FEATURES.map((f) => ({ icon: f.icon, title: t(f.title, locale), body: t(f.body, locale) })),
    audiences: AUDIENCES.map((a) => t(a, locale)),
    videos: VIDEOS.map((v) => ({ title: t(v, locale), posterUrl: null, url: null })),
    referral: {
      title: t(L('Indique colegas e suba na fila', 'Invite colleagues and move up the line', 'Invite a colegas y suba en la fila'), locale),
      body: t(L('+{n} posições por indicação confirmada', '+{n} places for each confirmed referral', '+{n} posiciones por cada referido confirmado'), locale),
    },
    founderOffer: null,
    legal: { privacyUrl: `${prefix}/privacidade`, termsUrl: `${prefix}/termos` },
  };
}

// ── Waitlist settings (the Founder's; platform settings row) ──────────────────────
export const zGrowthSettings = z.object({
  referralBonusPositions: z.number().int().min(0).max(1000).default(3),
  confirmReminderHours: z.number().int().min(1).max(24 * 14).default(48),
  maxReminders: z.number().int().min(0).max(5).default(1),
  purgeUnconfirmedDays: z.number().int().min(1).max(365).default(30),
  consentVersion: z.string().trim().min(1).max(40).default('2026-11'),
});
export type GrowthSettings = z.output<typeof zGrowthSettings>;
export const GROWTH_SETTINGS_KEY = 'growth.waitlist';

export async function loadGrowthSettings(tx: Tx): Promise<GrowthSettings> {
  const [row] = await tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.scopeType, 'platform'), eq(settings.key, GROWTH_SETTINGS_KEY), isNull(settings.deletedAt)));
  return zGrowthSettings.parse(row?.value ?? {});
}

/** Published content of a country+language with its fallbacks; `null` source = built-in default. */
export async function publishedContent(
  tx: Tx,
  country: string,
  locale: SiteLocale,
  defaultLocale: SiteLocale,
): Promise<{ content: SiteContentInput; launchAt: Date | null; locale: SiteLocale; versionId: string | null }> {
  const rows = await tx
    .select()
    .from(siteContents)
    .where(and(eq(siteContents.countryCode, country), eq(siteContents.status, 'published'), isNull(siteContents.deletedAt)));
  const pick = rows.find((r) => r.locale === locale) ?? rows.find((r) => r.locale === defaultLocale);
  if (pick) {
    const parsed = zSiteContentInput.safeParse(pick.content);
    if (parsed.success) return { content: parsed.data, launchAt: pick.launchAt, locale: pick.locale, versionId: pick.id };
  }
  return { content: defaultSiteContent(locale), launchAt: null, locale, versionId: null };
}

export async function nextContentVersion(tx: Tx, country: string, locale: SiteLocale): Promise<number> {
  const [r] = await tx
    .select({ v: sql<number>`coalesce(max(${siteContents.version}), 0)::int` })
    .from(siteContents)
    .where(and(eq(siteContents.countryCode, country), eq(siteContents.locale, locale)));
  return Number(r?.v ?? 0) + 1;
}

export async function latestDraft(tx: Tx, country: string, locale: SiteLocale) {
  const [row] = await tx
    .select()
    .from(siteContents)
    .where(and(eq(siteContents.countryCode, country), eq(siteContents.locale, locale), eq(siteContents.status, 'draft'), isNull(siteContents.deletedAt)))
    .orderBy(desc(siteContents.version))
    .limit(1);
  return row ?? null;
}
