'use client';

import { Button, Card, DataTable, EmptyState, Field, Pill, SegmentedControl, Textarea } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt, usePaged } from '../founder/shared';
import { Notice } from '../network/Notice';
import { DISPUTE_STATUS, PAYOUT_STATUS } from '../billing/status';
import type { Dispute, DisputeDetail, DisputeList, OrgPayout, OrgPayoutPage } from '../billing/types';

const OPEN = new Set(['needs_response', 'under_review']);
const disputeHref = (id: string) => `/financeiro/recebimentos/disputas/${id}`;
const payoutHref = (id: string) => `/financeiro/recebimentos/repasses/${id}`;

/**
 * The clinic's disputes on /financeiro/recebimentos (shown to whoever may read them). Open ones
 * first; the filter lives in the URL (`?disputas=todas`) so closing a dispute returns to it.
 */
export function DisputesCard({ disputes }: { disputes: DisputeList }) {
  const { t } = useApp();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const all = search.get('disputas') === 'todas';
  const rows = all ? disputes.items : disputes.items.filter((d) => OPEN.has(d.status));
  const setFilter = (v: string) => {
    const next = new URLSearchParams(search.toString());
    if (v === 'todas') next.set('disputas', 'todas');
    else next.delete('disputas');
    const q = next.toString();
    router.replace(`${pathname}${q ? `?${q}` : ''}#disputas`, { scroll: false });
  };
  return (
    <Card
      eyebrow={t('payments.disputes')}
      id="disputas"
      actions={
        <SegmentedControl
          aria-label={t('payments.disputes')}
          value={all ? 'todas' : 'abertas'}
          onValueChange={setFilter}
          options={[
            { value: 'abertas', label: t('payments.disputesOpenOnly') },
            { value: 'todas', label: t('payments.disputesAll') },
          ]}
        />
      }
    >
      <p className="muted small">{t('payments.disputesBody')}</p>
      {rows.length === 0 ? (
        <EmptyState description={t('payments.noDisputes')} />
      ) : (
        <DataTable<Dispute>
          caption={t('payments.disputes')}
          rows={rows}
          rowKey={(d) => d.id}
          columns={[
            {
              key: 'd',
              header: t('payments.col.description'),
              cell: (d) => (
                <Link href={disputeHref(d.id)} scroll={false}>
                  {d.description}
                </Link>
              ),
            },
            { key: 'a', header: t('payments.col.amount'), numeric: true, cell: (d) => (d.amountCents !== null && d.currency ? fmt.money(d.amountCents, d.currency) : '—') },
            { key: 'r', header: t('payments.col.reason'), hideOnMobile: true, cell: (d) => d.reason ?? '—' },
            { key: 'due', header: t('payments.col.dueBy'), hideOnMobile: true, cell: (d) => (d.status === 'needs_response' && d.evidenceDueBy ? fmt.dateMedium(d.evidenceDueBy) : '—') },
            { key: 's', header: t('payments.col.status'), cell: (d) => <Pill tone={DISPUTE_STATUS[d.status]?.tone ?? 'line'}>{t(DISPUTE_STATUS[d.status]?.label ?? 'payments.dispute.closed')}</Pill> },
            { key: 'o', header: t('payments.col.opened'), hideOnMobile: true, cell: (d) => fmt.dateMedium(d.openedAt) },
          ]}
        />
      )}
    </Card>
  );
}

