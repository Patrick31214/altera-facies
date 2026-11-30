import type { Metadata } from 'next';
import { Footer, Header } from '@/components/Chrome';
import { siteT } from '@/i18n';
import { unsubscribeWaitlist } from '@/lib/api';
import { siteLocaleOf } from '@/lib/page';

export async function generateMetadata({ params }: PageProps<'/[locale]/descadastrar'>): Promise<Metadata> {
  const locale = siteLocaleOf((await params).locale);
  return { title: siteT(locale)('unsub.title'), robots: { index: false, follow: false } };
}

const validToken = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_-]{16,200}$/.test(v) ? v : null);

/**
 * Unsubscribe: a GET only shows the button (mail scanners prefetch links), the POST (a server action,
 * works without JavaScript) leaves the list.
 */
export default async function UnsubscribePage({ params, searchParams }: PageProps<'/[locale]/descadastrar'>) {
  const locale = siteLocaleOf((await params).locale);
  const t = siteT(locale);
  const sp = await searchParams;
  const token = validToken(sp.token);
  const done = sp.feito === '1';
  const failed = sp.feito === '0';

  async function leave(form: FormData) {
    'use server';
    const { redirect } = await import('next/navigation');
    const tok = validToken(form.get('token'));
    const r = tok ? await unsubscribeWaitlist(tok) : null;
    redirect(`/${locale}/descadastrar?feito=${r?.ok ? '1' : '0'}`);
  }

  return (
    <>
      <Header locale={locale} dark={false} />
      <main id="conteudo" className="page">
        <div className="wrap" style={{ maxWidth: 640 }}>
          <div className="panel" style={{ display: 'grid', gap: 14 }}>
            <h1 className="title sec__title" style={{ marginBottom: 0 }}>
              {t('unsub.title')}
            </h1>
            {done ? (
              <p role="status">{t('unsub.done')}</p>
            ) : failed || !token ? (
              <p role="alert">{t('unsub.invalid')}</p>
            ) : (
              <form action={leave} style={{ display: 'grid', gap: 14 }}>
                <p>{t('unsub.body')}</p>
                <input type="hidden" name="token" value={token} />
                <div>
                  <button type="submit" className="btn btn--ink">
                    {t('unsub.button')}
                  </button>
                </div>
              </form>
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
