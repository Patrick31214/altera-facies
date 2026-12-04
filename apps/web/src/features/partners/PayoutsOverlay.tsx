'use client';

import { unwrap } from '@af/sdk';
import { Field, Select } from '@af/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { usePaged } from '../founder/shared';
import { KIND_PATH, type Payout, type PayoutPage } from './shared';
import './partners.css';
import { PayoutTable } from './PartnerOverlays';

export function PayoutsOverlay({ mode, first, status }: { mode: 'intercepted' | 'page'; first: PayoutPage; status: string | null }) {
  const { t } = useApp();
  const { api } = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const paged = usePaged(first, (cursor) => unwrap(api.GET('/founder/payouts', { params: { query: { cursor, limit: 50, ...(status ? { status: status as Payout['status'] } : {}) } } })));
  return (
    <RouteSheet mode={mode} parentHref={KIND_PATH.affiliate} size="lg" eyebrow={t('partners.title')} title={t('partners.payouts.title')}>
      <div className="stack">
        <Field label={t('partners.payouts.filter')}>
          <Select
            value={status ?? 'all'}
            onValueChange={(v) => {
              const next = new URLSearchParams(params.toString());
              if (v === 'all') next.delete('status');
              else next.set('status', v);
              router.replace(`${pathname}${next.toString() ? `?${next.toString()}` : ''}`, { scroll: false });
            }}
            options={[{ value: 'all', label: t('partners.payouts.all') }, ...(['pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled'] as const).map((s) => ({ value: s, label: t(`partners.payouts.status.${s}`) }))]}
          />
        </Field>
        <PayoutTable rows={paged.rows} showPartner hrefOf={(p) => `${KIND_PATH.affiliate}/repasses/${p.id}`} nextCursor={paged.nextCursor} onLoadMore={() => void paged.loadMore()} loadingMore={paged.loadingMore} />
      </div>
    </RouteSheet>
  );
}
