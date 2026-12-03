'use client';

import { ApiError } from '@af/sdk';
import { Button, PillTabs } from '@af/ui';
import { usePathname, useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import type { MessageKey, TFunction } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { BLOCKERS, type Evidence } from './types';

/** Permission keys the pages check to hide what the server would refuse anyway (law 4). */
export const P = {
  insightRead: 'marketing.insight.read',
  insightManage: 'marketing.insight.manage',
  settings: 'marketing.settings.manage',
  ai: 'marketing.ai.use',
  segmentRead: 'marketing.segment.read',
  segmentManage: 'marketing.segment.manage',
  audience: 'marketing.audience.read',
  prefRead: 'marketing.preference.read',
  prefManage: 'marketing.preference.manage',
  campaignRead: 'marketing.campaign.read',
  campaignWrite: 'marketing.campaign.write',
  send: 'marketing.campaign.send',
  stop: 'marketing.campaign.stop',
} as const;

const TABS = [
  { value: 'insights', href: '/marketing', label: 'marketing.tab.insights', perm: P.insightRead },
  {
    value: 'campaigns',
    href: '/marketing/campanhas',
    label: 'marketing.tab.campaigns',
    perm: P.campaignRead,
  },
  { value: 'segments', href: '/marketing/publicos', label: 'marketing.tab.segments', perm: P.segmentRead },
] as const satisfies readonly { value: string; href: string; label: MessageKey; perm: string }[];

/** The three areas of the module (each its own page, so the tab lives in the URL: law 11). */
export function MarketingTabs({ current }: { current: (typeof TABS)[number]['value'] }) {
  const { t, can } = useApp();
  const router = useRouter();
  const items = TABS.filter((x) => can(x.perm)).map((x) => ({ value: x.value, label: t(x.label) }));
  if (items.length < 2) return null;
  return (
    <div className="mkt-nav">
      <PillTabs
        aria-label={t('marketing.title')}
        items={items}
        value={current}
        onValueChange={(v) => {
          const tab = TABS.find((x) => x.value === v);
          if (tab) router.push(tab.href);
        }}
      />
    </div>
  );
}

/** Top bar actions of every marketing page: the settings sheet (over the current page) and the shell's. */
export function MarketingTopActions() {
  const { t, can } = useApp();
  return (
    <>
      {can(P.insightRead) && (
        <Button href="/marketing/configuracoes" variant="ghost" size="sm">
          {t('marketing.settings.open')}
        </Button>
      )}
      <ClinicTopActions />
    </>
  );
}

/** True while the URL is the list page itself (an overlay closed): the list reloads then. */
export function useAtPath(path: string): boolean {
  return usePathname() === path;
}

const REASONS: readonly string[] = [
  ...BLOCKERS,
  'segment_in_use',
  'estimate_changed',
  'content_changed',
  'no_marketing_template',
];

/** A readable message for an API error of this module (conflict reasons and spend guards have their own). */
export function errorText(t: TFunction, e: unknown): string | undefined {
  if (!(e instanceof ApiError)) return undefined;
  if (e.code === 'spend_paused') return t('marketing.blocker.spend_paused');
  if (e.code === 'spend_limit_reached') return t('marketing.blocker.spend_limit_reached');
  if (e.code === 'conflict') {
    const reason = typeof e.details.reason === 'string' ? e.details.reason : '';
    if (REASONS.includes(reason)) return t(reasonKey(reason));
  }
  if (e.code === 'invalid_state') return t('marketing.err.invalidState');
  if (e.code === 'validation_failed') return t('marketing.err.validation');
  if (e.code === 'permission_denied') return t('marketing.err.denied');
  if (e.code === 'not_found') return t('marketing.err.notFound');
  return e.message;
}

function reasonKey(reason: string): MessageKey {
  return (BLOCKERS as readonly string[]).includes(reason)
    ? (`marketing.blocker.${reason}` as MessageKey)
    : (`marketing.err.${reason}` as MessageKey);
}

const FIELD: Record<string, MessageKey> = {
  'validation.required': 'marketing.err.required',
  'validation.range': 'marketing.err.range',
  'validation.after_start': 'marketing.err.afterStart',
  'marketing.unknown_variable': 'marketing.err.unknownVariable',
  'marketing.template_unavailable': 'marketing.blocker.template_unavailable',
  'marketing.segment_other_unit': 'marketing.err.segmentOtherUnit',
};

/** The message for one field of a validation error (or undefined). */
export function fieldText(t: TFunction, e: unknown, ...paths: string[]): string | undefined {
  if (!(e instanceof ApiError) || e.code !== 'validation_failed') return undefined;
  for (const p of paths) {
    const code = e.fields[p];
    if (code) return t(FIELD[code] ?? 'marketing.err.invalid');
  }
  return undefined;
}

/** Locale formatting for the module's figures (money in minor units, rates already in percent). */
export function useMktFormat() {
  const { locale } = useApp();
  return useMemo(() => {
    const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    const pct = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    const date = new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', year: 'numeric' });
    const dateTime = new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    const money = (cents: number, currency: string) =>
      new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 2 }).format(
        cents / 100,
      );
    return {
      num: (n: number) => num.format(n),
      pct: (n: number) => pct.format(n / 100),
      money,
      date: (iso: string) => date.format(new Date(iso)),
      /** A local date (YYYY-MM-DD) without moving it across time zones. */
      day: (d: string) => date.format(new Date(`${d}T12:00:00Z`)),
      dateTime: (iso: string) => dateTime.format(new Date(iso)),
    };
  }, [locale]);
}

export type MktFormat = ReturnType<typeof useMktFormat>;

/** One evidence figure, formatted by its kind. */
export function evidenceValue(f: MktFormat, t: TFunction, e: Evidence): string {
  switch (e.format) {
    case 'percent':
      return f.pct(e.value);
    case 'days':
      return t('marketing.unit.days', { n: f.num(e.value) });
    case 'hours':
      return t('marketing.unit.hours', { n: f.num(e.value) });
    case 'money':
      return e.currency ? f.money(e.value, e.currency) : f.num(e.value / 100);
    default:
      return f.num(e.value);
  }
}
