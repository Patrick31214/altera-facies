'use client';

import {
  Button,
  Checkbox,
  Field,
  MoneyInput,
  NumberInput,
  Pill,
  Select,
  Skeleton,
  Textarea,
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
import { KindPill } from './Badges';
import { failure, fieldMessage, hasFieldErrors } from './errors';
import { instant, money } from './format';
import { HREF, parentOf, type CatalogProduct, type SupplierDetail, type SupplierProduct } from './types';
import './stock.css';

/**
 * A supplier (sheet over /estoque): contact, lead time, payment terms, minimum order, and the
 * products it supplies with the last price paid (kept in the supplier's currency). Archiving keeps
 * the supplier and its history; it can be restored.
 */
export function SupplierSheet({ mode, supplierId }: { mode: 'intercepted' | 'page'; supplierId?: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(params)}
      size="lg"
      title={supplierId ? t('purchasing.supplier.title') : t('purchasing.supplier.newTitle')}
      description={supplierId ? undefined : t('purchasing.supplier.newDescription')}
    >
      {supplierId ? <SupplierView supplierId={supplierId} /> : <SupplierForm supplier={null} />}
    </RouteSheet>
  );
}

function SupplierView({ supplierId }: { supplierId: string }) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [supplier, setSupplier] = useState<SupplierDetail | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      call((api) => api.GET('/purchasing/suppliers/{supplierId}', { params: { path: { supplierId } } })).then(
        setSupplier,
      ),
    [call, supplierId],
  );
  useEffect(() => void load().catch(() => overlay.close()), [load, overlay]);
  if (!supplier) return <Skeleton height={480} />;
  const manage = can('purchasing.supplier.manage');

  const restore = async () => {
    setBusy(true);
    try {
      await call((api) =>
        api.POST('/purchasing/suppliers/{supplierId}/restore', {
          params: { path: { supplierId } },
          body: {},
        }),
      );
      overlay.closeAfterSave(t('purchasing.supplier.restored'));
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stock-sheet">
      <header className="stock-lot-head">
        <div className="stock-cell">
          <strong className="stock-lot-code">{supplier.name}</strong>
          {supplier.legalName && <span className="small muted">{supplier.legalName}</span>}
        </div>
        <div className="stock-pills">
          <Pill size="sm" tone={supplier.archived ? 'line' : supplier.active ? 'ok' : 'neutral'}>
            {supplier.archived
              ? t('purchasing.supplier.archived')
              : supplier.active
                ? t('purchasing.supplier.active')
                : t('purchasing.supplier.inactive')}
          </Pill>
        </div>
      </header>
      {supplier.archived ? (
        <>
          <p className="stock-banner">
            {t('purchasing.supplier.archivedBanner', { reason: supplier.archivedReason ?? '—' })}
          </p>
          {manage && (
            <div className="stock-actions">
              <Button size="sm" loading={busy} onClick={() => void restore()}>
                {t('common.restore')}
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          <dl className="stock-facts">
            <div>
              <dt>{t('purchasing.supplier.contact')}</dt>
              <dd>
                {[supplier.contactName, supplier.phone, supplier.email].filter(Boolean).join(' · ') || '—'}
              </dd>
            </div>
            <div>
              <dt>{t('purchasing.col.leadTime')}</dt>
              <dd>{t('purchasing.supplier.days', { n: supplier.leadTimeDays })}</dd>
            </div>
            <div>
              <dt>{t('purchasing.supplier.paymentTerms')}</dt>
              <dd>{supplier.paymentTerms ?? '—'}</dd>
            </div>
            <div>
              <dt>{t('purchasing.col.minOrder')}</dt>
              <dd>{money(supplier.minOrder, locale)}</dd>
            </div>
          </dl>
          <div className="stock-actions">
            {can('purchasing.order.write') && supplier.active && (
              <Button size="sm" href={HREF.newOrder(supplier.id)}>
                {t('purchasing.order.new')}
              </Button>
            )}
          </div>
          <SupplierProducts supplier={supplier} manage={manage} onChanged={() => void load()} />
          {manage && (
            <details className="stock-panel">
              <summary className="stock-subtitle">{t('purchasing.supplier.editDetails')}</summary>
              <SupplierForm supplier={supplier} />
            </details>
          )}
          {manage && (
            <div className="stock-actions stock-actions--end">
              <Button size="sm" variant="quiet" onClick={() => setArchiving(true)}>
                {t('purchasing.supplier.archive')}
              </Button>
            </div>
          )}
          <ReasonModal
            open={archiving}
            onOpenChange={setArchiving}
            title={t('purchasing.supplier.archiveTitle')}
            description={t('purchasing.supplier.archiveDescription')}
            confirmLabel={t('purchasing.supplier.archive')}
            danger
            onConfirm={async (reason) => {
              await call((api) =>
                api.POST('/purchasing/suppliers/{supplierId}/archive', {
                  params: { path: { supplierId } },
                  body: { reason },
                }),
              );
              setArchiving(false);
              overlay.closeAfterSave(t('purchasing.supplier.archivedToast'));
            }}
          />
        </>
      )}
    </div>
  );
}

/** Products the supplier provides, with its last price, SKU, lead time and the preferred flag. */
function SupplierProducts({
  supplier,
  manage,
  onChanged,
}: {
  supplier: SupplierDetail;
  manage: boolean;
  onChanged: () => void;
}) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SupplierProduct | null>(null);
  return (
    <section className="stock-subsection" aria-labelledby="supplier-products">
      <h3 id="supplier-products" className="stock-subtitle">
        {t('purchasing.supplier.products')}
      </h3>
      {supplier.products.length === 0 && <p className="small muted">{t('purchasing.supplier.noProducts')}</p>}
      <ul className="stock-list">
        {supplier.products.map((p) =>
          editing === p.productId ? (
            <li key={p.id} className="stock-list__form">
              <OfferForm
                supplier={supplier}
                offer={p}
                onDone={(saved) => (setEditing(null), saved && onChanged())}
              />
            </li>
          ) : (
            <li key={p.id}>
              <Link className="stock-link" href={HREF.product(p.productId)}>
                {p.productName}
              </Link>
              <KindPill kind={p.productKind as CatalogProduct['kind']} />
              {p.preferred && (
                <Pill size="sm" tone="ok">
                  {t('purchasing.supplier.preferred')}
                </Pill>
              )}
              <span className="small">{money(p.lastPrice, locale)}</span>
              {p.lastPricedAt && (
                <span className="small muted">
                  {t('purchasing.supplier.pricedAt', { at: instant(p.lastPricedAt, locale) })}
                </span>
              )}
              {p.leadTimeDays !== null && (
                <span className="small muted">{t('purchasing.supplier.days', { n: p.leadTimeDays })}</span>
              )}
              {manage && (
                <span className="stock-actions">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(p.productId)}>
                    {t('purchasing.supplier.editOffer')}
                  </Button>
                  <Button size="sm" variant="quiet" onClick={() => setRemoving(p)}>
                    {t('purchasing.supplier.removeOffer')}
                  </Button>
                </span>
              )}
            </li>
          ),
        )}
      </ul>
      {manage &&
        (editing === 'new' ? (
          <OfferForm
            supplier={supplier}
            offer={null}
            onDone={(saved) => (setEditing(null), saved && onChanged())}
          />
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setEditing('new')}>
            {t('purchasing.supplier.addOffer')}
          </Button>
        ))}
      <ReasonModal
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t('purchasing.supplier.removeOfferTitle')}
        confirmLabel={t('purchasing.supplier.removeOffer')}
        danger
        onConfirm={async (reason) => {
          const productId = removing!.productId;
          await call((api) =>
            api.POST('/purchasing/suppliers/{supplierId}/products/{productId}/remove', {
              params: { path: { supplierId: supplier.id, productId } },
              body: { reason },
            }),
          );
          setRemoving(null);
          toast.success(t('common.saved'));
          onChanged();
        }}
      />
    </section>
  );
}

