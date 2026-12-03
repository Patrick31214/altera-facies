'use client';

import { Button, Field, NumberInput, Pill, Select, Skeleton, Textarea, Timeline, useToast } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ExpiryBadge, KindPill, LotStatusPill } from './Badges';
import { failure, fieldMessage, hasFieldErrors } from './errors';
import { calendarDate, instant, money, unitLabel, withUnit } from './format';
import { useToday } from './hooks';
import { HREF, parentOf, parseLotAction, type LotAction, type LotDetail, type Movement } from './types';
import './stock.css';

/**
 * A lot (sheet over /estoque, `/estoque/lotes/<id>`): what remains, where, until when, and every
 * movement (append-only). Adjust, discard, transfer to another unit and quarantine/recall open in
 * the same sheet (`?acao=`), each with a reason recorded in the audit log.
 */
export function LotSheet({ mode, lotId }: { mode: 'intercepted' | 'page'; lotId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(params)}
      size="lg"
      title={t('stock.lot.title')}
      description={t('stock.lot.description')}
    >
      <LotView lotId={lotId} />
    </RouteSheet>
  );
}

function LotView({ lotId }: { lotId: string }) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const today = useToday();
  const action = parseLotAction(params.get('acao'));
  const [lot, setLot] = useState<LotDetail | null>(null);

  const load = useCallback(
    () => call((api) => api.GET('/stock/lots/{lotId}', { params: { path: { lotId } } })).then(setLot),
    [call, lotId],
  );
  useEffect(() => void load().catch(() => overlay.close()), [load, overlay]);

  const setAction = (next: LotAction | null) => {
    const p = new URLSearchParams(params.toString());
    if (next) p.set('acao', next);
    else p.delete('acao');
    router.replace(`${pathname}${p.toString() ? `?${p.toString()}` : ''}`, { scroll: false });
  };

  if (!lot) return <Skeleton height={420} />;
  const canAdjust = can('stock.lot.adjust');
  const movable = lot.status === 'active' && !lot.expired && lot.remaining.value > 0;

  return (
    <div className="stock-sheet">
      <header className="stock-lot-head">
        <div className="stock-cell">
          <strong className="stock-lot-code">{lot.code}</strong>
          <Link className="stock-link" href={HREF.product(lot.productId)}>
            {lot.productName}
          </Link>
        </div>
        <div className="stock-pills">
          <KindPill kind={lot.productKind} />
          <LotStatusPill status={lot.status} expired={lot.expired} />
          <ExpiryBadge expiresOn={lot.expiresOn} today={today} />
        </div>
      </header>
      {lot.expired && lot.remaining.value > 0 && (
        <p className="stock-banner stock-banner--err">{t('stock.lot.expiredBanner')}</p>
      )}
      <dl className="stock-facts">
        <div>
          <dt>{t('stock.lot.remaining')}</dt>
          <dd>{withUnit(t, lot.remaining.value, lot.remaining.unit, locale)}</dd>
        </div>
        <div>
          <dt>{t('stock.lot.sealed')}</dt>
          <dd>{t('stock.packages', { n: lot.packages })}</dd>
        </div>
        <div>
          <dt>{t('stock.lot.received')}</dt>
          <dd>{`${withUnit(t, lot.quantityReceived, lot.remaining.unit, locale)} · ${t('stock.packages', { n: lot.packagesReceived })}`}</dd>
        </div>
        <div>
          <dt>{t('stock.lot.expiresOn')}</dt>
          <dd>{calendarDate(lot.expiresOn, locale)}</dd>
        </div>
        <div>
          <dt>{t('stock.lot.location')}</dt>
          <dd>{lot.location ?? t('stock.location.none')}</dd>
        </div>
        <div>
          <dt>{t('stock.lot.unitCost')}</dt>
          <dd>
            {lot.unitCost
              ? t('stock.receive.unitCostValue', {
                  cost: money(lot.unitCost, locale),
                  unit: unitLabel(t, lot.remaining.unit),
                })
              : '—'}
          </dd>
        </div>
        <div>
          <dt>{t('stock.lot.receivedAt')}</dt>
          <dd>{instant(lot.receivedAt, locale)}</dd>
        </div>
      </dl>

      {canAdjust && !action && (
        <div className="stock-actions">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setAction('ajustar')}
            disabled={lot.status === 'discarded'}
          >
            {t('stock.lot.action.ajustar')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setAction('descartar')}
            disabled={lot.remaining.value <= 0}
          >
            {t('stock.lot.action.descartar')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setAction('transferir')}
            disabled={!movable || lot.packages < 1}
          >
            {t('stock.lot.action.transferir')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setAction('status')}
            disabled={lot.status === 'depleted' || lot.status === 'discarded'}
          >
            {t('stock.lot.action.status')}
          </Button>
        </div>
      )}
      {canAdjust && action && <LotActionForm lot={lot} action={action} onCancel={() => setAction(null)} />}

      <section className="stock-subsection" aria-labelledby="lot-movements">
        <h3 id="lot-movements" className="stock-subtitle">
          {t('stock.lot.movements')}
        </h3>
        {lot.movements.length === 0 ? (
          <p className="small muted">{t('stock.lot.noMovements')}</p>
        ) : (
          <Timeline
            density="compact"
            items={lot.movements.map((m) => movementItem(m, lot.remaining.unit, t, locale))}
          />
        )}
        <p className="small muted">{t('stock.lot.appendOnly')}</p>
      </section>
    </div>
  );
}

