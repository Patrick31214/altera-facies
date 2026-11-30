'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, Icon, Modal, Pill, TextInput, Textarea, useToast, type IsoDate, type PillTone } from '@af/ui';
import { Copy } from '@phosphor-icons/react';
import { useMemo, useState, type ReactNode } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useOverlay } from '@/components/overlay/RouteOverlay';
import type { MessageKey, TFunction } from '@/i18n';
import { useApp } from '@/lib/app-context';
import * as f from './format';
import type { Plan } from './types';

/** Locale-bound formatters for client components. */
export function useFmt() {
  const { locale } = useApp();
  return useMemo(
    () => ({
      locale,
      money: (cents: number, currency?: string) => f.money(cents, locale, currency),
      moneyCompact: (cents: number, currency?: string) => f.moneyCompact(cents, locale, currency),
      pct: (bp: number, digits?: number) => f.percentBp(bp, locale, digits),
      signedPct: (bp: number) => f.signedPercentBp(bp, locale),
      int: (n: number) => f.integer(n, locale),
      date: (iso: string) => f.dateShort(iso, locale),
      dateMedium: (iso: string) => f.dateMedium(iso, locale),
      dateTime: (iso: string) => f.dateTime(iso, locale),
      time: (iso: string) => f.timeOfDay(iso, locale),
      month: (m: string) => f.monthLabel(m, locale),
    }),
    [locale],
  );
}

/** Field-level validation codes the API returns, as readable messages. */
const FIELD_CODES: Record<string, MessageKey> = {
  'validation.required': 'founder.err.required',
  must_be_after_available_from: 'founder.err.untilAfterFrom',
  must_be_after_valid_from: 'founder.err.untilAfterFrom',
  unknown_plan: 'founder.err.unknownPlan',
  self_reference: 'founder.err.selfReference',
  below_current_redemptions: 'founder.err.belowRedemptions',
  'validation.cnpj': 'founder.err.cnpj',
  'validation.email': 'founder.err.email',
  unknown_entitlement: 'founder.err.invalid',
  unknown_meter: 'founder.err.invalid',
  // Build 4 — countries
  'validation.tax_id': 'countries.err.tax_id',
  'validation.tax_id_type': 'countries.err.tax_id_type',
  'validation.postal_code': 'countries.err.postal_code',
  'validation.region': 'countries.err.region',
  'validation.provider': 'countries.err.provider',
  'validation.time_zone': 'countries.err.time_zone',
  'validation.phone': 'founder.err.invalid',
  'validation.cpf': 'founder.err.invalid',
};

/** The message for one field of a validation_failed error (or undefined). */
export function fieldError(t: TFunction, error: unknown, ...paths: string[]): string | undefined {
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return undefined;
  for (const p of paths) {
    const code = error.fields[p];
    if (code) return t(FIELD_CODES[code] ?? 'founder.err.invalid');
  }
  return undefined;
}

/** Conflict reasons with a specific explanation; everything else falls back to the API's message. */
const REASONS: Record<string, MessageKey> = {
  has_live_subscriptions: 'founder.err.hasLiveSubscriptions',
  already_deleted: 'founder.err.alreadyDeleted',
  not_deleted: 'founder.err.notDeleted',
  not_archivable: 'founder.err.notArchivable',
  not_archived: 'founder.err.notArchived',
  deleted: 'founder.err.deletedRecord',
  organization_has_live_subscription: 'founder.err.orgHasSubscription',
  canceled: 'founder.err.subscriptionCanceled',
  exhausted: 'founder.err.promoExhausted',
  unknown_link: 'founder.err.unknownLink',
  link_code_mismatch: 'founder.err.linkCodeMismatch',
};

export function ActionError({ error }: { error: unknown }) {
  const { t } = useApp();
  if (!error) return null;
  if (error instanceof ApiError) {
    const reason = typeof error.details.reason === 'string' ? error.details.reason : null;
    const key = reason ? REASONS[reason] : undefined;
    if (key) {
      const count = typeof error.details.count === 'number' ? error.details.count : 0;
      return (
        <p role="alert" className="af-error-text">
          {t(key, { count })}
          {error.requestId ? <span className="af-error-text__id"> {t('common.requestId', { id: error.requestId })}</span> : null}
        </p>
      );
    }
    if (error.code === 'already_exists') {
      return (
        <p role="alert" className="af-error-text">
          {t('founder.err.codeTaken')}
        </p>
      );
    }
  }
  return <ErrorText error={error} />;
}

