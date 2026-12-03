'use client';

import {
  AreaChart,
  Button,
  Checkbox,
  Field,
  KpiTile,
  NumberInput,
  Pill,
  Select,
  Skeleton,
  TextInput,
  useToast,
} from '@af/ui';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { ExpiryBadge, KindPill, StockStatusPill } from './Badges';
import { failure, fieldMessage, hasFieldErrors } from './errors';
import { calendarDate, money, quantity, shortDate, unitLabel, withUnit } from './format';
import { LotPicker } from './LotPicker';
import { RulesPanel } from './RulesPanel';
import {
  HREF,
  PRODUCT_KINDS,
  STOCK_UNITS,
  parentOf,
  type Forecast,
  type Product,
  type ProductKind,
  type StockUnit,
  type Supplier,
} from './types';
import './stock.css';

/** Substances the clinic flags (allergy blocks, the hyaluronidase rule); others are kept as they are. */
const SUBSTANCES = [
  'hyaluronic_acid',
  'botulinum_toxin',
  'lidocaine',
  'hyaluronidase',
  'poly_l_lactic_acid',
  'calcium_hydroxylapatite',
  'polycaprolactone',
  'polynucleotides',
] as const;

/**
 * A catalog product (sheet over /estoque): its details, and in the current unit its stock,
 * consumption history and days-left forecast, the lot to use first (FEFO), the reorder rules and
 * the suppliers that provide it. `productId` absent: a new product.
 */
export function ProductSheet({ mode, productId }: { mode: 'intercepted' | 'page'; productId?: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(params)}
      size={productId ? 'lg' : 'md'}
      title={productId ? t('stock.product.title') : t('stock.product.newTitle')}
      description={productId ? undefined : t('stock.product.newDescription')}
    >
      {productId ? <ProductView productId={productId} /> : <ProductForm product={null} />}
    </RouteSheet>
  );
}

