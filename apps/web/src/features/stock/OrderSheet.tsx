'use client';

import {
  Button,
  DatePicker,
  Field,
  MoneyInput,
  NumberInput,
  Select,
  Skeleton,
  Textarea,
  TextInput,
  useToast,
} from '@af/ui';
import { Plus, Trash } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { OrderStatusPill } from './Badges';
import { failure, fieldMessage, hasFieldErrors } from './errors';
import { calendarDate, costPerStockUnit, instant, money, sumMoney, unitLabel, withUnit } from './format';
import { useToday } from './hooks';
import {
  HREF,
  parentOf,
  parseUuid,
  type CatalogProduct,
  type Order,
  type Supplier,
  type SupplierDetail,
} from './types';
import './stock.css';

/**
 * A purchase order (sheet over /estoque): draft → sent → partially or fully received → closed, or
 * cancelled with a reason. Receiving (`?acao=receber`) records the invoice and creates one lot per
 * code received (an expired lot is refused). `orderId` absent: a new draft (`?fornecedor=`,
 * `?produto=` and `?pacotes=` prefill it).
 */
export function OrderSheet({ mode, orderId }: { mode: 'intercepted' | 'page'; orderId?: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(params, ['pacotes'])}
      size="lg"
      title={orderId ? t('purchasing.order.title') : t('purchasing.order.newTitle')}
      description={orderId ? undefined : t('purchasing.order.newDescription')}
    >
      {orderId ? <OrderView orderId={orderId} /> : <NewOrder params={params} />}
    </RouteSheet>
  );
}

function NewOrder({ params }: { params: URLSearchParams }) {
  const productId = parseUuid(params.get('produto'));
  const packages = Number(params.get('pacotes'));
  return (
    <DraftEditor
      order={null}
      initialSupplierId={parseUuid(params.get('fornecedor'))}
      initialLines={
        productId
          ? [
              {
                key: productId,
                productId,
                packages: Number.isInteger(packages) && packages > 0 ? packages : 1,
                unitPrice: null,
              },
            ]
          : []
      }
    />
  );
}