/**
 * Confirmation with a required reason (law 16: recorded in the audit log). Used for delete,
 * pause, suspend, cancel and the kill switch.
 */
export function ReasonModal({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  danger = false,
  note,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  note?: ReactNode;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const { t } = useApp();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = reason.trim().length >= 3;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      setReason('');
      onOpenChange(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setError(null);
          setReason('');
        }
        onOpenChange(o);
      }}
      size="sm"
      role={danger ? 'alertdialog' : 'dialog'}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} disabled={!valid} onClick={() => void submit()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('common.reason')} hint={t('common.reasonHint')} required error={fieldError(t, error, 'reason')}>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} />
        </Field>
        {note && <p className="muted small">{note}</p>}
        <ActionError error={error} />
      </form>
    </Modal>
  );
}

/** A read-only field with a copy button (promo links, invitation links). */
export function CopyField({ label, value, hideLabel }: { label: string; value: string; hideLabel?: boolean }) {
  const { t } = useApp();
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t('common.copied'));
    } catch {
      toast.error(t('founder.err.copy'));
    }
  };
  return (
    <Field label={label} hideLabel={hideLabel}>
      <TextInput
        readOnly
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        trailing={
          <Button size="sm" variant="primary" leadingIcon={<Icon icon={Copy} />} onClick={() => void copy()}>
            {t('common.copy')}
          </Button>
        }
      />
    </Field>
  );
}

export function planStatusPill(t: TFunction, plan: Pick<Plan, 'status' | 'visibility' | 'deleted'>): { tone: PillTone; label: string } {
  if (plan.deleted) return { tone: 'line', label: t('founder.plan.status.deleted') };
  if (plan.status === 'archived') return { tone: 'line', label: t('founder.plan.status.archived') };
  if (plan.status === 'draft') return { tone: 'warn', label: t('founder.plan.status.draft') };
  if (plan.visibility === 'promotional') return { tone: 'toxin', label: t('founder.plan.status.promotional') };
  if (plan.visibility === 'hidden') return { tone: 'neutral', label: t('founder.plan.status.hidden') };
  return { tone: 'ok', label: t('founder.plan.status.active') };
}

export function PlanStatusPill({ plan }: { plan: Pick<Plan, 'status' | 'visibility' | 'deleted'> }) {
  const { t } = useApp();
  const s = planStatusPill(t, plan);
  return (
    <Pill tone={s.tone} size="sm">
      {s.label}
    </Pill>
  );
}

/** The benefit of a promo code in words ("30% por 3 meses", "R$ 50 no 1º ciclo"). */
export function useBenefit() {
  const { t } = useApp();
  const fmt = useFmt();
  return (c: { discountKind: 'percent' | 'fixed'; percentBp: number | null; amountOffCents: number | null; durationCycles: number | null }) => {
    const amount = c.discountKind === 'percent' ? fmt.pct(c.percentBp ?? 0) : fmt.money(c.amountOffCents ?? 0);
    if (c.durationCycles === null) return t('founder.promo.benefitForever', { amount });
    return t(c.durationCycles === 1 ? 'founder.promo.benefitOne' : 'founder.promo.benefitCycles', { amount, cycles: c.durationCycles });
  };
}

/**
 * Keyset paging over a server-rendered first page: "Carregar mais" appends the next page. When the
 * first page changes (filters in the URL, a refresh after a save) the appended pages are dropped.
 */
export function usePaged<T>(first: { items: readonly T[]; nextCursor: string | null }, fetchPage: (cursor: string) => Promise<{ items: readonly T[]; nextCursor: string | null }>) {
  const [state, setState] = useState({ source: first, extra: [] as readonly T[], cursor: first.nextCursor });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  let current = state;
  if (state.source !== first) {
    current = { source: first, extra: [], cursor: first.nextCursor };
    setState(current);
  }
  const more = async () => {
    if (!current.cursor || loading) return;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchPage(current.cursor);
      setState((s) => (s.source === first ? { ...s, extra: [...s.extra, ...page.items], cursor: page.nextCursor } : s));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  };
  return { rows: [...first.items, ...current.extra], nextCursor: current.cursor, loadMore: more, loadingMore: loading, error };
}

/** Gives overlay content and footers access to the route overlay (close, closeAfterSave). */
export function WithOverlay({ children }: { children: (overlay: ReturnType<typeof useOverlay>) => ReactNode }) {
  return <>{children(useOverlay())}</>;
}

export type { IsoDate };
