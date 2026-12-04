'use client';

import { Button, Card, ComingSoon, DataTable, EmptyState, Icon, Pill, useToast } from '@af/ui';
import { Gift, LinkSimple, Plus, Ticket } from '@af/ui/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { windowState } from '../format';
import { ActionError, useFmt } from '../shared';
import { useBenefit } from '../PlanStatusPill';
import { CopyField } from '../CopyField';
import type { Plan, PromoCode, PromoLink } from '../types';
import { plansHref } from './PlanEditor';

/** CÓDIGOS E LINKS PROMOCIONAIS (screen 15, right column). */
export function CodesCard({ codes, links, newCodeHref }: { codes: readonly PromoCode[]; links: readonly PromoLink[]; newCodeHref: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const fmt = useFmt();
  const benefit = useBenefit();
  const manage = can('platform.promo.manage', { kind: 'platform' });
  const live = links.filter((l) => !l.deleted && l.status === 'active');
  const [selected, setSelected] = useState<PromoLink | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const shown = selected ?? live[0] ?? null;

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('founder.promo.linkCopied'));
    } catch {
      toast.info(t('founder.promo.linkReady'));
    }
  };

  const linkFor = async (code: PromoCode) => {
    setError(null);
    const existing = live.find((l) => l.promoCodeId === code.id);
    if (existing) {
      setSelected(existing);
      await copy(existing.url);
      return;
    }
    setBusy(code.id);
    try {
      const created = await call((api) => api.POST('/founder/promo-links', { body: { promoCodeId: code.id } }));
      setSelected(created);
      router.refresh();
      await copy(created.url);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      eyebrow={t('founder.promo.codesAndLinks')}
      icon={<Icon icon={Ticket} />}
      actions={
        manage ? (
          <Button size="sm" leadingIcon={<Icon icon={Plus} />} href={newCodeHref}>
            {t('founder.promo.code')}
          </Button>
        ) : undefined
      }
    >
      <div className="stack">
        <DataTable
          caption={t('founder.promo.codesAndLinks')}
          density="compact"
          rows={codes}
          rowKey={(c) => c.id}
          getRowHref={(c) => `/founder/promocoes/codigos/${c.id}`}
          empty={<EmptyState size="compact" title={t('founder.promo.noCodes')} />}
          columns={[
            { key: 'code', header: t('founder.promo.col.code'), cell: (c) => <span className="founder-code">{c.code}</span> },
            { key: 'benefit', header: t('founder.promo.col.benefit'), cell: (c) => c.description ?? benefit(c), hideOnMobile: true },
            {
              key: 'uses',
              header: t('founder.promo.col.uses'),
              numeric: true,
              cell: (c) => (c.maxRedemptions === null ? fmt.int(c.redemptionsCount) : `${fmt.int(c.redemptionsCount)}/${fmt.int(c.maxRedemptions)}`),
            },
            { key: 'valid', header: t('founder.promo.col.validity'), cell: (c) => (c.validUntil ? fmt.date(c.validUntil) : t('founder.promo.noEnd')) },
            {
              key: 'link',
              header: <span className="visually-hidden">{t('founder.promo.col.link')}</span>,
              align: 'end',
              cell: (c) =>
                manage || live.some((l) => l.promoCodeId === c.id) ? (
                  <Button
                    size="sm"
                    variant={live.some((l) => l.promoCodeId === c.id) ? 'primary' : 'ghost'}
                    leadingIcon={<Icon icon={LinkSimple} />}
                    loading={busy === c.id}
                    aria-label={t('founder.promo.linkFor', { code: c.code })}
                    onClick={() => void linkFor(c)}
                  >
                    {t('founder.promo.link')}
                  </Button>
                ) : null,
            },
          ]}
        />
        <ActionError error={error} />
        {shown ? (
          <div className="stack">
            <CopyField label={t('founder.promo.linkField', { code: shown.code })} value={shown.url} />
            {manage && (
              <Link className="founder-link small" href={`/founder/promocoes/links/novo?codigo=${shown.promoCodeId}`}>
                {t('founder.promo.newTaggedLink')}
              </Link>
            )}
          </div>
        ) : (
          <p className="muted small">{t('founder.promo.noLinksYet')}</p>
        )}
      </div>
    </Card>
  );
}

