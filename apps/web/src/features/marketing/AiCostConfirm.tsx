'use client';

import { Button } from '@af/ui';
import { useApp } from '@/lib/app-context';
import type { MktFormat } from './shared';
import type { AiCost } from './types';

/** "This will cost at most …": shown before any AI call is made (law 15). */
export function AiCostConfirm({
  cost,
  f,
  busy,
  onConfirm,
  onCancel,
}: {
  cost: AiCost;
  f: MktFormat;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useApp();
  if (!cost.available)
    return (
      <p className="mkt-note" data-tone="warn">
        {t('marketing.ai.unavailable')}
      </p>
    );
  return (
    <div className="mkt-cost" role="group" aria-label={t('marketing.ai.costTitle')}>
      <span className="mkt-muted">{t('marketing.ai.costTitle')}</span>
      <span className="mkt-cost__amount">{f.money(cost.maxAmountCents, cost.currency)}</span>
      <span className="mkt-muted">
        {cost.priced ? t('marketing.ai.costHint') : t('marketing.ai.unpriced')}
      </span>
      <div className="mkt-actions">
        <Button size="sm" loading={busy} onClick={onConfirm}>
          {t('marketing.ai.confirm')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}