function OrderView({ orderId }: { orderId: string }) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const receiving = params.get('acao') === 'receber';
  const today = useToday();
  const [order, setOrder] = useState<Order | null>(null);
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const [expectedOn, setExpectedOn] = useState<string | null>(null);
  const [modal, setModal] = useState<'cancel' | 'close' | 'archive' | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      call((api) => api.GET('/purchasing/orders/{orderId}', { params: { path: { orderId } } })).then(
        setOrder,
      ),
    [call, orderId],
  );
  useEffect(() => void load().catch(() => overlay.close()), [load, overlay]);

  const setReceiving = (on: boolean) => {
    const p = new URLSearchParams(params.toString());
    if (on) p.set('acao', 'receber');
    else p.delete('acao');
    router.replace(`${pathname}${p.toString() ? `?${p.toString()}` : ''}`, { scroll: false });
  };

  if (!order) return <Skeleton height={480} />;
  const open = order.status === 'sent' || order.status === 'partially_received';
  const run = async (fn: () => Promise<unknown>, message?: string) => {
    setBusy(true);
    try {
      await fn();
      overlay.closeAfterSave(message);
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  if (editing && order.status === 'draft')
    return (
      <DraftEditor
        order={order}
        initialSupplierId={order.supplier.id}
        initialLines={order.lines.map((l) => ({
          key: l.id,
          productId: l.productId,
          packages: l.packagesOrdered,
          unitPrice: l.unitPrice?.amountCents ?? null,
        }))}
        onCancel={() => setEditing(false)}
      />
    );
  if (receiving && open && can('purchasing.order.receive'))
    return <ReceiveOrder order={order} onCancel={() => setReceiving(false)} />;

  return (
    <div className="stock-sheet">
      <header className="stock-lot-head">
        <div className="stock-cell">
          <strong className="stock-lot-code">{t('purchasing.order.number', { n: order.number })}</strong>
          <Link className="stock-link" href={HREF.supplier(order.supplier.id)}>
            {order.supplier.name}
          </Link>
        </div>
        <OrderStatusPill status={order.status} overdue={order.overdue} archived={order.archived} />
      </header>
      {order.cancelReason && (
        <p className="stock-banner">
          {t('purchasing.order.cancelledBecause', { reason: order.cancelReason })}
        </p>
      )}
      {order.closeReason && (
        <p className="stock-banner">{t('purchasing.order.closedBecause', { reason: order.closeReason })}</p>
      )}
      <dl className="stock-facts">
        <div>
          <dt>{t('purchasing.col.total')}</dt>
          <dd>
            {money(order.total, locale)}
            {order.hasUnpricedLines ? ` · ${t('purchasing.order.unpriced')}` : ''}
          </dd>
        </div>
        <div>
          <dt>{t('purchasing.col.expected')}</dt>
          <dd>{order.expectedOn ? calendarDate(order.expectedOn, locale) : '—'}</dd>
        </div>
        <div>
          <dt>{t('purchasing.order.createdAt')}</dt>
          <dd>{instant(order.createdAt, locale)}</dd>
        </div>
        {order.sentAt && (
          <div>
            <dt>{t('purchasing.order.sentAt')}</dt>
            <dd>{instant(order.sentAt, locale)}</dd>
          </div>
        )}
        {order.suggestionId && (
          <div>
            <dt>{t('purchasing.order.source')}</dt>
            <dd>
              <Link className="stock-link" href={HREF.suggestion(order.suggestionId)}>
                {t('purchasing.order.fromSuggestion')}
              </Link>
            </dd>
          </div>
        )}
      </dl>
      {order.notes && <p className="small">{order.notes}</p>}

      <table className="stock-mini-table">
        <caption className="visually-hidden">{t('purchasing.order.lines')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('stock.col.product')}</th>
            <th scope="col" className="num">
              {t('purchasing.col.ordered')}
            </th>
            <th scope="col" className="num">
              {t('purchasing.col.received')}
            </th>
            <th scope="col" className="num">
              {t('purchasing.col.unitPrice')}
            </th>
            <th scope="col" className="num">
              {t('purchasing.col.total')}
            </th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.id}>
              <td>
                <Link className="stock-link" href={HREF.product(l.productId)}>
                  {l.productName}
                </Link>
                <span className="small muted">
                  {' '}
                  ·{' '}
                  {t('stock.product.perPackage', {
                    qty: withUnit(t, l.quantityPerPackage, l.stockUnit, locale),
                  })}
                </span>
              </td>
              <td className="num">{l.packagesOrdered}</td>
              <td className={`num ${l.packagesPending > 0 && order.status !== 'draft' ? 'stock-warn' : ''}`}>
                {l.packagesReceived}
              </td>
              <td className="num">{money(l.unitPrice, locale)}</td>
              <td className="num">{money(l.lineTotal, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {order.receipts.length > 0 && (
        <section className="stock-subsection" aria-labelledby="order-receipts">
          <h3 id="order-receipts" className="stock-subtitle">
            {t('purchasing.order.receipts')}
          </h3>
          <ul className="stock-list">
            {order.receipts.map((r) => (
              <li key={r.id} className="stock-receipt">
                <strong>{instant(r.receivedAt, locale)}</strong>
                <span className="small">
                  {[
                    r.invoiceNumber
                      ? t('purchasing.order.invoiceNumber', { n: r.invoiceNumber })
                      : t('purchasing.order.noInvoice'),
                    r.invoiceDate ? calendarDate(r.invoiceDate, locale) : null,
                    r.invoiceTotal ? money(r.invoiceTotal, locale) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className="stock-pills">
                  {r.lines.map((x) => (
                    <Link key={x.lotId} className="stock-chip" href={HREF.lot(x.lotId)}>
                      {t('purchasing.order.receiptLot', {
                        code: x.lotCode,
                        n: x.packages,
                        date: calendarDate(x.expiresOn, locale),
                      })}
                    </Link>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <p className="small muted">{t('purchasing.order.receiptsAppendOnly')}</p>
        </section>
      )}

      {order.archived ? (
        can('purchasing.order.cancel') && (
          <div className="stock-actions">
            <Button
              size="sm"
              loading={busy}
              onClick={() =>
                void run(
                  () =>
                    call((api) =>
                      api.POST('/purchasing/orders/{orderId}/restore', {
                        params: { path: { orderId } },
                        body: {},
                      }),
                    ),
                  t('purchasing.order.restored'),
                )
              }
            >
              {t('common.restore')}
            </Button>
          </div>
        )
      ) : (
        <>
          {order.status === 'draft' && sending && (
            <div className="stock-panel stock-form">
              <Field
                label={t('purchasing.order.expectedOn')}
                optional
                hint={t('purchasing.order.expectedOnHint')}
              >
                <DatePicker value={expectedOn} onValueChange={setExpectedOn} min={today} />
              </Field>
              <div className="stock-form__actions">
                <Button variant="ghost" onClick={() => setSending(false)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  loading={busy}
                  onClick={() =>
                    void run(
                      () =>
                        call((api) =>
                          api.POST('/purchasing/orders/{orderId}/send', {
                            params: { path: { orderId } },
                            body: { expectedOn },
                          }),
                        ),
                      t('purchasing.order.sentToast'),
                    )
                  }
                >
                  {t('purchasing.order.markSent')}
                </Button>
              </div>
            </div>
          )}
          <div className="stock-actions">
            {open && can('purchasing.order.receive') && (
              <Button size="sm" onClick={() => setReceiving(true)}>
                {t('purchasing.order.receive')}
              </Button>
            )}
            {order.status === 'draft' && can('purchasing.order.send') && !sending && (
              <Button size="sm" disabled={order.lines.length === 0} onClick={() => setSending(true)}>
                {t('purchasing.order.send')}
              </Button>
            )}
            {order.status === 'draft' && can('purchasing.order.write') && (
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                {t('purchasing.order.edit')}
              </Button>
            )}
            {order.status === 'received' && can('purchasing.order.cancel') && (
              <Button
                size="sm"
                variant="ghost"
                loading={busy}
                onClick={() =>
                  void run(
                    () =>
                      call((api) =>
                        api.POST('/purchasing/orders/{orderId}/close', {
                          params: { path: { orderId } },
                          body: {},
                        }),
                      ),
                    t('purchasing.order.closedToast'),
                  )
                }
              >
                {t('purchasing.order.close')}
              </Button>
            )}
            {order.status === 'partially_received' && can('purchasing.order.cancel') && (
              <Button size="sm" variant="ghost" onClick={() => setModal('close')}>
                {t('purchasing.order.closePartial')}
              </Button>
            )}
            {(order.status === 'draft' || order.status === 'sent') && can('purchasing.order.cancel') && (
              <Button size="sm" variant="quiet" onClick={() => setModal('cancel')}>
                {t('purchasing.order.cancel')}
              </Button>
            )}
            {!open && can('purchasing.order.cancel') && (
              <Button size="sm" variant="quiet" onClick={() => setModal('archive')}>
                {t('purchasing.order.archive')}
              </Button>
            )}
          </div>
        </>
      )}
      <ReasonModal
        open={modal !== null}
        onOpenChange={(o) => !o && setModal(null)}
        title={modal ? t(`purchasing.order.${modal}Title`) : ''}
        description={modal ? t(`purchasing.order.${modal}Description`) : undefined}
        confirmLabel={modal ? t(`purchasing.order.${modal}Confirm`) : ''}
        danger={modal !== 'close'}
        onConfirm={async (reason) => {
          const kind = modal!;
          if (kind === 'cancel')
            await call((api) =>
              api.POST('/purchasing/orders/{orderId}/cancel', {
                params: { path: { orderId } },
                body: { reason },
              }),
            );
          else if (kind === 'close')
            await call((api) =>
              api.POST('/purchasing/orders/{orderId}/close', {
                params: { path: { orderId } },
                body: { reason },
              }),
            );
          else
            await call((api) =>
              api.POST('/purchasing/orders/{orderId}/archive', {
                params: { path: { orderId } },
                body: { reason },
              }),
            );
          setModal(null);
          overlay.closeAfterSave();
        }}
      />
    </div>
  );
}

type DraftLine = { key: string; productId: string; packages: number | null; unitPrice: number | null };

/** A new draft or the lines of an existing one (prices default to the supplier's last price). */
function DraftEditor({
  order,
  initialSupplierId,
  initialLines,
  onCancel,
}: {
  order: Order | null;
  initialSupplierId: string | null;
  initialLines: DraftLine[];
  onCancel?: () => void;
}) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const today = useToday();
  const [suppliers, setSuppliers] = useState<Supplier[] | null>(null);
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [supplierId, setSupplierId] = useState(initialSupplierId ?? '');
  const [detail, setDetail] = useState<SupplierDetail | null>(null);
  const [lines, setLines] = useState<DraftLine[]>(initialLines);
  const [expectedOn, setExpectedOn] = useState<string | null>(order?.expectedOn ?? null);
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([
      call((api) => api.GET('/purchasing/suppliers', { params: { query: { limit: 100 } } })),
      call((api) => api.GET('/products')),
    ]).then(
      ([s, p]) => {
        if (!live) return;
        setSuppliers(s.items.filter((x) => x.active || x.id === initialSupplierId));
        setProducts(p.items);
      },
      () => live && (setSuppliers([]), setProducts([])),
    );
    return () => {
      live = false;
    };
  }, [call, initialSupplierId]);
  useEffect(() => {
    if (!supplierId) return;
    let live = true;
    call((api) => api.GET('/purchasing/suppliers/{supplierId}', { params: { path: { supplierId } } })).then(
      (d) => live && setDetail(d),
      () => live && setDetail(null),
    );
    return () => {
      live = false;
    };
  }, [call, supplierId]);

  if (!suppliers || !products) return <Skeleton height={360} />;
  const supplier = detail && detail.id === supplierId ? detail : null;
  const currency = supplier?.currency ?? order?.currency ?? null;
  const offerOf = (productId: string) => supplier?.products.find((p) => p.productId === productId) ?? null;
  const priceOf = (l: DraftLine) =>
    l.unitPrice !== null && currency
      ? { amountCents: l.unitPrice, currency }
      : (offerOf(l.productId)?.lastPrice ?? null);
  const filled = lines.filter((l) => l.productId);
  const duplicate = new Set(filled.map((l) => l.productId)).size !== filled.length;
  const valid =
    Boolean(supplierId) &&
    filled.length > 0 &&
    filled.every((l) => l.packages !== null && l.packages >= 1) &&
    !duplicate;
  const total = sumMoney(
    filled.map((l) => {
      const p = priceOf(l);
      return p && l.packages ? { amountCents: p.amountCents * l.packages, currency: p.currency } : null;
    }),
  );
  const setLine = (key: string, patch: Partial<DraftLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  // Products this supplier provides first.
  const offered = new Set(supplier?.products.map((p) => p.productId) ?? []);
  const productOptions = [...products]
    .sort((a, b) => Number(offered.has(b.id)) - Number(offered.has(a.id)) || a.name.localeCompare(b.name))
    .map((p) => ({
      value: p.id,
      label: p.name,
      ...(offered.has(p.id) ? { description: t('purchasing.order.offered') } : {}),
    }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const body = {
      expectedOn,
      notes: notes.trim() || null,
      lines: filled.map((l) => ({
        productId: l.productId,
        packages: l.packages!,
        ...(l.unitPrice !== null && currency ? { unitPrice: { amountCents: l.unitPrice, currency } } : {}),
      })),
    };
    try {
      if (order) {
        const orderId = order.id;
        await call((api) =>
          api.PATCH('/purchasing/orders/{orderId}', {
            params: { path: { orderId } },
            body: { ...body, ...(supplierId !== order.supplier.id ? { supplierId } : {}) },
          }),
        );
      } else {
        await call((api) => api.POST('/purchasing/orders', { body: { ...body, supplierId } }));
      }
      overlay.closeAfterSave(order ? undefined : t('purchasing.order.createdToast'));
    } catch (err) {
      setError(err);
      if (!hasFieldErrors(err)) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stock-form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="stock-form__row">
        <Field label={t('purchasing.col.supplier')} error={fieldMessage(t, error, 'supplierId')}>
          <Select
            value={supplierId}
            placeholder={t('stock.choose')}
            onValueChange={setSupplierId}
            options={suppliers.map((s) => ({
              value: s.id,
              label: s.name,
              description: t('purchasing.supplier.days', { n: s.leadTimeDays }),
            }))}
          />
        </Field>
        <Field label={t('purchasing.order.expectedOn')} optional hint={t('purchasing.order.expectedOnHint')}>
          <DatePicker value={expectedOn} onValueChange={setExpectedOn} min={today} />
        </Field>
      </div>
      {suppliers.length === 0 && <p className="stock-banner">{t('purchasing.order.noSuppliers')}</p>}
      <fieldset className="stock-fieldset">
        <legend>{t('purchasing.order.lines')}</legend>
        {fieldMessage(t, error, 'lines') && (
          <p className="small stock-bad">{fieldMessage(t, error, 'lines')}</p>
        )}
        {duplicate && <p className="small stock-bad">{t('stock.err.duplicateProduct')}</p>}
        {lines.map((l, i) => {
          const offer = offerOf(l.productId);
          return (
            <div key={l.key} className="stock-line">
              <Field label={t('stock.col.product')} error={fieldMessage(t, error, `lines.${i}.productId`)}>
                <Select
                  value={l.productId}
                  placeholder={t('stock.choose')}
                  onValueChange={(v) => setLine(l.key, { productId: v })}
                  options={productOptions}
                />
              </Field>
              <Field
                label={t('purchasing.order.packages')}
                error={fieldMessage(t, error, `lines.${i}.packages`)}
              >
                <NumberInput
                  value={l.packages}
                  onValueChange={(v) => setLine(l.key, { packages: v })}
                  min={1}
                  max={100_000}
                />
              </Field>
              {currency && (
                <Field
                  label={t('purchasing.col.unitPrice')}
                  optional
                  hint={
                    offer?.lastPrice
                      ? t('purchasing.order.lastPrice', { price: money(offer.lastPrice, locale) })
                      : undefined
                  }
                  error={fieldMessage(t, error, `lines.${i}.unitPrice`)}
                >
                  <MoneyInput
                    value={l.unitPrice}
                    onValueChange={(v) => setLine(l.key, { unitPrice: v })}
                    currency={currency}
                  />
                </Field>
              )}
              <Button
                type="button"
                size="sm"
                variant="quiet"
                aria-label={t('purchasing.order.removeLine')}
                onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
              >
                <Trash aria-hidden="true" />
              </Button>
            </div>
          );
        })}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          leadingIcon={<Plus aria-hidden="true" />}
          onClick={() =>
            setLines((ls) => [
              ...ls,
              { key: `new-${ls.length}-${Date.now()}`, productId: '', packages: 1, unitPrice: null },
            ])
          }
        >
          {t('purchasing.order.addLine')}
        </Button>
      </fieldset>
      <p className="stock-total">
        {t('purchasing.order.estimatedTotal')} <strong>{total ? money(total, locale) : '—'}</strong>
      </p>
      {supplier?.minOrder &&
        total &&
        total.currency === supplier.minOrder.currency &&
        total.amountCents < supplier.minOrder.amountCents && (
          <p className="stock-banner">
            {t('purchasing.order.belowMinOrder', { min: money(supplier.minOrder, locale) })}
          </p>
        )}
      <Field label={t('purchasing.order.notes')} optional>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={2} />
      </Field>
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={() => (onCancel ? onCancel() : overlay.close())}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          {order ? t('common.save') : t('purchasing.order.createDraft')}
        </Button>
      </div>
    </form>
  );
}

type ReceiptEntry = {
  key: string;
  lineId: string;
  code: string;
  expiresOn: string | null;
  packages: number | null;
  locationId: string;
  unitPrice: number | null;
};

/** Receive an order: one entry per lot code (a line may arrive in several lots), with the invoice. */
function ReceiveOrder({ order, onCancel }: { order: Order; onCancel: () => void }) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const today = useToday();
  const pending = order.lines.filter((l) => l.packagesPending > 0);
  const [entries, setEntries] = useState<ReceiptEntry[]>(() =>
    pending.map((l) => ({
      key: l.id,
      lineId: l.id,
      code: '',
      expiresOn: null,
      packages: l.packagesPending,
      locationId: '',
      unitPrice: null,
    })),
  );
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState<string | null>(today);
  const [invoiceTotal, setInvoiceTotal] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    call((api) => api.GET('/stock/locations')).then(
      (r) => live && setLocations(r.items),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call]);

  const used = entries.filter((e) => e.code.trim() && e.packages);
  const over = pending.filter(
    (l) =>
      entries
        .filter((e) => e.lineId === l.id)
        .reduce((n, e) => n + (e.code.trim() ? (e.packages ?? 0) : 0), 0) > l.packagesPending,
  );
  const expired = used.some((e) => e.expiresOn !== null && e.expiresOn < today);
  const valid = used.length > 0 && used.every((e) => e.expiresOn !== null) && over.length === 0 && !expired;
  const set = (key: string, patch: Partial<ReceiptEntry>) =>
    setEntries((es) => es.map((e) => (e.key === key ? { ...e, ...patch } : e)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const orderId = order.id;
    try {
      await call((api) =>
        api.POST('/purchasing/orders/{orderId}/receive', {
          params: { path: { orderId } },
          body: {
            invoice:
              invoiceNumber.trim() || invoiceDate || invoiceTotal !== null
                ? {
                    number: invoiceNumber.trim() || null,
                    date: invoiceDate,
                    total:
                      invoiceTotal !== null ? { amountCents: invoiceTotal, currency: order.currency } : null,
                  }
                : null,
            notes: notes.trim() || null,
            lines: used.map((x) => ({
              lineId: x.lineId,
              code: x.code.trim(),
              expiresOn: x.expiresOn!,
              packages: x.packages!,
              locationId: x.locationId || null,
              ...(x.unitPrice !== null
                ? { unitPrice: { amountCents: x.unitPrice, currency: order.currency } }
                : {}),
            })),
          },
        }),
      );
      overlay.closeAfterSave(t('purchasing.order.receivedToast'));
    } catch (err) {
      setError(err);
      if (!hasFieldErrors(err)) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };
  // Field errors point at the request's line index (only entries with a code are sent).
  const indexOf = (key: string) => used.findIndex((x) => x.key === key);

  return (
    <form className="stock-form" onSubmit={(e) => void submit(e)} noValidate>
      <p className="small muted">
        {t('purchasing.order.receiveHint', { n: order.number, supplier: order.supplier.name })}
      </p>
      {pending.map((line) => (
        <fieldset key={line.id} className="stock-fieldset">
          <legend>
            {line.productName} · {t('purchasing.order.pending', { n: line.packagesPending })}
          </legend>
          {over.some((l) => l.id === line.id) && (
            <p className="small stock-bad">{t('stock.err.overReceipt')}</p>
          )}
          {entries
            .filter((x) => x.lineId === line.id)
            .map((x) => {
              const i = indexOf(x.key);
              const at = (f: string) => (i >= 0 ? fieldMessage(t, error, `lines.${i}.${f}`) : undefined);
              return (
                <div key={x.key} className="stock-line">
                  <Field label={t('stock.receive.code')} error={at('code')}>
                    <TextInput
                      value={x.code}
                      onChange={(e) => set(x.key, { code: e.target.value })}
                      maxLength={80}
                      autoComplete="off"
                      autoCapitalize="characters"
                    />
                  </Field>
                  <Field
                    label={t('stock.receive.expiresOn')}
                    error={
                      x.expiresOn !== null && x.expiresOn < today
                        ? t('stock.err.lotExpired')
                        : at('expiresOn')
                    }
                  >
                    <DatePicker
                      value={x.expiresOn}
                      onValueChange={(v) => set(x.key, { expiresOn: v })}
                      min={today}
                    />
                  </Field>
                  <Field label={t('purchasing.order.packages')} error={at('packages')}>
                    <NumberInput
                      value={x.packages}
                      onValueChange={(v) => set(x.key, { packages: v })}
                      min={1}
                      max={line.packagesPending}
                    />
                  </Field>
                  {locations.length > 0 && (
                    <Field label={t('stock.receive.location')} optional>
                      <Select
                        value={x.locationId}
                        placeholder={t('stock.location.none')}
                        onValueChange={(v) => set(x.key, { locationId: v })}
                        options={[
                          { value: '', label: t('stock.location.none') },
                          ...locations.map((l) => ({ value: l.id, label: l.name })),
                        ]}
                      />
                    </Field>
                  )}
                  <Field
                    label={t('purchasing.order.invoicePrice')}
                    optional
                    hint={
                      line.unitPrice
                        ? t('purchasing.order.orderPrice', { price: money(line.unitPrice, locale) })
                        : undefined
                    }
                    error={at('unitPrice')}
                  >
                    <MoneyInput
                      value={x.unitPrice}
                      onValueChange={(v) => set(x.key, { unitPrice: v })}
                      currency={order.currency}
                    />
                  </Field>
                  <UnitCostNote
                    packageCents={x.unitPrice ?? line.unitPrice?.amountCents ?? null}
                    quantityPerPackage={line.quantityPerPackage}
                    stockUnit={line.stockUnit}
                    currency={order.currency}
                  />
                </div>
              );
            })}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            leadingIcon={<Plus aria-hidden="true" />}
            onClick={() =>
              setEntries((es) => [
                ...es,
                {
                  key: `${line.id}-${es.length}-${Date.now()}`,
                  lineId: line.id,
                  code: '',
                  expiresOn: null,
                  packages: 1,
                  locationId: '',
                  unitPrice: null,
                },
              ])
            }
          >
            {t('purchasing.order.anotherLot')}
          </Button>
        </fieldset>
      ))}
      <fieldset className="stock-fieldset">
        <legend>{t('purchasing.order.invoice')}</legend>
        <div className="stock-form__row">
          <Field label={t('purchasing.order.invoiceNumberLabel')} optional>
            <TextInput
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              maxLength={60}
              autoComplete="off"
            />
          </Field>
          <Field label={t('purchasing.order.invoiceDate')} optional>
            <DatePicker value={invoiceDate} onValueChange={setInvoiceDate} max={today} />
          </Field>
          <Field
            label={t('purchasing.order.invoiceTotal')}
            optional
            error={fieldMessage(t, error, 'invoice.total')}
          >
            <MoneyInput value={invoiceTotal} onValueChange={setInvoiceTotal} currency={order.currency} />
          </Field>
        </div>
      </fieldset>
      <Field label={t('purchasing.order.receiptNotes')} optional>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} />
      </Field>
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          {t('purchasing.order.confirmReceipt')}
        </Button>
      </div>
    </form>
  );
}

/** What one stock unit of a received lot will cost: the package price ÷ its content, rounded to the minor unit. */
function UnitCostNote({
  packageCents,
  quantityPerPackage,
  stockUnit,
  currency,
}: {
  packageCents: number | null;
  quantityPerPackage: number;
  stockUnit: string;
  currency: string;
}) {
  const { t, locale } = useApp();
  const cents = costPerStockUnit(packageCents, quantityPerPackage);
  return (
    <div className="stock-cell stock-line__price" aria-live="polite">
      <span className="small muted">{t('stock.receive.unitCost')}</span>
      <strong>
        {cents !== null
          ? t('stock.receive.unitCostValue', {
              cost: money({ amountCents: cents, currency }, locale),
              unit: unitLabel(t, stockUnit),
            })
          : '—'}
      </strong>
    </div>
  );
}
