import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { can } from '@/lib/permissions';
import {
  PrelaunchView,
  type PrelaunchParams,
  type PrelaunchTab,
  type SiteLocaleCode,
  type WaitlistStatus,
} from './PrelaunchView';

const TABS: readonly PrelaunchTab[] = ['conteudo', 'lista', 'metricas'];
const LOCALES: readonly SiteLocaleCode[] = ['pt-BR', 'en', 'es'];
const STATUSES: readonly WaitlistStatus[] = [
  'pending',
  'confirmed',
  'invited',
  'converted',
  'unsubscribed',
  'erased',
];
const DAYS = [7, 30, 90] as const;

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export function prelaunchParamsOf(sp: SP): PrelaunchParams {
  const tab = one(sp.aba);
  const country = one(sp.pais).toUpperCase();
  const locale = one(sp.idioma);
  const status = one(sp.estado);
  const days = Number(one(sp.dias));
  return {
    tab: (TABS as readonly string[]).includes(tab) ? (tab as PrelaunchTab) : 'conteudo',
    country: /^[A-Z]{2}$/.test(country) ? country : 'BR',
    countryFilter: /^[A-Z]{2}$/.test(country) ? country : null,
    locale: (LOCALES as readonly string[]).includes(locale) ? (locale as SiteLocaleCode) : 'pt-BR',
    status: (STATUSES as readonly string[]).includes(status) ? (status as WaitlistStatus) : null,
    days: (DAYS as readonly number[]).includes(days) ? days : 30,
  };
}

/**
 * /founder/pre-lancamento: the pre-launch page per country and language (draft, publish, preview),
 * the waitlist and first-party metrics. Only the active tab's data is loaded (the waitlist read is audited).
 */
export async function PrelaunchScreen({ params }: { params: PrelaunchParams }) {
  const t = await getT();
  const session = await requireSession();
  const api = await serverApi();
  const [content, countries] = await Promise.all([
    params.tab === 'conteudo'
      ? load(
          api.GET('/founder/site/{countryCode}/{locale}', {
            params: { path: { countryCode: params.country, locale: params.locale } },
          }),
        )
      : Promise.resolve(null),
    can(session, 'platform.country.read', { kind: 'platform' })
      ? load(api.GET('/founder/countries', {}))
      : Promise.resolve(null),
  ]);
  const waitlist =
    params.tab === 'lista'
      ? await load(
          api.GET('/founder/waitlist', {
            params: {
              query: {
                limit: 50,
                ...(params.status ? { status: params.status } : {}),
                ...(params.countryFilter ? { countryCode: params.countryFilter } : {}),
              },
            },
          }),
        )
      : null;
  const analytics =
    params.tab === 'metricas'
      ? await load(
          api.GET('/founder/site/analytics', {
            params: {
              query: {
                days: params.days,
                ...(params.countryFilter ? { countryCode: params.countryFilter } : {}),
              },
            },
          }),
        )
      : null;
  const forbidden =
    (params.tab === 'conteudo' && !content) ||
    (params.tab === 'lista' && !waitlist) ||
    (params.tab === 'metricas' && !analytics);
  if (forbidden) {
    return (
      <div className="page">
        <TopBar title={t('growth.prelaunch.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  const countryOptions = countries
    ? countries.items
        .filter((c) => c.configured || c.saleEnabled || c.code === params.country)
        .map((c) => ({ code: c.code, name: c.name }))
    : [{ code: params.country, name: params.country }];
  return (
    <PrelaunchView
      params={params}
      content={content}
      waitlist={waitlist}
      analytics={analytics}
      countries={countryOptions}
    />
  );
}
