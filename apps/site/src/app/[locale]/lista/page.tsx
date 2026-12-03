import type { Metadata } from 'next';
import { Analytics } from '@/components/Analytics';
import { Footer, Header } from '@/components/Chrome';
import { WaitlistForm } from '@/components/WaitlistForm';
import { CONSENT_VERSION, apiLocale, siteT } from '@/i18n';
import { cleanReferralCode } from '@/lib/locale';
import { countryOptions, formLabels, landingModel, resolveCountry, siteLocaleOf } from '@/lib/page';

export async function generateMetadata({ params }: PageProps<'/[locale]/lista'>): Promise<Metadata> {
  const locale = siteLocaleOf((await params).locale);
  return { title: siteT(locale)('form.title'), alternates: { canonical: `/${locale}/lista`, languages: { 'pt-BR': '/pt-br/lista', en: '/en/lista', es: '/es/lista' } } };
}

/** The waitlist form on its own page (header CTA, shared links). */
export default async function WaitlistPage({ params, searchParams }: PageProps<'/[locale]/lista'>) {
  const locale = siteLocaleOf((await params).locale);
  const sp = await searchParams;
  const country = await resolveCountry(locale, sp.pais);
  const m = await landingModel(locale, country);
  const ref = cleanReferralCode(Array.isArray(sp.ref) ? sp.ref[0] : sp.ref);
  return (
    <>
      <Header locale={locale} dark={false} country={m.country} />
      <main id="conteudo" className="page">
        <div className="wrap" style={{ maxWidth: 760 }}>
          <div className="panel">
            <WaitlistForm headingLevel="h1" labels={formLabels(locale)} locale={apiLocale(locale)} siteLocale={locale} country={m.country} countries={countryOptions(m)} referralCode={ref} consentVersion={CONSENT_VERSION} />
          </div>
        </div>
      </main>
      <Footer locale={locale} />
      <Analytics country={m.country} locale={apiLocale(locale)} />
    </>
  );
}
