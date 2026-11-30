import { CONSENT_VERSION, htmlLang, siteT, type SiteLocale } from '@/i18n';
import { Footer, Header } from './Chrome';

/** Privacy and terms: the current published text from the catalogs, with its publication date. */
export function LegalPage({ locale, kind }: { locale: SiteLocale; kind: 'privacy' | 'terms' }) {
  const t = siteT(locale);
  const date = new Intl.DateTimeFormat(htmlLang(locale), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${CONSENT_VERSION}T12:00:00Z`));
  return (
    <>
      <Header locale={locale} dark={false} />
      <main id="conteudo" className="page">
        <article className="wrap prose" id={kind === 'privacy' ? 'lgpd' : undefined}>
          <h1 className="title sec__title">{t(`${kind}.title`)}</h1>
          <p className="muted small">{t('legal.published', { date })}</p>
          {t(`${kind}.body`)
            .split('\n\n')
            .map((p) => (
              <p key={p.slice(0, 40)}>{p}</p>
            ))}
        </article>
      </main>
      <Footer locale={locale} />
    </>
  );
}
