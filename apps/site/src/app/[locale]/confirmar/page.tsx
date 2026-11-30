import type { Metadata } from 'next';
import { CopyLink } from '@/components/CopyLink';
import { Footer, Header } from '@/components/Chrome';
import { htmlLang, siteT } from '@/i18n';
import { confirmWaitlist } from '@/lib/api';
import { siteLocaleOf } from '@/lib/page';

export async function generateMetadata({ params }: PageProps<'/[locale]/confirmar'>): Promise<Metadata> {
  const locale = siteLocaleOf((await params).locale);
  return { title: siteT(locale)('confirm.title'), robots: { index: false, follow: false } };
}

/** The double opt-in landing: confirms the e-mail, shows the position and the referral link. */
export default async function ConfirmPage({ params, searchParams }: PageProps<'/[locale]/confirmar'>) {
  const locale = siteLocaleOf((await params).locale);
  const t = siteT(locale);
  const raw = (await searchParams).token;
  const token = typeof raw === 'string' && /^[A-Za-z0-9_-]{16,200}$/.test(raw) ? raw : null;
  const result = token ? await confirmWaitlist(token) : null;
  const fmt = new Intl.NumberFormat(htmlLang(locale));
  return (
    <>
      <Header locale={locale} dark={false} />
      <main id="conteudo" className="page">
        <div className="wrap" style={{ maxWidth: 760 }}>
          <div className="panel stack" style={{ display: 'grid', gap: 14 }}>
            {result?.ok ? (
              <>
                <h1 className="title sec__title" style={{ marginBottom: 0 }}>
                  {t('confirm.title')}
                </h1>
                <p data-testid="position">{t('confirm.position', { position: fmt.format(result.data.position), total: fmt.format(result.data.total) })}</p>
                <p className="small">{t('confirm.share', { n: 3 })}</p>
                <CopyLink url={result.data.referralUrl} copyLabel={t('referral.copy')} copiedLabel={t('referral.copied')} rememberCode={result.data.referralCode} />
              </>
            ) : (
              <>
                <h1 className="title sec__title" style={{ marginBottom: 0 }}>
                  {token ? t('confirm.invalid.title') : t('confirm.title')}
                </h1>
                <p>{token ? t('confirm.invalid.body') : t('confirm.missing')}</p>
              </>
            )}
            <p>
              <a href={`/${locale}`}>{t('confirm.back')}</a>
            </p>
          </div>
        </div>
      </main>
      <Footer locale={locale} />
    </>
  );
}