/** The clinic's incoming payouts, newest first, paged. */
export function PayoutsCard({ payouts }: { payouts: OrgPayoutPage }) {
  const { t } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const paged = usePaged<OrgPayout>(payouts, (cursor) => call((api) => api.GET('/org/payments/payouts', { params: { query: { cursor, limit: 10 } } })));
  return (
    <Card eyebrow={t('payments.payouts')} id="repasses">
      <p className="muted small">{t('payments.payoutsBody')}</p>
      {paged.rows.length === 0 ? (
        <EmptyState description={t('payments.noPayouts')} />
      ) : (
        <DataTable<OrgPayout>
          caption={t('payments.payouts')}
          rows={paged.rows}
          rowKey={(p) => p.id}
          nextCursor={paged.nextCursor}
          loadingMore={paged.loadingMore}
          onLoadMore={() => void paged.loadMore()}
          columns={[
            {
              key: 'w',
              header: t('payments.col.created'),
              cell: (p) => (
                <Link href={payoutHref(p.id)} scroll={false} aria-label={t('payments.payout.title', { amount: fmt.money(p.amountCents, p.currency) })}>
                  {fmt.dateMedium(p.paidAt ?? p.createdAt)}
                </Link>
              ),
            },
            { key: 'a', header: t('payments.col.amount'), numeric: true, cell: (p) => fmt.money(p.amountCents, p.currency) },
            { key: 'p', header: t('payments.provider'), hideOnMobile: true, cell: (p) => p.provider },
            { key: 's', header: t('payments.col.status'), cell: (p) => <Pill tone={PAYOUT_STATUS[p.status]?.tone ?? 'line'}>{t(PAYOUT_STATUS[p.status]?.label ?? 'payments.payout.processing')}</Pill> },
          ]}
        />
      )}
    </Card>
  );
}

/** /financeiro/recebimentos/disputas/[disputeId] — a dispute, its charge, and the response to the provider. */
export function DisputeOverlay({ mode, dispute }: { mode: 'intercepted' | 'page'; dispute: DisputeDetail }) {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const target = selection.orgId ? { kind: 'organization' as const, orgId: selection.orgId } : undefined;
  const manage = can('payments.dispute.manage', target);
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const st = DISPUTE_STATUS[dispute.status];
  const currency = dispute.currency ?? dispute.chargeCurrency;
  const amount = fmt.money(dispute.amountCents ?? dispute.chargeAmountCents, currency);
  const canRespond = dispute.status === 'needs_response';
  // The moment the sheet opened (stable across renders).
  const [openedAt] = useState(() => Date.now());
  const overdue = canRespond && dispute.evidenceDueBy !== null && new Date(dispute.evidenceDueBy).getTime() < openedAt;
  const valid = evidence.trim().length >= 20;
  const respond = async (overlay: { closeAfterSave: () => void }) => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) => api.POST('/org/payments/disputes/{disputeId}/respond', { params: { path: { disputeId: dispute.id } }, body: { evidence: evidence.trim() } }));
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <RouteSheet
      mode={mode}
      parentHref="/financeiro/recebimentos#disputas"
      size="lg"
      eyebrow={t('payments.disputes')}
      title={t('payments.dispute.title', { amount })}
      description={dispute.description}
      headerAside={<Pill tone={st?.tone ?? 'line'}>{t(st?.label ?? 'payments.dispute.closed')}</Pill>}
      footer={
        manage && canRespond ? (
          <WithOverlay>
            {(overlay) => (
              <Button loading={busy} disabled={!valid} onClick={() => void respond(overlay)}>
                {t('payments.dispute.respond')}
              </Button>
            )}
          </WithOverlay>
        ) : undefined
      }
    >
      <div className="stack stack--lg">
        {canRespond && dispute.evidenceDueBy && (
          <Notice tone={overdue ? 'danger' : 'warn'}>{overdue ? t('payments.dispute.overdue', { date: fmt.dateMedium(dispute.evidenceDueBy) }) : t('payments.dispute.dueIn', { date: fmt.dateMedium(dispute.evidenceDueBy) })}</Notice>
        )}
        <dl className="countries-formats">
          <dt>{t('payments.dispute.amount')}</dt>
          <dd>{amount}</dd>
          <dt>{t('payments.col.reason')}</dt>
          <dd>{dispute.reason ?? '—'}</dd>
          <dt>{t('payments.provider')}</dt>
          <dd>{dispute.provider}</dd>
          <dt>{t('payments.col.opened')}</dt>
          <dd>{fmt.dateMedium(dispute.openedAt)}</dd>
          <dt>{t('payments.dispute.charge')}</dt>
          <dd>
            <Link href={`/financeiro/recebimentos/cobrancas/${dispute.chargeId}`}>{t('payments.dispute.openCharge')}</Link> · {fmt.money(dispute.chargeAmountCents, dispute.chargeCurrency)}
          </dd>
          {dispute.closedAt && (
            <>
              <dt>{t('payments.col.status')}</dt>
              <dd>{t('payments.dispute.decided', { date: fmt.dateMedium(dispute.closedAt) })}</dd>
            </>
          )}
        </dl>
        {dispute.evidenceNote !== null && (
          <section aria-labelledby="dispute-evidence-h" className="stack stack--xs">
            <h3 id="dispute-evidence-h" className="af-eyebrow">
              {t('payments.dispute.evidence')}
            </h3>
            {dispute.respondedAt && (
              <p className="muted small">
                {dispute.respondedByName
                  ? t('payments.dispute.responded', { date: fmt.dateTime(dispute.respondedAt), name: dispute.respondedByName })
                  : t('payments.dispute.respondedNoName', { date: fmt.dateTime(dispute.respondedAt) })}
              </p>
            )}
            <p style={{ whiteSpace: 'pre-wrap' }}>{dispute.evidenceNote}</p>
          </section>
        )}
        {canRespond &&
          (manage ? (
            <form className="stack" onSubmit={(e) => e.preventDefault()}>
              <Field label={t('payments.dispute.evidence')} required hint={t('payments.dispute.evidenceHint')} error={fieldError(t, error, 'evidence')}>
                <Textarea value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={20_000} rows={8} />
              </Field>
            </form>
          ) : (
            <p className="muted small">{t('payments.dispute.readOnly')}</p>
          ))}
        <ActionError error={error} />
      </div>
    </RouteSheet>
  );
}