function OfferForm({
  supplier,
  offer,
  onDone,
}: {
  supplier: SupplierDetail;
  offer: SupplierProduct | null;
  onDone: (saved: boolean) => void;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [productId, setProductId] = useState(offer?.productId ?? '');
  const [price, setPrice] = useState<number | null>(offer?.lastPrice?.amountCents ?? null);
  const [sku, setSku] = useState(offer?.supplierSku ?? '');
  const [lead, setLead] = useState<number | null>(offer?.leadTimeDays ?? null);
  const [preferred, setPreferred] = useState(offer?.preferred ?? false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    call((api) => api.GET('/products')).then(
      (r) => live && setProducts(r.items),
      () => live && setProducts([]),
    );
    return () => {
      live = false;
    };
  }, [call]);
  const taken = new Set(supplier.products.map((p) => p.productId));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!productId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PUT('/purchasing/suppliers/{supplierId}/products/{productId}', {
          params: { path: { supplierId: supplier.id, productId } },
          body: {
            supplierSku: sku.trim() || null,
            leadTimeDays: lead,
            lastPrice: price !== null ? { amountCents: price, currency: supplier.currency } : null,
            preferred,
          },
        }),
      );
      toast.success(t('common.saved'));
      onDone(true);
    } catch (err) {
      setError(err);
      if (!hasFieldErrors(err)) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stock-form stock-panel" onSubmit={(e) => void submit(e)} noValidate>
      {!offer && (
        <Field label={t('stock.col.product')}>
          <Select
            disabled={!products}
            value={productId}
            placeholder={t('stock.choose')}
            onValueChange={setProductId}
            options={(products ?? [])
              .filter((p) => !taken.has(p.id))
              .map((p) => ({ value: p.id, label: p.name }))}
          />
        </Field>
      )}
      <div className="stock-form__row">
        <Field
          label={t('purchasing.supplier.lastPrice')}
          optional
          hint={t('purchasing.supplier.lastPriceHint', { currency: supplier.currency })}
          error={fieldMessage(t, error, 'lastPrice')}
        >
          <MoneyInput value={price} onValueChange={setPrice} currency={supplier.currency} />
        </Field>
        <Field label={t('purchasing.supplier.sku')} optional>
          <TextInput value={sku} onChange={(e) => setSku(e.target.value)} maxLength={80} autoComplete="off" />
        </Field>
        <Field
          label={t('purchasing.supplier.offerLeadTime')}
          optional
          hint={t('purchasing.supplier.offerLeadTimeHint', { n: supplier.leadTimeDays })}
        >
          <NumberInput
            value={lead}
            onValueChange={setLead}
            min={0}
            max={365}
            unit={t('purchasing.supplier.daysUnit')}
          />
        </Field>
      </div>
      <Checkbox
        checked={preferred}
        onCheckedChange={setPreferred}
        label={t('purchasing.supplier.preferredLabel')}
        description={t('purchasing.supplier.preferredHint')}
      />
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={() => onDone(false)}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!productId}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

