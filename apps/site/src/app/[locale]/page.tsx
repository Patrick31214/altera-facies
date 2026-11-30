import { formatMoney } from '@af/ui/format';
import { Analytics } from '@/components/Analytics';
import { Footer, Header } from '@/components/Chrome';
import { HeroArt } from '@/components/HeroArt';
import { ReferralCard } from '@/components/ReferralCard';
import { WaitlistForm } from '@/components/WaitlistForm';
import { CONSENT_VERSION, apiLocale, htmlLang, siteT } from '@/i18n';
import { countdown } from '@/lib/countdown';
import { cleanReferralCode } from '@/lib/locale';
import { around, countryOptions, formLabels, landingModel, resolveCountry, siteLocaleOf } from '@/lib/page';

const ICONS: Record<string, string> = {
  cube: 'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10',
  scan: 'M4 8V4h4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M9 10h.01 M15 10h.01 M9 15c1.5 1.2 4.5 1.2 6 0',
  passport: 'M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h3',
  heart: 'M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z',
  chat: 'M4 5h16v11H8l-4 4z',
  wallet: 'M3 7h18v12H3z M16 12h3 M3 7l13-4v4',
};

/** The landing (screen 14). Only the form, the referral card and the analytics hydrate. */
export default async function Landing({ params, searchParams }: PageProps<'/[locale]'>) {
  const locale = siteLocaleOf((await params).locale);
  const sp = await searchParams;
  const t = siteT(locale);
  const country = await resolveCountry(locale, sp.pais);
  const m = await landingModel(locale, country);
  const ref = cleanReferralCode(Array.isArray(sp.ref) ? sp.ref[0] : sp.ref);
  const left = countdown(m.launchAt, new Date());
  const [before, after] = around(m.hero.title, m.hero.emphasis);
  const q = `?pais=${m.country}`;
  const fmt = new Intl.NumberFormat(htmlLang(locale));
  const [featBefore, featAfter] = around(t('features.title'), '{emphasis}');
  return (
    <>
      <Header locale={locale} country={m.country} />
      <main id="conteudo">
        <section className="hero" id="anatomia" data-theme="theatre" aria-labelledby="hero-title">
          <div className="wrap hero__grid">
            <div>
              <h1 id="hero-title" className="title hero__title">
                {before}
                {after !== '' || before !== m.hero.title ? <em>{m.hero.emphasis}</em> : null}
                {after}
              </h1>
              <p className="hero__sub">{m.hero.subtitle}</p>
              <div className="hero__ctas">
                <a className="btn btn--nacre" href="#lista" data-track="cta_click">
                  {m.hero.ctaLabel}
                </a>
                {m.hero.filmUrl ? (
                  <a className="btn btn--ghost" href={m.hero.filmUrl} target="_blank" rel="noopener" data-track="video_play">
                    ▶ {t('hero.film')}
                    {m.hero.filmDuration ? ` · ${m.hero.filmDuration}` : ''}
                  </a>
                ) : null}
              </div>
              {left || m.waitlistCount !== null ? (
                <ul className="tiles" aria-label={t('countdown.label')} style={{ listStyle: 'none', padding: 0 }}>
                  {left ? (
                    <>
                      <li className="tile">
                        <span className="tile__n">{fmt.format(left.days)}</span>
                        <span className="tile__l">{t('countdown.days')}</span>
                      </li>
                      <li className="tile">
                        <span className="tile__n">{fmt.format(left.hours)}</span>
                        <span className="tile__l">{t('countdown.hours')}</span>
                      </li>
                    </>
                  ) : null}
                  {m.waitlistCount !== null ? (
                    <li className="tile">
                      <span className="tile__n">{fmt.format(m.waitlistCount)}</span>
                      <span className="tile__l">{t('countdown.list')}</span>
                    </li>
                  ) : null}
                </ul>
              ) : null}
              {m.founderOffer ? <p className="offer">✦ {m.founderOffer}</p> : null}
              {m.countries.length ? (
                <form className="country" method="get" action={`/${locale}`}>
                  <label htmlFor="pais">{t('country.label')}</label>
                  <select id="pais" name="pais" defaultValue={m.country}>
                    {m.countries.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                        {c.available ? ` · ${t('country.available')}` : ''}
                      </option>
                    ))}
                  </select>
                  {ref ? <input type="hidden" name="ref" value={ref} /> : null}
                  <button type="submit" className="btn btn--ghost">
                    {t('country.apply')}
                  </button>
                  {m.available === false ? <span>{t('country.soon')}</span> : null}
                </form>
              ) : null}
            </div>
            <div className="hero__visual">
              <HeroArt label={t('hero.visual')} />
            </div>
          </div>
        </section>

        <section className="sec" id="recursos" aria-labelledby="feat-title">
          <div className="wrap">
            <p className="eyebrow">{t('features.eyebrow')}</p>
            <h2 id="feat-title" className="title sec__title">
              {featBefore}
              <em>{t('features.emphasis')}</em>
              {featAfter}
            </h2>
            <ul className="cards">
              {m.features.map((f) => (
                <li key={f.title} className="card">
                  <span className="card__icon" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d={ICONS[f.icon] ?? ICONS.cube} />
                    </svg>
                  </span>
                  <h3 className="card__t">{f.title}</h3>
                  <p className="card__b">{f.body}</p>
                </li>
              ))}
            </ul>
            <h2 className="eyebrow" style={{ marginTop: 32 }}>
              {t('audiences.title')}
            </h2>
            <ul className="chips">
              {m.audiences.map((a) => (
                <li key={a} className="chip">
                  {a}
                </li>
              ))}
            </ul>
            <h2 className="eyebrow" style={{ marginTop: 32 }}>
              {t('videos.title')}
            </h2>
            <ul className="videos">
              {m.videos.map((v) => (
                <li key={v.title}>
                  {v.url ? (
                    <a className="video" href={v.url} target="_blank" rel="noopener" data-track="video_play" aria-label={t('videos.play', { title: v.title })}>
                      <span className="video__poster">
                        {v.posterUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element -- poster hosted by the Founder's video provider
                          <img src={v.posterUrl} alt="" width={480} height={270} loading="lazy" decoding="async" />
                        ) : (
                          <span aria-hidden="true">▶</span>
                        )}
                      </span>
                      {v.title}
                    </a>
                  ) : (
                    <div className="video">
                      <span className="video__poster" aria-hidden="true" />
                      <span>
                        {v.title} <span className="video__soon">· {t('videos.soon')}</span>
                      </span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {m.plans.length ? (
          <section className="sec" id="planos" aria-labelledby="plans-title" style={{ paddingTop: 0 }}>
            <div className="wrap">
              <h2 id="plans-title" className="title sec__title">
                {t('plans.title')}
              </h2>
              <ul className="plans">
                {m.plans.map((p) => (
                  <li key={p.code} className="card">
                    <h3 className="card__t">{p.name}</h3>
                    <p className="plan__price" style={{ margin: 0 }}>
                      {formatMoney(p.priceMonthlyCents, p.currency, htmlLang(locale))}
                      <span className="muted small">{t('plans.month')}</span>
                    </p>
                  </li>
                ))}
              </ul>
              <p className="muted small">{t('plans.note')}</p>
            </div>
          </section>
        ) : null}

        <section className="sec" id="lista" aria-label={t('form.title')} style={{ paddingTop: 0 }}>
          <div className="wrap stack" style={{ display: 'grid', gap: 16 }}>
            <div className="panel">
              <WaitlistForm labels={formLabels(locale)} locale={apiLocale(locale)} siteLocale={locale} country={m.country} countries={countryOptions(m)} referralCode={ref} consentVersion={CONSENT_VERSION} />
            </div>
            <div id="indicacao">
              <ReferralCard
                siteLocale={locale}
                listHref={`/${locale}/lista${q}`}
                labels={{
                  title: m.referral.title,
                  body: m.referral.body,
                  position: t('referral.position'),
                  copy: t('referral.copy'),
                  copied: t('referral.copied'),
                  join: t('referral.join'),
                  cta: t('hero.cta'),
                  loading: t('referral.loading'),
                }}
              />
            </div>
          </div>
        </section>
      </main>
      <Footer locale={locale} />
      <Analytics country={m.country} locale={apiLocale(locale)} />
    </>
  );
}
