'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, Skeleton, useToast } from '@af/ui';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { RouteModal, useOverlay } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { errorText, P, useMktFormat } from './shared';
import { campaignHref, segmentHref, type Blocker, type Campaign, type Estimate } from './types';
import './marketing.css';

/** Where each blocker is fixed (law 13); null when only the platform or time can fix it. */
function blockerHref(b: Blocker, c: Campaign): string | null {
  switch (b) {
    case 'channel_not_connected':
      return '/mensagens/configuracoes?secao=canal';
    case 'template_unavailable':
      return '/mensagens/configuracoes?secao=modelos';
    case 'no_recipients':
    case 'segment_archived':
      return segmentHref(c.segmentId);
    default:
      return null;
  }
}

/**
 * Review and confirm (modal over the campaign): who receives it, who was left out and why, who pays,
 * the cost at the country's price, and what blocks it. Nothing is sent until a person holding
 * "confirm sending" ticks the confirmation and confirms (step-up); the server checks again that the
 * content, the audience and the amount are still what this person saw (law 15).
 */
export function ReviewModal({ mode, campaignId }: { mode: 'intercepted' | 'page'; campaignId: string }) {
  const { t } = useApp();
  return (
    <RouteModal
      mode={mode}
      parentHref={campaignHref(campaignId)}
      size="md"
      title={t('marketing.review.title')}
      eyebrow={t('marketing.title')}
    >
      <ReviewBody campaignId={campaignId} />
    </RouteModal>
  );
}

function ReviewBody({ campaignId }: { campaignId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const overlay = useOverlay();
  const f = useMktFormat();
  const [c, setC] = useState<Campaign | null>(null);
  const [e, setE] = useState<Estimate | null>(null);
  const [missing, setMissing] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const path = { params: { path: { campaignId } } };

  const load = useCallback(
    () =>
      Promise.all([
        call((api) => api.GET('/marketing/campaigns/{campaignId}', { params: { path: { campaignId } } })),
        call((api) =>
          api.GET('/marketing/campaigns/{campaignId}/estimate', { params: { path: { campaignId } } }),
        ),
      ]).then(
        ([campaign, estimate]) => {
          setC(campaign);
          setE(estimate);
        },
        (err: unknown) => {
          if (err instanceof ApiError && (err.status === 403 || err.status === 404)) setMissing(true);
          else toast.error(errorText(t, err));
        },
      ),
    [call, campaignId, t, toast],
  );
  useEffect(() => void load(), [load]);

  const confirm = async () => {
    if (!e) return;
    setBusy(true);
    try {
      await call((api) =>
        api.POST('/marketing/campaigns/{campaignId}/confirm', {
          ...path,
          body: {
            contentHash: e.contentHash,
            expectedRecipients: e.recipients,
            expectedAmountCents: e.amountCents,
          },
        }),
      );
      overlay.closeAfterSave(t('marketing.review.confirmed'));
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === 'conflict' &&
        (err.details.reason === 'estimate_changed' || err.details.reason === 'content_changed')
      ) {
        setChanged(true);
        setAgreed(false);
        await load();
      }
      toast.error(errorText(t, err));
    } finally {
      setBusy(false);
    }
  };

  if (missing) return <p>{t('marketing.err.notFound')}</p>;
  if (!c || !e) return <Skeleton height={320} />;
  if (c.status !== 'in_review')
    return (
      <p className="mkt-note">
        {t('marketing.review.notInReview')}{' '}
        <Link href={campaignHref(c.id)}>{t('marketing.review.backToCampaign')}</Link>
      </p>
    );

  const excluded = Object.entries(e.excluded).filter(([, n]) => n > 0);
  const blocked = e.blockers.length > 0;
  const money = f.money(e.amountCents, e.currency);

  return (
    <div className="mkt-form">
      {changed && (
        <p className="mkt-note" data-tone="warn">
          {t('marketing.review.changed')}
        </p>
      )}
      <p className="mkt-row__title">{c.name}</p>
      <p className="mkt-muted">
        {t(`marketing.channel.${c.channel}`)} · {c.segmentName}
        {c.scheduledAt
          ? ` · ${t('marketing.campaign.scheduledFor', { date: f.dateTime(c.scheduledAt) })}`
          : ` · ${t('marketing.review.asap')}`}
      </p>

      <table className="mkt-table">
        <caption className="visually-hidden">{t('marketing.review.audience')}</caption>
        <tbody>
          <tr>
            <th scope="row">{t('marketing.review.matched')}</th>
            <td>{f.num(e.matched)}</td>
          </tr>
          {excluded.map(([reason, n]) => (
            <tr key={reason}>
              <th scope="row">
                {t('marketing.review.excludedBy', { reason: t(`marketing.reason.${reason}` as MessageKey) })}
              </th>
              <td>−{f.num(n)}</td>
            </tr>
          ))}
          <tr>
            <th scope="row">
              <strong>{t('marketing.review.recipients')}</strong>
            </th>
            <td>
              <strong>{f.num(e.recipients)}</strong>
            </td>
          </tr>
        </tbody>
      </table>

      <div className="mkt-cost" role="group" aria-label={t('marketing.review.cost')}>
        <span className="mkt-muted">{t('marketing.review.cost')}</span>
        <span className="mkt-cost__amount">{money}</span>
        <span className="mkt-muted">
          {e.payer === 'clinic_platform' && e.priced
            ? t('marketing.review.unitPrice', {
                price: f.money(e.unitPriceCents, e.currency),
                per: f.num(e.perQuantity),
              })
            : t(`marketing.payer.${e.payer}`)}
        </span>
        {e.payer === 'clinic_platform' && (
          <span className="mkt-muted">{t('marketing.payer.clinic_platform')}</span>
        )}
      </div>

      {blocked && (
        <ul className="mkt-list" aria-label={t('marketing.review.blockers')}>
          {e.blockers.map((b) => {
            const href = blockerHref(b, c);
            return (
              <li key={b} className="mkt-note" data-tone="err">
                {t(`marketing.blocker.${b}`)} {href && <Link href={href}>{t('marketing.review.fix')}</Link>}
              </li>
            );
          })}
        </ul>
      )}

      {!can(P.send) ? (
        <p className="mkt-note">{t('marketing.review.noPermission')}</p>
      ) : (
        <>
          <Checkbox
            checked={agreed}
            disabled={blocked}
            onCheckedChange={setAgreed}
            label={t('marketing.review.agree', { n: f.num(e.recipients), amount: money })}
            description={t('marketing.review.agreeHint')}
          />
          <div className="mkt-actions">
            <Button disabled={!agreed || blocked} loading={busy} onClick={() => void confirm()}>
              {t('marketing.review.confirm')}
            </Button>
            <Button variant="ghost" onClick={() => overlay.close()}>
              {t('common.cancel')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