/** PLANOS PROMOCIONAIS: promotional plans by window (active, scheduled, ended). */
export function PromoPlansCard({ plans, view }: { plans: readonly Plan[]; view: 'atuais' | 'arquivados' | 'lixeira' }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const promos = plans.filter((p) => p.visibility === 'promotional' && !p.deleted);
  const tone = { active: 'ok', scheduled: 'toxin', ended: 'line' } as const;
  const label = { active: 'founder.promo.window.active', scheduled: 'founder.promo.window.scheduled', ended: 'founder.promo.window.ended', draft: 'founder.promo.window.draft' } as const;
  return (
    <Card
      eyebrow={t('founder.promo.promoPlans')}
      icon={<Icon icon={Gift} />}
      actions={
        can('platform.plan.manage', { kind: 'platform' }) ? (
          <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Plus} />} href="/founder/planos/promocao/nova">
            {t('founder.promo.promotion')}
          </Button>
        ) : undefined
      }
    >
      {promos.length === 0 ? (
        <p className="muted small">{t('founder.promo.noPromoPlans')}</p>
      ) : (
        <ul className="founder-promo-plans">
          {promos.map((p) => {
            const state = p.status === 'draft' ? 'draft' : p.status === 'archived' ? 'ended' : windowState(p.availableFrom, p.availableUntil);
            const base = plans.find((b) => b.id === p.basePlanId);
            return (
              <li key={p.id}>
                <Pill size="sm" tone={state === 'draft' ? 'warn' : tone[state]}>
                  {t(label[state])}
                </Pill>
                <Link className="founder-link" href={plansHref(p.status === 'archived' ? 'arquivados' : view === 'lixeira' ? 'atuais' : view, p.id)}>
                  <span>
                    <strong>{p.name}</strong>
                    {' · '}
                    {base
                      ? t('founder.promo.basedOn', { base: base.name, price: fmt.money(p.priceMonthlyCents) })
                      : t('founder.plan.perMonth', { price: fmt.money(p.priceMonthlyCents) })}
                  </span>
                </Link>
                <span className="muted small">
                  {state === 'ended'
                    ? t('founder.promo.adoptions', { count: fmt.int(p.liveSubscriptions) })
                    : p.availableFrom || p.availableUntil
                      ? p.availableFrom && p.availableUntil
                        ? `${fmt.date(p.availableFrom)} – ${fmt.date(p.availableUntil)}`
                        : p.availableUntil
                          ? t('founder.promo.until', { date: fmt.date(p.availableUntil) })
                          : t('founder.promo.from', { date: fmt.date(p.availableFrom ?? '') })
                      : t('founder.promo.noWindow')}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/**
 * RECOMPENSA POR INDICAÇÃO (screen 15: "clínica indica clínica · 1 mês grátis", "paciente indica
 * paciente · R$ 50 em crédito"). The reward engine is not built: how a free month is granted on
 * the platform's billing and who funds a patient's credit are open product decisions (see the
 * Build 4 report). "Em breve" stays honest (law 14) and points to what works today: clinics that
 * refer clinics are paid through the affiliate programme.
 */
export function ReferralCard() {
  const { t, can } = useApp();
  return (
    <Card eyebrow={t('founder.promo.referral')} icon={<Icon icon={Gift} />}>
      <ComingSoon variant="card" description={t('founder.promo.referralSoon')} />
      {can('platform.partner.read', { kind: 'platform' }) && (
        <Button size="sm" variant="ghost" href="/founder/afiliados">
          {t('founder.promo.referralAffiliates')}
        </Button>
      )}
    </Card>
  );
}
