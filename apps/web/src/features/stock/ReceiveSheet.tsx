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
import { useSearchParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { failure, fieldMessage, hasFieldErrors } from './errors';
import { addDays, costPerStockUnit, money, unitLabel, withUnit } from './format';
import { useToday } from './hooks';
import { parentOf, parseUuid, type CatalogProduct, type Supplier } from './types';
import './stock.css';

/**
 * Receive goods (sheet over /estoque, `/estoque/receber?produto=`): one lot with its printed code,
 * expiry and quantity. An expired lot is refused; the same code adds to the existing lot. Goods of
 * a purchase order are received from the order instead (the order then knows what arrived).
 */
export function ReceiveSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(params)}
      size="md"
      title={t('stock.receive.title')}
      description={t('stock.receive.description')}
    >
      <ReceiveForm initialProductId={parseUuid(params.get('produto'))} />
    </RouteSheet>
  );
}

type Refs = {
  products: CatalogProduct[];
  locations: { id: string; name: string }[];
  suppliers: Supplier[];
  currency: string | null;
};

function ReceiveForm({ initialProductId }: { initialProductId: string | null }) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const today = useToday();
  const [refs, setRefs] = useState<Refs | null>(null);
  const [productId, setProductId] = useState(initialProductId ?? '');
  const [code, setCode] = useState('');
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const [packages, setPackages] = useState<number | null>(1);
  const [exact, setExact] = useState<number | null>(null);
  const [locationId, setLocationId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [cost, setCost] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const canSuppliers = can('purchasing.supplier.read');

  useEffect(() => {
    let live = true;
    Promise.all([
      call((api) => api.GET('/products')),
      call((api) => api.GET('/stock/locations')),
      canSuppliers
        ? call((api) => api.GET('/purchasing/suppliers', { params: { query: { limit: 100 } } })).catch(
            () => ({ items: [] as Supplier[] }),
          )
        : Promise.resolve({ items: [] as Supplier[] }),
      call((api) => api.GET('/stock/settings')).catch(() => null),
    ]).then(
      ([p, l, s, settings]) =>
        live &&
        setRefs({
          products: p.items,
          locations: l.items,
          suppliers: s.items,
          currency: settings?.currency ?? null,
        }),
      (err) => {
        toast.error(failure(t, err));
        overlay.close();
      },
    );
    return () => {
      live = false;
    };
  }, [call, canSuppliers, overlay, t, toast]);

  if (!refs) return <Skeleton height={420} />;
  const product = refs.products.find((p) => p.id === productId) ?? null;
  const supplier = refs.suppliers.find((s) => s.id === supplierId) ?? null;
  const currency = supplier?.currency ?? refs.currency;
  // The person types the price of one package; the lot stores the cost of one stock unit.
  const unitCost = costPerStockUnit(cost, product?.quantityPerPackage);
  const expired = expiresOn !== null && expiresOn < today;
  const valid =
    Boolean(product) &&
    code.trim().length > 0 &&
    expiresOn !== null &&
    !expired &&
    packages !== null &&
    packages >= 1;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy || !product || !expiresOn || packages === null) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.POST('/stock/lots', {
          body: {
            productId: product.id,
            code: code.trim(),
            expiresOn,
            packages,
            ...(exact !== null ? { quantity: exact } : {}),
            locationId: locationId || null,
            supplierId: supplierId || null,
            unitCost: unitCost !== null && currency ? { amountCents: unitCost, currency } : null,
            notes: notes.trim() || null,
          },
        }),
      );
      overlay.closeAfterSave(t('stock.receive.saved'));
    } catch (err) {
      setError(err);
      if (!hasFieldErrors(err)) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stock-form" onSubmit={(e) => void submit(e)} noValidate>
      <Field label={t('stock.receive.product')} error={fieldMessage(t, error, 'productId')}>
        <Select
          value={productId}
          placeholder={t('stock.choose')}
          onValueChange={setProductId}
          options={refs.products.map((p) => ({
            value: p.id,
            label: p.name,
            description: `${t(`stock.kind.${p.kind}`)} · ${t('stock.product.perPackage', { qty: withUnit(t, p.quantityPerPackage, p.stockUnit, locale) })}`,
          }))}
        />
      </Field>
      <div className="stock-form__row">
        <Field
          label={t('stock.receive.code')}
          hint={t('stock.receive.codeHint')}
          error={fieldMessage(t, error, 'code')}
        >
          <TextInput
            value={code}
            onChange={(e) => setCode(e.target.value)}
            maxLength={80}
            autoComplete="off"
            autoCapitalize="characters"
          />
        </Field>
        <Field
          label={t('stock.receive.expiresOn')}
          error={expired ? t('stock.err.lotExpired') : fieldMessage(t, error, 'expiresOn')}
        >
          {/* No `min`: a past date must reach the form so the expired-lot rule names it and blocks the entry. */}
          <DatePicker value={expiresOn} onValueChange={setExpiresOn} />
        </Field>
      </div>
      <div className="stock-form__row">
        <Field label={t('stock.receive.packages')} error={fieldMessage(t, error, 'packages')}>
          <NumberInput value={packages} onValueChange={setPackages} min={1} max={100_000} />
        </Field>
        <Field
          label={t('stock.receive.exact', { unit: product ? unitLabel(t, product.stockUnit) : '' })}
          optional
          hint={
            product && packages
              ? t('stock.receive.exactHint', {
                  qty: withUnit(t, packages * product.quantityPerPackage, product.stockUnit, locale),
                })
              : undefined
          }
          error={fieldMessage(t, error, 'quantity')}
        >
          <NumberInput
            value={exact}
            onValueChange={setExact}
            min={0}
            decimals={3}
            unit={product ? unitLabel(t, product.stockUnit) : undefined}
          />
        </Field>
      </div>
      <div className="stock-form__row">
        {refs.locations.length > 0 && (
          <Field label={t('stock.receive.location')} optional>
            <Select
              value={locationId}
              placeholder={t('stock.location.none')}
              onValueChange={setLocationId}
              options={[
                { value: '', label: t('stock.location.none') },
                ...refs.locations.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
          </Field>
        )}
        {refs.suppliers.length > 0 && (
          <Field label={t('stock.receive.supplier')} optional>
            <Select
              value={supplierId}
              placeholder={t('stock.choose')}
              onValueChange={setSupplierId}
              options={[
                { value: '', label: t('stock.receive.noSupplier') },
                ...refs.suppliers.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </Field>
        )}
      </div>
      {currency && (
        <div className="stock-form__row">
          <Field
            label={t('stock.receive.packagePrice')}
            optional
            hint={t('stock.receive.packagePriceHint')}
            error={fieldMessage(t, error, 'unitCost')}
          >
            <MoneyInput value={cost} onValueChange={setCost} currency={currency} />
          </Field>
          <div className="stock-cell stock-line__price" aria-live="polite">
            <span className="small muted">{t('stock.receive.unitCost')}</span>
            <strong>
              {unitCost !== null && product
                ? t('stock.receive.unitCostValue', {
                    cost: money({ amountCents: unitCost, currency }, locale),
                    unit: unitLabel(t, product.stockUnit),
                  })
                : '—'}
            </strong>
            <span className="small muted">{t('stock.receive.unitCostHint')}</span>
          </div>
        </div>
      )}
      <Field label={t('stock.receive.notes')} optional>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} rows={2} />
      </Field>
      {expiresOn && !expired && expiresOn <= addDays(today, 30) && (
        <p className="stock-banner">{t('stock.receive.shortExpiry')}</p>
      )}
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          {t('stock.receive.submit')}
        </Button>
      </div>
    </form>
  );
}