type Form = {
  name: string;
  legalName: string;
  taxId: string;
  contactName: string;
  email: string;
  phone: string;
  whatsapp: boolean;
  website: string;
  leadTimeDays: number | null;
  paymentTerms: string;
  minOrder: number | null;
  notes: string;
  active: boolean;
};

const formOf = (s: SupplierDetail | null): Form => ({
  name: s?.name ?? '',
  legalName: s?.legalName ?? '',
  taxId: s?.taxId ?? '',
  contactName: s?.contactName ?? '',
  email: s?.email ?? '',
  phone: s?.phone ?? '',
  whatsapp: s?.whatsapp ?? false,
  website: s?.website ?? '',
  leadTimeDays: s?.leadTimeDays ?? 7,
  paymentTerms: s?.paymentTerms ?? '',
  minOrder: s?.minOrder?.amountCents ?? null,
  notes: s?.notes ?? '',
  active: s?.active ?? true,
});

function SupplierForm({ supplier }: { supplier: SupplierDetail | null }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [form, setForm] = useState<Form>(() => formOf(supplier));
  const [currency, setCurrency] = useState<string | null>(supplier?.currency ?? null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  // A new supplier trades in the organization's currency unless chosen otherwise.
  useEffect(() => {
    if (currency) return;
    let live = true;
    call((api) => api.GET('/stock/settings')).then(
      (s) => live && setCurrency(s.currency),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, currency]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || busy) return;
    setBusy(true);
    setError(null);
    const text = (v: string) => v.trim() || null;
    const body = {
      name: form.name.trim(),
      legalName: text(form.legalName),
      taxId: text(form.taxId),
      contactName: text(form.contactName),
      email: text(form.email),
      phone: text(form.phone),
      whatsapp: form.whatsapp,
      website: text(form.website),
      leadTimeDays: form.leadTimeDays ?? 0,
      paymentTerms: text(form.paymentTerms),
      minOrder: form.minOrder !== null && currency ? { amountCents: form.minOrder, currency } : null,
      notes: text(form.notes),
    };
    try {
      if (supplier) {
        const supplierId = supplier.id;
        await call((api) =>
          api.PATCH('/purchasing/suppliers/{supplierId}', {
            params: { path: { supplierId } },
            body: { ...body, active: form.active },
          }),
        );
      } else {
        await call((api) =>
          api.POST('/purchasing/suppliers', { body: { ...body, ...(currency ? { currency } : {}) } }),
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
      <Field label={t('purchasing.supplier.name')} error={fieldMessage(t, error, 'name')}>
        <TextInput
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          maxLength={160}
          autoComplete="organization"
        />
      </Field>
      <div className="stock-form__row">
        <Field label={t('purchasing.supplier.legalName')} optional>
          <TextInput
            value={form.legalName}
            onChange={(e) => set('legalName', e.target.value)}
            maxLength={200}
            autoComplete="off"
          />
        </Field>
        <Field label={t('purchasing.supplier.taxId')} optional error={fieldMessage(t, error, 'taxId')}>
          <TextInput
            value={form.taxId}
            onChange={(e) => set('taxId', e.target.value)}
            maxLength={60}
            autoComplete="off"
            inputMode="numeric"
          />
        </Field>
      </div>
      <div className="stock-form__row">
        <Field label={t('purchasing.supplier.contactName')} optional>
          <TextInput
            value={form.contactName}
            onChange={(e) => set('contactName', e.target.value)}
            maxLength={160}
            autoComplete="off"
          />
        </Field>
        <Field label={t('purchasing.supplier.phone')} optional error={fieldMessage(t, error, 'phone')}>
          <TextInput
            type="tel"
            value={form.phone}
            onChange={(e) => set('phone', e.target.value)}
            maxLength={40}
            autoComplete="off"
          />
        </Field>
        <Field label={t('purchasing.supplier.email')} optional error={fieldMessage(t, error, 'email')}>
          <TextInput
            type="email"
            value={form.email}
            onChange={(e) => set('email', e.target.value)}
            maxLength={254}
            autoComplete="off"
          />
        </Field>
      </div>
      <Checkbox
        checked={form.whatsapp}
        onCheckedChange={(v) => set('whatsapp', v)}
        label={t('purchasing.supplier.whatsapp')}
      />
      <Field label={t('purchasing.supplier.website')} optional>
        <TextInput
          type="url"
          value={form.website}
          onChange={(e) => set('website', e.target.value)}
          maxLength={300}
          autoComplete="off"
        />
      </Field>
      <div className="stock-form__row">
        <Field
          label={t('purchasing.col.leadTime')}
          hint={t('purchasing.supplier.leadTimeHint')}
          error={fieldMessage(t, error, 'leadTimeDays')}
        >
          <NumberInput
            value={form.leadTimeDays}
            onValueChange={(v) => set('leadTimeDays', v)}
            min={0}
            max={365}
            unit={t('purchasing.supplier.daysUnit')}
          />
        </Field>
        <Field label={t('purchasing.supplier.paymentTerms')} optional>
          <TextInput
            value={form.paymentTerms}
            onChange={(e) => set('paymentTerms', e.target.value)}
            maxLength={200}
            autoComplete="off"
          />
        </Field>
        {currency && (
          <Field label={t('purchasing.col.minOrder')} optional error={fieldMessage(t, error, 'minOrder')}>
            <MoneyInput value={form.minOrder} onValueChange={(v) => set('minOrder', v)} currency={currency} />
          </Field>
        )}
      </div>
      <Field label={t('purchasing.supplier.notes')} optional>
        <Textarea
          value={form.notes}
          onChange={(e) => set('notes', e.target.value)}
          maxLength={2000}
          rows={3}
        />
      </Field>
      {supplier && (
        <Checkbox
          checked={form.active}
          onCheckedChange={(v) => set('active', v)}
          label={t('purchasing.supplier.activeLabel')}
          description={t('purchasing.supplier.activeHint')}
        />
      )}
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!form.name.trim()}>
          {supplier ? t('common.save') : t('purchasing.supplier.create')}
        </Button>
      </div>
    </form>
  );
}