function ProductView({ productId }: { productId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const [product, setProduct] = useState<Product | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const toast = useToast();
  const load = useCallback(
    () =>
      call((api) => api.GET('/products/{productId}', { params: { path: { productId } } })).then(setProduct),
    [call, productId],
  );
  useEffect(() => void load().catch(() => overlay.close()), [load, overlay]);
  if (!product) return <Skeleton height={480} />;

  const restore = async () => {
    setRestoring(true);
    try {
      await call((api) =>
        api.POST('/products/{productId}/restore', { params: { path: { productId } }, body: {} }),
      );
      overlay.closeAfterSave(t('stock.product.restored'));
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="stock-sheet">
      <header className="stock-lot-head">
        <div className="stock-cell">
          <strong className="stock-lot-code">{product.name}</strong>
          {(product.manufacturer || product.registration) && (
            <span className="small muted">
              {[product.manufacturer, product.registration].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
        <div className="stock-pills">
          <KindPill kind={product.kind} />
          {product.archived ? (
            <Pill size="sm" tone="line">
              {t('stock.product.archived')}
            </Pill>
          ) : !product.active ? (
            <Pill size="sm" tone="neutral">
              {t('stock.product.inactive')}
            </Pill>
          ) : null}
        </div>
      </header>
      {product.archived ? (
        <>
          <p className="stock-banner">
            {t('stock.product.archivedBanner', { reason: product.archivedReason ?? '—' })}
          </p>
          {can('stock.product.archive') && (
            <div className="stock-actions">
              <Button size="sm" loading={restoring} onClick={() => void restore()}>
                {t('common.restore')}
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          {can('stock.lot.read') && <UnitStock product={product} />}
          {can('stock.rule.manage') && <RulesPanel product={product} />}
          {can('purchasing.supplier.read') && <ProductSuppliers productId={product.id} />}
          {can('stock.product.manage') && (
            <details className="stock-panel">
              <summary className="stock-subtitle">{t('stock.product.editDetails')}</summary>
              <ProductForm product={product} />
            </details>
          )}
          {can('stock.product.archive') && (
            <div className="stock-actions stock-actions--end">
              <Button size="sm" variant="quiet" onClick={() => setArchiving(true)}>
                {t('stock.product.archive')}
              </Button>
            </div>
          )}
          <ReasonModal
            open={archiving}
            onOpenChange={setArchiving}
            title={t('stock.product.archiveTitle')}
            description={t('stock.product.archiveDescription')}
            confirmLabel={t('stock.product.archive')}
            danger
            onConfirm={async (reason) => {
              await call((api) =>
                api.POST('/products/{productId}/archive', {
                  params: { path: { productId } },
                  body: { reason },
                }),
              );
              setArchiving(false);
              overlay.closeAfterSave(t('stock.product.archivedToast'));
            }}
          />
        </>
      )}
    </div>
  );
}

/** Stock of the product in the current unit: figures, consumption chart, FEFO projection of its lots. */
function UnitStock({ product }: { product: Product }) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const [days, setDays] = useState<number | null>(null);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [failed, setFailed] = useState(false);
  const [lotId, setLotId] = useState('');
  useEffect(() => {
    let live = true;
    call((api) =>
      api.GET('/stock/products/{productId}/forecast', {
        params: { path: { productId: product.id }, query: days ? { days } : {} },
      }),
    ).then(
      (r) => live && setForecast(r),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [call, product.id, days]);
  const pickLot = useCallback((id: string) => setLotId(id), []);
  if (failed) return null;
  if (!forecast) return <Skeleton height={260} />;
  const p = forecast.product;
  const unit = p.stockUnit;
  const today = forecast.series[forecast.series.length - 1]?.date ?? '';
  return (
    <section className="stock-subsection" aria-labelledby="product-stock">
      <div className="stock-subsection__head">
        <h3 id="product-stock" className="stock-subtitle">
          {t('stock.product.inUnit')}
        </h3>
        <StockStatusPill status={p.status} />
      </div>
      <div className="stock-kpis stock-kpis--sheet">
        <KpiTile
          label={t('stock.product.usable')}
          value={withUnit(t, p.usable, unit, locale)}
          caption={t('stock.packages', { n: quantity(p.usablePackages, locale, 2) })}
        />
        <KpiTile
          label={t('stock.col.daysLeft')}
          value={
            p.daysLeft === null ? '—' : p.daysLeftCapped ? t('stock.daysLeft.capped') : Math.floor(p.daysLeft)
          }
          caption={
            forecast.runsOutOn
              ? t('stock.product.runsOut', { date: calendarDate(forecast.runsOutOn, locale) })
              : t('stock.daysLeft.noUse')
          }
          captionTone={p.daysLeft !== null && p.daysLeft < 30 ? 'warn' : 'muted'}
        />
        <KpiTile
          label={t('stock.product.dailyUse')}
          value={withUnit(t, p.dailyUse, unit, locale)}
          caption={t('stock.product.window', { n: forecast.windowDays })}
        />
        <KpiTile
          label={t('stock.product.waste')}
          value={withUnit(t, p.waste, unit, locale)}
          caption={t('stock.product.wasteCaption')}
          captionTone={p.waste > 0 ? 'warn' : 'muted'}
        />
      </div>
      <div className="stock-toolbar">
        <Select
          size="sm"
          aria-label={t('stock.product.windowLabel')}
          value={String(forecast.windowDays)}
          onValueChange={(v) => setDays(Number(v))}
          options={[30, 60, 90, 180, 365].map((n) => ({
            value: String(n),
            label: t('stock.product.window', { n }),
          }))}
        />
        <span className="small muted">
          {t('stock.product.consumed', { qty: withUnit(t, forecast.consumed, unit, locale) })}
        </span>
      </div>
      <AreaChart
        title={t('stock.product.chartTitle', { unit: unitLabel(t, unit) })}
        data={forecast.series.map((d) => ({ label: shortDate(d.date, locale), value: d.used }))}
        formatValue={(v) => withUnit(t, v, unit, locale)}
        height={160}
      />
      {forecast.projection.length > 0 && (
        <table className="stock-mini-table">
          <caption className="visually-hidden">{t('stock.product.projection')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('stock.col.lot')}</th>
              <th scope="col">{t('stock.col.expiry')}</th>
              <th scope="col" className="num">
                {t('stock.col.remaining')}
              </th>
              <th scope="col" className="num">
                {t('stock.product.projectedWaste')}
              </th>
            </tr>
          </thead>
          <tbody>
            {forecast.projection.map((l) => (
              <tr key={l.id}>
                <td>
                  <Link className="stock-link" href={HREF.lot(l.id)}>
                    {l.code}
                  </Link>
                </td>
                <td>
                  <ExpiryBadge expiresOn={l.expiresOn} today={today} compact />
                </td>
                <td className="num">{withUnit(t, l.quantity, unit, locale)}</td>
                <td className={`num ${l.wasted > 0 ? 'stock-bad' : ''}`}>
                  {l.wasted > 0 ? withUnit(t, l.wasted, unit, locale) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.useFirst && (
        <p className="small">
          {t('stock.useFirstLong', {
            code: p.useFirst.code,
            date: calendarDate(p.useFirst.expiresOn, locale),
          })}
        </p>
      )}
      <div className="stock-actions">
        {can('stock.lot.receive') && (
          <Button size="sm" href={HREF.receive(product.id)}>
            {t('stock.receive.action')}
          </Button>
        )}
        {can('purchasing.order.write') && p.supplier && (
          <Button
            size="sm"
            variant="ghost"
            href={`${HREF.newOrder(p.supplier.id)}&produto=${product.id}${p.suggestedPackages > 0 ? `&pacotes=${p.suggestedPackages}` : ''}`}
          >
            {p.suggestedPackages > 0
              ? t('stock.product.orderSuggested', { n: p.suggestedPackages })
              : t('stock.product.order')}
          </Button>
        )}
      </div>
      {can('stock.lot.adjust') && p.lotCount > 0 && (
        <div className="stock-form__row stock-pick">
          <Field label={t('stock.picker.label')} hint={t('stock.picker.hint')}>
            <LotPicker productId={product.id} stockUnit={unit} value={lotId} onValueChange={pickLot} />
          </Field>
          {lotId && (
            <div className="stock-actions">
              <Button size="sm" variant="ghost" href={HREF.lot(lotId, 'ajustar')}>
                {t('stock.lot.action.ajustar')}
              </Button>
              <Button size="sm" variant="ghost" href={HREF.lot(lotId, 'descartar')}>
                {t('stock.lot.action.descartar')}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ProductSuppliers({ productId }: { productId: string }) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const [items, setItems] = useState<Supplier[] | null>(null);
  useEffect(() => {
    let live = true;
    call((api) => api.GET('/purchasing/suppliers', { params: { query: { productId, limit: 50 } } })).then(
      (r) => live && setItems(r.items),
      () => live && setItems([]),
    );
    return () => {
      live = false;
    };
  }, [call, productId]);
  if (!items) return null;
  return (
    <section className="stock-subsection" aria-labelledby="product-suppliers">
      <h3 id="product-suppliers" className="stock-subtitle">
        {t('stock.product.suppliers')}
      </h3>
      {items.length === 0 ? (
        <p className="small muted">{t('stock.product.noSuppliers')}</p>
      ) : (
        <ul className="stock-list">
          {items.map((s) => (
            <li key={s.id}>
              <Link className="stock-link" href={HREF.supplier(s.id)}>
                {s.name}
              </Link>
              {s.offer?.preferred && (
                <Pill size="sm" tone="ok">
                  {t('purchasing.supplier.preferred')}
                </Pill>
              )}
              <span className="small muted">
                {t('purchasing.supplier.days', { n: s.offer?.leadTimeDays ?? s.leadTimeDays })}
              </span>
              <span className="small">{money(s.offer?.lastPrice ?? null, locale)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Form = {
  kind: ProductKind;
  name: string;
  manufacturer: string;
  registration: string;
  stockUnit: StockUnit;
  quantityPerPackage: number | null;
  openedStabilityHours: number | null;
  minStockPackages: number | null;
  reorderPackages: number | null;
  substances: string[];
  active: boolean;
};

const formOf = (p: Product | null): Form => ({
  kind: p?.kind ?? 'toxin',
  name: p?.name ?? '',
  manufacturer: p?.manufacturer ?? '',
  registration: p?.registration ?? '',
  stockUnit: p?.stockUnit ?? 'U',
  quantityPerPackage: p?.quantityPerPackage ?? null,
  openedStabilityHours: p?.openedStabilityHours ?? null,
  minStockPackages: p?.minStockPackages ?? 0,
  reorderPackages: p?.reorderPackages ?? 0,
  substances: p?.substances ?? [],
  active: p?.active ?? true,
});

/** Product details: a new product (every field) or the editable fields of an existing one. */
function ProductForm({ product }: { product: Product | null }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [form, setForm] = useState<Form>(() => formOf(product));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const creating = product === null;
  const valid =
    form.name.trim().length > 0 &&
    (!creating || (form.quantityPerPackage !== null && form.quantityPerPackage > 0)) &&
    (form.reorderPackages ?? 0) >= 0;
  const extra = form.substances.filter((s) => !(SUBSTANCES as readonly string[]).includes(s));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const common = {
      name: form.name.trim(),
      manufacturer: form.manufacturer.trim() || null,
      registration: form.registration.trim() || null,
      openedStabilityHours: form.openedStabilityHours,
      minStockPackages: form.minStockPackages ?? 0,
      reorderPackages: form.reorderPackages ?? 0,
      substances: form.substances,
    };
    try {
      if (creating) {
        await call((api) =>
          api.POST('/products', {
            body: {
              ...common,
              kind: form.kind,
              stockUnit: form.stockUnit,
              quantityPerPackage: form.quantityPerPackage!,
            },
          }),
        );
      } else {
        const productId = product.id;
        await call((api) =>
          api.PATCH('/products/{productId}', {
            params: { path: { productId } },
            body: { ...common, active: form.active },
          }),
        );
      }
      overlay.closeAfterSave();
    } catch (err) {
      setError(err);
      if (!hasFieldErrors(err)) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stock-form" onSubmit={(e) => void submit(e)} noValidate>
      {creating && (
        <Field label={t('stock.product.kind')}>
          <Select
            value={form.kind}
            onValueChange={(v) => set('kind', v)}
            options={PRODUCT_KINDS.map((k) => ({ value: k, label: t(`stock.kind.${k}`) }))}
          />
        </Field>
      )}
      <Field label={t('stock.product.name')} error={fieldMessage(t, error, 'name')}>
        <TextInput
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          maxLength={160}
          autoComplete="off"
        />
      </Field>
      <div className="stock-form__row">
        <Field label={t('stock.product.manufacturer')} optional>
          <TextInput
            value={form.manufacturer}
            onChange={(e) => set('manufacturer', e.target.value)}
            maxLength={120}
            autoComplete="off"
          />
        </Field>
        <Field label={t('stock.product.registration')} optional hint={t('stock.product.registrationHint')}>
          <TextInput
            value={form.registration}
            onChange={(e) => set('registration', e.target.value)}
            maxLength={60}
            autoComplete="off"
          />
        </Field>
      </div>
      {creating && (
        <div className="stock-form__row">
          <Field label={t('stock.product.stockUnit')}>
            <Select
              value={form.stockUnit}
              onValueChange={(v) => set('stockUnit', v)}
              options={STOCK_UNITS.map((u) => ({ value: u, label: t(`stock.unit.${u}`) }))}
            />
          </Field>
          <Field
            label={t('stock.product.quantityPerPackage')}
            hint={t('stock.product.quantityPerPackageHint')}
            error={fieldMessage(t, error, 'quantityPerPackage')}
          >
            <NumberInput
              value={form.quantityPerPackage}
              onValueChange={(v) => set('quantityPerPackage', v)}
              min={0}
              decimals={3}
              unit={unitLabel(t, form.stockUnit)}
            />
          </Field>
        </div>
      )}
      <div className="stock-form__row">
        <Field
          label={t('stock.product.minStock')}
          hint={t('stock.product.minStockHint')}
          error={fieldMessage(t, error, 'minStockPackages')}
        >
          <NumberInput
            value={form.minStockPackages}
            onValueChange={(v) => set('minStockPackages', v)}
            min={0}
            max={100_000}
          />
        </Field>
        <Field
          label={t('stock.product.reorder')}
          hint={t('stock.product.reorderHint')}
          error={fieldMessage(t, error, 'reorderPackages')}
        >
          <NumberInput
            value={form.reorderPackages}
            onValueChange={(v) => set('reorderPackages', v)}
            min={0}
            max={100_000}
          />
        </Field>
      </div>
      <Field label={t('stock.product.stability')} optional hint={t('stock.product.stabilityHint')}>
        <NumberInput
          value={form.openedStabilityHours}
          onValueChange={(v) => set('openedStabilityHours', v)}
          min={1}
          max={24 * 365}
          unit="h"
        />
      </Field>
      <fieldset className="stock-fieldset">
        <legend>{t('stock.product.substances')}</legend>
        <p className="small muted">{t('stock.product.substancesHint')}</p>
        <div className="stock-checks">
          {SUBSTANCES.map((s) => (
            <Checkbox
              key={s}
              checked={form.substances.includes(s)}
              onCheckedChange={(on) =>
                set('substances', on ? [...form.substances, s] : form.substances.filter((x) => x !== s))
              }
              label={t(`stock.substance.${s}`)}
            />
          ))}
        </div>
        {extra.length > 0 && (
          <p className="small muted">{t('stock.product.otherSubstances', { list: extra.join(', ') })}</p>
        )}
      </fieldset>
      {!creating && (
        <Checkbox
          checked={form.active}
          onCheckedChange={(v) => set('active', v)}
          label={t('stock.product.activeLabel')}
          description={t('stock.product.activeHint')}
        />
      )}
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          {creating ? t('stock.product.create') : t('common.save')}
        </Button>
      </div>
    </form>
  );
}
