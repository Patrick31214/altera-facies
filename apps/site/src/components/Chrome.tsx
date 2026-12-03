import { BRAND_NAME, wordmarkOf } from '@af/config/brand';
import { SITE_LOCALES, siteT, type SiteLocale } from '@/i18n';
import { APP_URL } from '@/lib/api';

const LANG_LABEL: Record<SiteLocale, string> = { 'pt-br': 'Português', en: 'English', es: 'Español' };

/** The brand mark: the logo and the wordmark (second word in italic), from the brand config. */
export function Brand({ locale, dark }: { locale: SiteLocale; dark: boolean }) {
  const t = siteT(locale);
  const w = wordmarkOf(BRAND_NAME);
  return (
    <a href={`/${locale}`} className="brand" aria-label={t('nav.home')}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a 1 KB SVG: next/image adds nothing */}
      <img src={dark ? '/logo-dark.svg' : '/logo.svg'} alt="" width={30} height={30} />
      <span className="brand__name" aria-hidden="true">
        {w.upright} {w.italic ? <em>{w.italic}</em> : null}
      </span>
    </a>
  );
}

export function Header({ locale, dark = true, country }: { locale: SiteLocale; dark?: boolean; country?: string }) {
  const t = siteT(locale);
  const q = country ? `?pais=${country}` : '';
  return (
    <header className={`hdr${dark ? '' : ' hdr--light'}`}>
      <div className="wrap hdr__in">
        <Brand locale={locale} dark={dark} />
        <nav className="nav" aria-label={t('nav.waitlist')}>
          <a href={`/${locale}${q}#recursos`}>{t('nav.features')}</a>
          <a href={`/${locale}${q}#anatomia`}>{t('nav.anatomy')}</a>
          <a href={`/${locale}${q}#planos`}>{t('nav.plans')}</a>
          <a href={`/${locale}${q}#indicacao`}>{t('nav.partners')}</a>
          <a href={`${APP_URL}/entrar`}>{t('nav.signIn')}</a>
        </nav>
        <a className="btn btn--nacre" href={`/${locale}/lista${q}`} data-track="cta_click">
          {t('nav.waitlist')}
        </a>
      </div>
    </header>
  );
}

export function Footer({ locale }: { locale: SiteLocale }) {
  const t = siteT(locale);
  return (
    <footer className="ftr">
      <div className="wrap ftr__in">
        <nav aria-label={t('footer.privacy')}>
          <a href={`/${locale}/privacidade#lgpd`}>{t('footer.lgpd')}</a>
          <a href={`/${locale}/privacidade`}>{t('footer.privacy')}</a>
          <a href={`/${locale}/termos`}>{t('footer.terms')}</a>
        </nav>
        <nav aria-label={t('footer.language')}>
          {SITE_LOCALES.map((l) => (
            <a key={l} href={`/${l}`} hrefLang={l === 'pt-br' ? 'pt-BR' : l} lang={l === 'pt-br' ? 'pt-BR' : l} aria-current={l === locale ? 'page' : undefined}>
              {LANG_LABEL[l]}
            </a>
          ))}
        </nav>
        <p>{t('footer.copy', { year: new Date().getUTCFullYear() })}</p>
      </div>
    </footer>
  );
}
