import { Card, EmptyState, Icon, Pill } from '@af/ui';
import { CaretRight, ClockCounterClockwise, Images, WarningCircle } from '@af/ui/icons';
import Link from 'next/link';
import type { Locale, TFunction } from '@/i18n';
import { formatDate, formatShortDay } from '@/lib/format';
import { entryLine, entryLots, formatCalendarDate, formatQuantity, type Passport } from '@/lib/passport';

const SEVERITY_TONE = { low: 'line', moderate: 'warn', high: 'err', critical: 'err' } as const;

/**
 * The history inside the Passport (screen 11, "Meus tratamentos"): alerts first (what another
 * professional must know), then each session with its products and lots, then every product and
 * lot ever applied (hyaluronidase included). Rendered on the server for the portal page.
 */
export function PassportHistory({ passport, t, locale, timeZone }: { passport: Passport; t: TFunction; locale: Locale; timeZone: string }) {
  const kind = (k: string) => t(`passport.kind.${k as 'other'}`);
  return (
    <>
      {passport.alerts !== null && (
        <Card padding="md" title={t('passport.alerts')} icon={<Icon icon={WarningCircle} />}>
          {passport.alerts.length === 0 ? (
            <p className="muted small">{t('passport.noAlerts')}</p>
          ) : (
            <ul className="portal-list">
              {passport.alerts.map((a, i) => (
                <li key={i} className="portal-row">
                  <span className="portal-row__text">
                    <span className="portal-row__title">
                      {t(`passport.alert.${a.kind}`)}
                      <Pill size="sm" tone={SEVERITY_TONE[a.severity]}>
                        {t(`passport.severity.${a.severity}`)}
                      </Pill>
                    </span>
                    <span className="portal-row__meta">{a.description}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {passport.entries !== null && (
        <Card padding="md" title={t('passport.treatments')} icon={<Icon icon={ClockCounterClockwise} />}>
          {passport.entries.length === 0 ? (
            <EmptyState description={t('passport.noTreatments')} />
          ) : (
            <ol className="passport-entries">
              {passport.entries.map((e) => {
                const lots = entryLots(e);
                return (
                  <li key={e.id} className="passport-entry">
                    <span className="passport-entry__date">{formatShortDay(e.date, locale, timeZone)}</span>
                    <span className="passport-entry__body">
                      <span className="passport-entry__title">{entryLine(e, kind) || t('passport.session', { n: e.sessionNumber ?? '' })}</span>
                      <span className="portal-row__meta">
                        {[formatDate(e.date, locale, timeZone), e.clinicName, e.professionalName ? t('passport.with', { name: e.professionalName }) : null].filter(Boolean).join(' · ')}
                      </span>
                      {e.applications.length > 0 && (
                        <ul className="passport-applied">
                          {e.applications.map((a, i) => (
                            <li key={i}>
                              <span>
                                {a.productName ?? kind(a.productKind)}
                                {a.brand && a.productName && !a.productName.includes(a.brand) ? ` (${a.brand})` : ''}
                              </span>
                              <span className="muted">
                                {t('passport.applied', { quantity: formatQuantity(a.quantity, locale), unit: t(`passport.unit.${a.unit}`), region: `${a.regionLabel} (${t(`passport.side.${a.side}`)})` })}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </span>
                    <span className="passport-entry__lots">
                      {lots.map((l) => (
                        <span key={l} className="passport-lot">
                          {l}
                        </span>
                      ))}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </Card>
      )}

      {passport.products !== null && (
        <Card padding="md" title={t('passport.products')}>
          {passport.products.length === 0 ? (
            <p className="muted small">{t('passport.noProducts')}</p>
          ) : (
            <ul className="portal-list">
              {passport.products.map((p, i) => (
                <li key={i} className="portal-row passport-product">
                  <span className="portal-row__text">
                    <span className="portal-row__title">
                      {p.productName ?? kind(p.productKind)}
                      <Pill size="sm" tone={p.productKind === 'toxin' ? 'toxin' : p.productKind === 'filler' ? 'filler' : 'neutral'}>
                        {kind(p.productKind)}
                      </Pill>
                    </span>
                    <span className="portal-row__meta">
                      {[p.brand, p.lotCode ? t('passport.lot', { code: p.lotCode }) : t('passport.noLot'), p.expiresOn ? t('passport.expiresOn', { date: formatCalendarDate(p.expiresOn, locale) }) : null].filter(Boolean).join(' · ')}
                    </span>
                    <span className="portal-row__meta">
                      {t('passport.uses', { n: p.uses })} · {formatQuantity(p.total.value, locale)} {t(`passport.unit.${p.total.unit}`)} · {t('passport.lastUsed', { date: formatDate(p.lastUsedAt, locale, timeZone) })}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {passport.photos !== null && (
        <Card padding="md" title={t('passport.photos')} icon={<Icon icon={Images} />}>
          {passport.photos.length === 0 ? (
            <p className="muted small">{t('passport.noPhotos')}</p>
          ) : (
            <Link href="/fotos" className="portal-tile">
              <span className="passport-thumbs">
                {passport.photos.slice(0, 4).map((p) => (
                  // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived URLs from the API
                  <img key={p.id} src={p.thumbnailUrl ?? p.url} alt="" loading="lazy" decoding="async" width={48} height={64} />
                ))}
              </span>
              <span className="portal-tile__title">{t('shell.nav.photos')}</span>
              <Icon icon={CaretRight} size={16} />
            </Link>
          )}
        </Card>
      )}
      <p className="muted small">{t('passport.notice')}</p>
    </>
  );
}