/** /financeiro/recebimentos/repasses/[payoutId] — one payout from the provider to the clinic's bank account. */
export function OrgPayoutOverlay({ mode, payout }: { mode: 'intercepted' | 'page'; payout: OrgPayout }) {
  const { t } = useApp();
  const fmt = useFmt();
  const st = PAYOUT_STATUS[payout.status];
  const amount = fmt.money(payout.amountCents, payout.currency);
  return (
    <RouteSheet
      mode={mode}
      parentHref="/financeiro/recebimentos#repasses"
      size="md"
      eyebrow={t('payments.payouts')}
      title={t('payments.payout.title', { amount })}
      description={payout.description}
      headerAside={<Pill tone={st?.tone ?? 'line'}>{t(st?.label ?? 'payments.payout.processing')}</Pill>}
    >
      <div className="stack stack--lg">
        {payout.status === 'failed' && <Notice tone="danger">{t('payments.payout.failedBody')}</Notice>}
        <dl className="countries-formats">
          <dt>{t('payments.col.amount')}</dt>
          <dd>{amount}</dd>
          <dt>{t('payments.provider')}</dt>
          <dd>{payout.provider}</dd>
          {payout.failureReason && (
            <>
              <dt>{t('payments.payout.failure')}</dt>
              <dd>{payout.failureReason}</dd>
            </>
          )}
          {payout.paidAt && (
            <>
              <dt>{t('payments.paidAt')}</dt>
              <dd>{fmt.dateTime(payout.paidAt)}</dd>
            </>
          )}
          <dt>{t('payments.payout.created')}</dt>
          <dd>{fmt.dateTime(payout.createdAt)}</dd>
          <dt>{t('payments.payout.updated')}</dt>
          <dd>{fmt.dateTime(payout.updatedAt)}</dd>
        </dl>
      </div>
    </RouteSheet>
  );
}

/** The disputes of one charge, each opening its own sheet (law 13). */
export function ChargeDisputes({ disputes }: { disputes: readonly { id: string; status: string }[] }) {
  const { t } = useApp();
  if (!disputes.length) return null;
  return (
    <section aria-labelledby="charge-disputes-h" className="stack stack--xs">
      <h3 id="charge-disputes-h" className="af-eyebrow">
        {t('payments.chargeDisputes')}
      </h3>
      <ul className="billing-open">
        {disputes.map((d) => (
          <li key={d.id}>
            <Link href={disputeHref(d.id)}>{t('payments.dispute.open')}</Link>
            <Pill tone={DISPUTE_STATUS[d.status]?.tone ?? 'line'}>{t(DISPUTE_STATUS[d.status]?.label ?? 'payments.dispute.closed')}</Pill>
          </li>
        ))}
      </ul>
    </section>
  );
}
