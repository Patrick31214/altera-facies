'use client';

import { Pill, type PillTone } from '@af/ui';
import { useApp } from '@/lib/app-context';
import { calendarDate, daysBetween, expiryTone } from './format';
import type { OrderStatus, ProductKind } from './types';

const KIND_TONE: Record<ProductKind, PillTone> = {
  toxin: 'toxin',
  filler: 'filler',
  biostimulator: 'neutral',
  hyaluronidase: 'ink',
  skinbooster: 'neutral',
  anesthetic: 'line',
  other: 'line',
};

export function KindPill({ kind }: { kind: ProductKind }) {
  const { t } = useApp();
  return (
    <Pill size="sm" tone={KIND_TONE[kind]}>
      {t(`stock.kind.${kind}`)}
    </Pill>
  );
}

/** Expiry badge: the date, with a tone for expired (blocked), ≤30, ≤90 days and later. */
export function ExpiryBadge({
  expiresOn,
  today,
  compact = false,
}: {
  expiresOn: string;
  today: string;
  compact?: boolean;
}) {
  const { t, locale } = useApp();
  const days = daysBetween(today, expiresOn);
  const tone = expiryTone(days);
  const label =
    days < 0
      ? t('stock.expiry.expired')
      : days === 0
        ? t('stock.expiry.today')
        : days <= 90
          ? t('stock.expiry.inDays', { n: days })
          : null;
  return (
    <Pill size="sm" tone={tone} dot={tone !== 'ok'} title={calendarDate(expiresOn, locale)}>
      {compact && label
        ? label
        : label
          ? `${calendarDate(expiresOn, locale)} · ${label}`
          : calendarDate(expiresOn, locale)}
    </Pill>
  );
}

const ORDER_TONE: Record<OrderStatus, PillTone> = {
  draft: 'line',
  sent: 'neutral',
  partially_received: 'warn',
  received: 'ok',
  closed: 'ink',
  cancelled: 'err',
};

export function OrderStatusPill({
  status,
  overdue = false,
  archived = false,
}: {
  status: OrderStatus;
  overdue?: boolean;
  archived?: boolean;
}) {
  const { t } = useApp();
  if (archived)
    return (
      <Pill size="sm" tone="line">
        {t('purchasing.order.archived')}
      </Pill>
    );
  return (
    <span className="stock-pills">
      <Pill size="sm" tone={ORDER_TONE[status]}>
        {t(`purchasing.order.status.${status}`)}
      </Pill>
      {overdue && (
        <Pill size="sm" tone="err" dot>
          {t('purchasing.order.overdue')}
        </Pill>
      )}
    </span>
  );
}

const STATUS_TONE = { ok: 'ok', reorder: 'warn', below_minimum: 'err', out: 'err', idle: 'line' } as const;

export function StockStatusPill({ status }: { status: keyof typeof STATUS_TONE }) {
  const { t } = useApp();
  return (
    <Pill size="sm" tone={STATUS_TONE[status]} dot={status !== 'ok' && status !== 'idle'}>
      {t(`stock.status.${status}`)}
    </Pill>
  );
}

const LOT_TONE = {
  active: 'ok',
  depleted: 'line',
  quarantined: 'warn',
  recalled: 'err',
  discarded: 'line',
} as const;

export function LotStatusPill({ status, expired }: { status: keyof typeof LOT_TONE; expired: boolean }) {
  const { t } = useApp();
  if (expired && status === 'active') {
    return (
      <Pill size="sm" tone="err" dot>
        {t('stock.lot.blocked')}
      </Pill>
    );
  }
  return (
    <Pill size="sm" tone={LOT_TONE[status]}>
      {t(`stock.lot.status.${status}`)}
    </Pill>
  );
}