const MOVEMENT_KINDS = [
  'receipt',
  'application',
  'adjustment',
  'transfer_in',
  'transfer_out',
  'discard',
  'expiry',
  'reversal',
] as const;

function movementItem(m: Movement, unit: string, t: ReturnType<typeof useApp>['t'], locale: string) {
  const known = (MOVEMENT_KINDS as readonly string[]).includes(m.kind);
  const signed = `${m.quantity > 0 ? '+' : ''}${withUnit(t, m.quantity, unit, locale)}`;
  return {
    id: m.id,
    time: instant(m.occurredAt, locale),
    title: `${known ? t(`stock.movement.${m.kind as (typeof MOVEMENT_KINDS)[number]}`) : m.kind} · ${signed}`,
    subtitle: m.reason ?? undefined,
    state: m.quantity < 0 ? ('done' as const) : ('current' as const),
    status:
      m.packages !== 0 ? (
        <Pill size="sm" tone="line">
          {t('stock.movement.packages', { n: m.packages })}
        </Pill>
      ) : undefined,
  };
}

function LotActionForm({
  lot,
  action,
  onCancel,
}: {
  lot: LotDetail;
  action: LotAction;
  onCancel: () => void;
}) {
  const { t, locale, session, selection } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const unit = lot.remaining.unit;
  const [amount, setAmount] = useState<number | null>(action === 'descartar' ? lot.remaining.value : null);
  const [packages, setPackages] = useState<number | null>(lot.packages > 0 ? 1 : null);
  const [toClinicId, setToClinicId] = useState('');
  const [status, setStatus] = useState<'active' | 'quarantined' | 'recalled'>(
    lot.status === 'quarantined' || lot.status === 'recalled' ? 'active' : 'quarantined',
  );
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const clinics = (
    session?.memberships.find((m) => m.organizationId === selection.orgId)?.clinics ?? []
  ).filter((c) => c.id !== lot.clinicId);

  const valid =
    reason.trim().length >= 3 &&
    (action === 'ajustar'
      ? amount !== null && amount !== 0
      : action === 'descartar'
        ? amount !== null && amount > 0 && amount <= lot.remaining.value
        : action === 'transferir'
          ? Boolean(toClinicId) && packages !== null && packages >= 1 && packages <= lot.packages
          : status !== lot.status);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const lotId = lot.id;
    try {
      if (action === 'ajustar')
        await call((api) =>
          api.POST('/stock/lots/{lotId}/adjust', {
            params: { path: { lotId } },
            body: { kind: 'adjustment', quantity: amount!, reason: reason.trim() },
          }),
        );
      else if (action === 'descartar')
        await call((api) =>
          api.POST('/stock/lots/{lotId}/adjust', {
            params: { path: { lotId } },
            body: { kind: lot.expired ? 'expiry' : 'discard', quantity: -amount!, reason: reason.trim() },
          }),
        );
      else if (action === 'transferir')
        await call((api) =>
          api.POST('/stock/lots/{lotId}/transfer', {
            params: { path: { lotId } },
            body: { toClinicId, packages: packages!, reason: reason.trim() },
          }),
        );
      else
        await call((api) =>
          api.POST('/stock/lots/{lotId}/status', {
            params: { path: { lotId } },
            body: { status, reason: reason.trim() },
          }),
        );
      overlay.closeAfterSave();
    } catch (err) {
      setError(err);
      if (!hasFieldErrors(err)) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stock-form stock-panel" onSubmit={(e) => void submit(e)} noValidate>
      <h3 className="stock-subtitle">{t(`stock.lot.action.${action}`)}</h3>
      <p className="small muted">{t(`stock.lot.actionHint.${action}`)}</p>
      {action === 'ajustar' && (
        <Field
          label={t('stock.lot.adjustQuantity', { unit: unitLabel(t, unit) })}
          hint={t('stock.lot.adjustHint', { qty: withUnit(t, lot.remaining.value, unit, locale) })}
          error={fieldMessage(t, error, 'quantity')}
        >
          <NumberInput
            value={amount}
            onValueChange={setAmount}
            decimals={3}
            min={-lot.remaining.value}
            unit={unitLabel(t, unit)}
          />
        </Field>
      )}
      {action === 'descartar' && (
        <Field
          label={t('stock.lot.discardQuantity', { unit: unitLabel(t, unit) })}
          hint={lot.expired ? t('stock.lot.discardExpiredHint') : undefined}
          error={fieldMessage(t, error, 'quantity')}
        >
          <NumberInput
            value={amount}
            onValueChange={setAmount}
            decimals={3}
            min={0}
            max={lot.remaining.value}
            unit={unitLabel(t, unit)}
          />
        </Field>
      )}
      {action === 'transferir' &&
        (clinics.length === 0 ? (
          <p className="stock-banner">{t('stock.lot.noOtherUnit')}</p>
        ) : (
          <div className="stock-form__row">
            <Field label={t('stock.lot.toUnit')} error={fieldMessage(t, error, 'toClinicId')}>
              <Select
                value={toClinicId}
                placeholder={t('stock.choose')}
                onValueChange={setToClinicId}
                options={clinics.map((c) => ({ value: c.id, label: c.name }))}
              />
            </Field>
            <Field
              label={t('stock.lot.transferPackages')}
              hint={t('stock.lot.transferHint', { n: lot.packages })}
              error={fieldMessage(t, error, 'packages')}
            >
              <NumberInput value={packages} onValueChange={setPackages} min={1} max={lot.packages} />
            </Field>
          </div>
        ))}
      {action === 'status' && (
        <Field label={t('stock.lot.newStatus')}>
          <Select
            value={status}
            onValueChange={setStatus}
            options={(['active', 'quarantined', 'recalled'] as const)
              .filter((s) => s !== lot.status)
              .map((s) => ({ value: s, label: t(`stock.lot.status.${s}`) }))}
          />
        </Field>
      )}
      <Field
        label={t('common.reason')}
        hint={t('common.reasonHint')}
        error={fieldMessage(t, error, 'reason')}
      >
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} />
      </Field>
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          variant={action === 'descartar' ? 'danger' : 'primary'}
          loading={busy}
          disabled={!valid}
        >
          {t(`stock.lot.confirm.${action}`)}
        </Button>
      </div>
    </form>
  );
}
