'use client';

import { Button, Icon, Pill } from '@af/ui';
import { CheckCircle, FirstAid, ShieldCheck, Warning } from '@af/ui/icons';
import { useApp } from '@/lib/app-context';
import { hasValidConsent } from '../face3d/pages/consents';
import { useFmt } from '../founder/shared';
import { useQty } from './format';
import type { SessionData } from './SessionSheet';

/**
 * "Segurança desta sessão" (screen 2): the hyaluronidase on hand at the unit — lot, quantity and expiry —
 * always visible and emphasised when the session involves fillers, the patient's active alerts, the
 * treatment and photo consents, and the way into Emergency Assist.
 */
export function SafetyCard({ data, filler }: { data: SessionData; filler?: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  const qty = useQty();
  const { session: s, safety, alerts } = data;
  const isFiller = filler ?? safety?.filler ?? false;
  const hy = safety?.hyaluronidase ?? null;
  const consents = s.patient.consents;
  const treatment = hasValidConsent(consents, 'treatment');
  const photos = hasValidConsent(consents, 'photo_capture');

  return (
    <section className={`session-card session-safety${isFiller ? ' session-safety--filler' : ''}`} aria-labelledby="session-safety-title">
      <header className="session-card__head">
        <h3 id="session-safety-title" className="session-card__title">
          <Icon icon={ShieldCheck} /> {t('sessions.safety.title')}
        </h3>
        {isFiller && (
          <Pill size="sm" tone="filler">
            {t('sessions.safety.fillerSession')}
          </Pill>
        )}
      </header>

      <ul className="session-safety__list">
        <li className={`session-safety__item${hy && !hy.available ? ' session-safety__item--err' : ''}`} data-testid="hyaluronidase">
          <Icon icon={hy?.available ? CheckCircle : Warning} className={hy?.available ? 'session-ok' : 'session-err'} />
          <div>
            <p className="session-safety__label">
              {hy === null
                ? t('sessions.safety.hyaluronidaseUnknown')
                : hy.available
                  ? t('sessions.safety.hyaluronidaseOk', { total: hy.totals.map((x) => `${qty(x.value)} ${t(`records.unit.${x.unit}`)}`).join(' + ') })
                  : t('sessions.safety.hyaluronidaseNone')}
            </p>
            {hy && hy.lots.length > 0 && (
              <ul className="session-safety__lots" aria-label={t('sessions.safety.hyaluronidaseLots')}>
                {hy.lots.map((l) => (
                  <li key={l.id}>
                    <strong>{t('records.lot', { code: l.code })}</strong> · {qty(l.remaining.value)} {t(`records.unit.${l.remaining.unit}`)} · {t('records.expires', { date: fmt.date(l.expiresAt) })}
                    {l.location ? ` · ${l.location}` : ''}
                    {l.expiringSoon && (
                      <Pill size="sm" tone="warn">
                        {t('records.expiringSoon')}
                      </Pill>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {hy && !hy.available && isFiller && <p className="small session-err">{t('sessions.safety.hyaluronidaseNoneFiller')}</p>}
          </div>
        </li>
        {alerts !== null && (
          <li className={`session-safety__item${alerts.length ? ' session-safety__item--warn' : ''}`}>
            <Icon icon={alerts.length ? Warning : CheckCircle} className={alerts.length ? 'session-warn' : 'session-ok'} />
            <div>
              <p className="session-safety__label">{alerts.length ? t('sessions.safety.alerts', { n: alerts.length }) : t('sessions.safety.noAlerts')}</p>
              {alerts.length > 0 && (
                <ul className="session-safety__chips">
                  {alerts.map((a) => (
                    <li key={a.id}>
                      <Pill size="sm" tone={a.severity === 'high' || a.severity === 'critical' ? 'err' : 'warn'} dot>
                        {a.description}
                      </Pill>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        )}
        <li className="session-safety__item">
          <Icon icon={treatment ? CheckCircle : Warning} className={treatment ? 'session-ok' : 'session-warn'} />
          <p className="session-safety__label">{treatment ? t('sessions.safety.consentOk') : t('sessions.safety.consentMissing')}</p>
        </li>
        <li className="session-safety__item">
          <Icon icon={photos ? CheckCircle : Warning} className={photos ? 'session-ok' : 'session-warn'} />
          <p className="session-safety__label">{photos ? t('sessions.safety.photoConsentOk') : t('sessions.safety.photoConsentMissing')}</p>
        </li>
      </ul>
      <Button variant="danger" size="sm" fullWidth leadingIcon={<Icon icon={FirstAid} />} href="/emergencia">
        {t('sessions.safety.emergency')}
      </Button>
    </section>
  );
}
