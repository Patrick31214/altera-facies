'use client';

import { Button, Field, NumberInput, Select, Skeleton, useToast } from '@af/ui';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { failure, fieldMessage, hasFieldErrors } from './errors';
import type { Product, Rule, Supplier } from './types';

const UNIT = 'unidade';

type Refs = {
  rules: Rule[];
  removed: Rule[];
  locations: { id: string; name: string }[];
  suppliers: Supplier[];
};

/**
 * Reorder rules of a product in the current unit: the minimum (below it the unit is alerted), the
 * reorder point (at or below it a purchase is suggested) and the target to order up to, for the
 * whole unit or one stock location, with the preferred supplier. Removing keeps the rule restorable.
 */
export function RulesPanel({ product }: { product: Product }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [refs, setRefs] = useState<Refs | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const canSuppliers = can('purchasing.supplier.read');

  const fetchRefs = useCallback(async (): Promise<Refs> => {
    const [rules, removed, locations, suppliers] = await Promise.all([
      call((api) => api.GET('/stock/rules', { params: { query: { productId: product.id } } })),
      call((api) =>
        api.GET('/stock/rules', { params: { query: { productId: product.id, archived: true } } }),
      ),
      call((api) => api.GET('/stock/locations')),
      canSuppliers
        ? call((api) =>
            api.GET('/purchasing/suppliers', { params: { query: { productId: product.id, limit: 50 } } }),
          )
        : Promise.resolve({ items: [] as Supplier[] }),
    ]);
    return {
      rules: rules.items,
      removed: removed.items,
      locations: locations.items,
      suppliers: suppliers.items,
    };
  }, [call, product.id, canSuppliers]);
  const load = useCallback(() => fetchRefs().then(setRefs), [fetchRefs]);
  useEffect(() => {
    let live = true;
    fetchRefs().then(
      (r) => live && setRefs(r),
      () => live && setRefs({ rules: [], removed: [], locations: [], suppliers: [] }),
    );
    return () => {
      live = false;
    };
  }, [fetchRefs]);

  if (!refs) return <Skeleton height={120} />;
  const restore = async (rule: Rule) => {
    try {
      await call((api) =>
        api.POST('/stock/rules/{ruleId}/restore', { params: { path: { ruleId: rule.id } }, body: {} }),
      );
      toast.success(t('common.saved'));
      await load();
    } catch (err) {
      toast.error(failure(t, err));
    }
  };
  const locationName = (r: Rule) => r.locationName ?? t('stock.rule.wholeUnit');
  const supplierName = (id: string | null) =>
    id ? (refs.suppliers.find((s) => s.id === id)?.name ?? null) : null;

  return (
    <section className="stock-subsection" aria-labelledby="product-rules">
      <h3 id="product-rules" className="stock-subtitle">
        {t('stock.rule.title')}
      </h3>
      <p className="small muted">
        {t('stock.rule.hint', { min: product.minStockPackages, reorder: product.reorderPackages })}
      </p>
      <ul className="stock-list">
        {refs.rules.map((r) =>
          editing === r.id ? (
            <li key={r.id} className="stock-list__form">
              <RuleForm
                product={product}
                rule={r}
                refs={refs}
                onDone={async (saved) => (setEditing(null), saved && (await load()))}
              />
            </li>
          ) : (
            <li key={r.id}>
              <strong>{locationName(r)}</strong>
              <span className="small">
                {t('stock.rule.summary', {
                  min: r.minPackages,
                  reorder: r.reorderPointPackages,
                  target: r.targetPackages ?? '—',
                })}
              </span>
              {supplierName(r.preferredSupplierId) && (
                <span className="small muted">
                  {t('stock.rule.preferred', { name: supplierName(r.preferredSupplierId)! })}
                </span>
              )}
              <span className="stock-actions">
                <Button size="sm" variant="ghost" onClick={() => setEditing(r.id)}>
                  {t('stock.rule.edit')}
                </Button>
                <Button size="sm" variant="quiet" onClick={() => setRemoving(r)}>
                  {t('stock.rule.remove')}
                </Button>
              </span>
            </li>
          ),
        )}
      </ul>
      {editing === 'new' ? (
        <RuleForm
          product={product}
          rule={null}
          refs={refs}
          onDone={async (saved) => (setEditing(null), saved && (await load()))}
        />
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setEditing('new')}>
          {t('stock.rule.add')}
        </Button>
      )}
      {refs.removed.length > 0 && (
        <details className="stock-removed">
          <summary className="small">{t('stock.rule.removed', { n: refs.removed.length })}</summary>
          <ul className="stock-list">
            {refs.removed.map((r) => (
              <li key={r.id}>
                <span>{locationName(r)}</span>
                <span className="small muted">
                  {t('stock.rule.summary', {
                    min: r.minPackages,
                    reorder: r.reorderPointPackages,
                    target: r.targetPackages ?? '—',
                  })}
                </span>
                <Button size="sm" variant="ghost" onClick={() => void restore(r)}>
                  {t('common.restore')}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <ReasonModal
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t('stock.rule.removeTitle')}
        description={t('stock.rule.removeDescription')}
        confirmLabel={t('stock.rule.remove')}
        danger
        onConfirm={async (reason) => {
          const ruleId = removing!.id;
          await call((api) =>
            api.POST('/stock/rules/{ruleId}/remove', { params: { path: { ruleId } }, body: { reason } }),
          );
          setRemoving(null);
          toast.success(t('common.saved'));
          await load();
        }}
      />
    </section>
  );
}

function RuleForm({
  product,
  rule,
  refs,
  onDone,
}: {
  product: Product;
  rule: Rule | null;
  refs: Refs;
  onDone: (saved: boolean) => void;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [locationId, setLocationId] = useState(rule?.locationId ?? UNIT);
  const [min, setMin] = useState<number | null>(rule?.minPackages ?? product.minStockPackages);
  const [reorder, setReorder] = useState<number | null>(
    rule?.reorderPointPackages ?? Math.max(product.reorderPackages, product.minStockPackages),
  );
  const [target, setTarget] = useState<number | null>(rule?.targetPackages ?? null);
  const [supplierId, setSupplierId] = useState(rule?.preferredSupplierId ?? '');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const valid = min !== null && reorder !== null && reorder >= min && (target === null || target >= reorder);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PUT('/stock/rules', {
          body: {
            productId: product.id,
            locationId: locationId === UNIT ? null : locationId,
            minPackages: min,
            reorderPointPackages: reorder,
            targetPackages: target,
            preferredSupplierId: supplierId || null,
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
      <div className="stock-form__row">
        {refs.locations.length > 0 && (
          <Field label={t('stock.rule.where')}>
            <Select
              value={locationId}
              disabled={rule !== null}
              onValueChange={setLocationId}
              options={[
                { value: UNIT, label: t('stock.rule.wholeUnit') },
                ...refs.locations.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
          </Field>
        )}
        {refs.suppliers.length > 0 && (
          <Field label={t('stock.rule.supplier')} optional>
            <Select
              value={supplierId}
              placeholder={t('stock.choose')}
              onValueChange={setSupplierId}
              options={[
                { value: '', label: t('stock.rule.noSupplier') },
                ...refs.suppliers.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </Field>
        )}
      </div>
      <div className="stock-form__row">
        <Field
          label={t('stock.rule.min')}
          hint={t('stock.rule.minHint')}
          error={fieldMessage(t, error, 'minPackages')}
        >
          <NumberInput value={min} onValueChange={setMin} min={0} max={100_000} />
        </Field>
        <Field
          label={t('stock.rule.reorderPoint')}
          hint={t('stock.rule.reorderPointHint')}
          error={
            fieldMessage(t, error, 'reorderPointPackages') ??
            (min !== null && reorder !== null && reorder < min ? t('stock.err.belowMinimum') : undefined)
          }
        >
          <NumberInput value={reorder} onValueChange={setReorder} min={0} max={100_000} />
        </Field>
        <Field
          label={t('stock.rule.target')}
          optional
          hint={t('stock.rule.targetHint')}
          error={
            fieldMessage(t, error, 'targetPackages') ??
            (target !== null && reorder !== null && target < reorder
              ? t('stock.err.belowReorderPoint')
              : undefined)
          }
        >
          <NumberInput value={target} onValueChange={setTarget} min={1} max={100_000} />
        </Field>
      </div>
      <div className="stock-form__actions">
        <Button type="button" variant="ghost" onClick={() => onDone(false)}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
