'use client';

import { Button, Card, Pill, useToast } from '@af/ui';
import { FirstAid } from '@af/ui/icons';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ExpiryBadge } from './Badges';
import { failure } from './errors';
import { instant, quantity } from './format';
import { HREF, type HyaluronidaseCard as Card_ } from './types';

const TONE = { ok: 'ok', low: 'warn', missing: 'err', not_required: 'line' } as const;

/**
 * The hyaluronidase safety card (always on the overview): the unit's state against its minimum,
 * the named person responsible, and the open alert with its escalation level. Assuming the alert
 * stops the escalation; the alert only resolves when stock is back (the rule is never silenced).
 */
export function HyaluronidaseCard({
  card,
  today,
  timeZone,
  focus,
  onChanged,
}: {
  card: Card_;
  today: string;
  timeZone: string;
  focus: boolean;
  onChanged: () => void;
}) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [focus]);
  const urgent = card.state === 'missing' || card.state === 'low';
  const acknowledge = async () => {
    if (!card.alert) return;
    const alertId = card.alert.id;
    setBusy(true);
    try {
      await call((api) =>
        api.POST('/stock/alerts/{alertId}/acknowledge', { params: { path: { alertId } }, body: {} }),
      );
      toast.success(t('stock.alert.acknowledged'));
      onChanged();
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };
  const first = card.products[0];
  return (
    <div ref={ref} id="hialuronidase" className={`stock-hyal stock-hyal--${card.state}`} tabIndex={-1}>
      <Card
        eyebrow={t('stock.hyal.eyebrow')}
        icon={<FirstAid aria-hidden="true" />}
        actions={
          <Pill tone={TONE[card.state]} dot={urgent}>
            {t(`stock.hyal.state.${card.state}`)}
          </Pill>
        }
      >
        <p className="stock-hyal__lead">{t(`stock.hyal.lead.${card.state}`)}</p>
        {card.products.length > 0 && (
          <ul className="stock-hyal__products">
            {card.products.map((p) => (
              <li key={p.productId}>
                <Link href={HREF.product(p.productId)} className="stock-link">
                  {p.name}
                </Link>
                <span className={p.ok ? 'stock-ok' : 'stock-bad'}>
                  {t('stock.hyal.packages', { n: quantity(p.usablePackages, locale, 2), min: p.minPackages })}
                </span>
                {p.nextExpiry && <ExpiryBadge expiresOn={p.nextExpiry} today={today} compact />}
              </li>
            ))}
          </ul>
        )}
        <p className="small">
          {card.guardian ? (
            t('stock.hyal.guardian', { name: card.guardian.name })
          ) : (
            <span className="stock-bad">{t('stock.hyal.noGuardian')}</span>
          )}
        </p>
        {card.alert && (
          <p className="small muted">
            {card.alert.status === 'acknowledged'
              ? t('stock.hyal.alertAcknowledged', {
                  name: card.alert.acknowledgedByName ?? '—',
                  at: instant(card.alert.openedAt, locale, timeZone),
                })
              : t('stock.hyal.alertOpen', {
                  at: instant(card.alert.openedAt, locale, timeZone),
                  level: card.alert.escalationLevel,
                })}
          </p>
        )}
        <div className="stock-actions">
          {card.alert?.status === 'open' && can('stock.alert.manage') && (
            <Button size="sm" variant="danger" loading={busy} onClick={() => void acknowledge()}>
              {t('stock.hyal.acknowledge')}
            </Button>
          )}
          {card.required && can('stock.lot.receive') && (
            <Button size="sm" variant={urgent ? 'primary' : 'ghost'} href={HREF.receive(first?.productId)}>
              {t('stock.hyal.receive')}
            </Button>
          )}
          {!card.guardian && can('stock.settings.manage') && (
            <Button size="sm" variant="ghost" href={HREF.settings}>
              {t('stock.hyal.nameGuardian')}
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
