'use client';

import { Button, Checkbox, Field, NumberInput, Pill, Select, Skeleton, Textarea, useToast } from '@af/ui';
import { Sparkle } from '@af/ui/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { KindPill } from './Badges';
import { failure, fieldMessage } from './errors';
import { calendarDate, instant, money, quantity, sumMoney, withUnit } from './format';
import { HREF, parentOf, type Supplier, type Suggestion, type SuggestionLine } from './types';
import './stock.css';

const STATUS_TONE = { open: 'warn', ordered: 'ok', dismissed: 'line' } as const;
const REASON_TONE = {
  hyaluronidase_safety: 'err',
  out_of_stock: 'err',
  below_minimum: 'err',
  reorder_point: 'warn',
  forecast: 'neutral',
  expiring_stock: 'warn',
  on_order: 'line',
} as const;

type Draft = Record<string, { packages: number | null; supplierId: string }>;

const draftOf = (s: Suggestion): Draft =>
  Object.fromEntries(
    s.lines.map((l) => [l.productId, { packages: l.packages, supplierId: l.supplierId ?? '' }]),
  );

/**
 * A purchase suggestion (sheet over /estoque): what the deterministic engine proposes per product
 * and why (minimum, reorder point, forecast, expiry, hyaluronidase safety, what is on order). The
 * person edits quantities and suppliers and confirms; that creates draft orders per supplier.
 * An AI explanation can be asked for (its cost is shown first and metered); the AI only proposes.
 */
export function SuggestionSheet({
  mode,
  suggestionId,
}: {
  mode: 'intercepted' | 'page';
  suggestionId: string;
}) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(params)}
      size="xl"
      title={t('purchasing.suggestion.title')}
      description={t('purchasing.suggestion.description')}
    >
      <SuggestionView suggestionId={suggestionId} />
    </RouteSheet>
  );
}

function SuggestionView({ suggestionId }: { suggestionId: string }) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [s, setS] = useState<Suggestion | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const load = useCallback(
    () =>
      call((api) =>
        api.GET('/purchasing/suggestions/{suggestionId}', { params: { path: { suggestionId } } }),
      ).then((r) => {
        setS(r);
        setDraft((d) => (Object.keys(d).length ? d : draftOf(r)));
      }),
    [call, suggestionId],
  );
  useEffect(() => void load().catch(() => overlay.close()), [load, overlay]);
  const canSuppliers = can('purchasing.supplier.read');
  useEffect(() => {
    if (!canSuppliers) return;
    let live = true;
    call((api) => api.GET('/purchasing/suppliers', { params: { query: { limit: 100 } } })).then(
      (r) => live && setSuppliers(r.items.filter((x) => x.active)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, canSuppliers]);

  if (!s) return <Skeleton height={520} />;
  const editable = s.status === 'open' && can('purchasing.order.write');
  const chosen = s.lines.filter((l) => (draft[l.productId]?.packages ?? 0) > 0);
  const missingSupplier = chosen.some((l) => !draft[l.productId]?.supplierId);
  const total = sumMoney(
    chosen.map((l) =>
      l.unitPrice && draft[l.productId]?.supplierId === l.supplierId
        ? {
            amountCents: l.unitPrice.amountCents * (draft[l.productId]?.packages ?? 0),
            currency: l.unitPrice.currency,
          }
        : null,
    ),
  );
  const set = (productId: string, patch: Partial<Draft[string]>) =>
    setDraft((d) => ({
      ...d,
      [productId]: { ...{ packages: 0, supplierId: '' }, ...d[productId], ...patch },
    }));

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await call((api) =>
        api.POST('/purchasing/suggestions/{suggestionId}/confirm', {
          params: { path: { suggestionId } },
          body: {
            lines: chosen.map((l) => ({
              productId: l.productId,
              packages: draft[l.productId]!.packages!,
              supplierId: draft[l.productId]!.supplierId || null,
            })),
            notes: notes.trim() || null,
          },
        }),
      );
      overlay.closeAfterSave(t('purchasing.suggestion.ordersCreated', { n: r.orders.length }));
    } catch (err) {
      setError(err);
      toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stock-sheet">
      <header className="stock-lot-head">
        <div className="stock-cell">
          <strong>{t('purchasing.suggestion.generated', { at: instant(s.generatedAt, locale) })}</strong>
          {s.generatedBy && <span className="small muted">{s.generatedBy.name}</span>}
        </div>
        <Pill tone={STATUS_TONE[s.status]}>{t(`purchasing.suggestion.status.${s.status}`)}</Pill>
      </header>
      {s.status === 'dismissed' && s.dismissReason && (
        <p className="stock-banner">
          {t('purchasing.suggestion.dismissedBecause', { reason: s.dismissReason })}
        </p>
      )}
      {s.status === 'ordered' && s.orderIds.length > 0 && (
        <p className="stock-banner">
          {t('purchasing.suggestion.orderedInto')}{' '}
          {s.orderIds.map((id, i) => (
            <Link key={id} className="stock-link" href={HREF.order(id)}>
              {t('purchasing.suggestion.orderN', { n: i + 1 })}
            </Link>
          ))}
        </p>
      )}
      {s.lines.length === 0 ? (
        <p className="small muted">{t('purchasing.suggestion.nothing')}</p>
      ) : (
        <ul className="stock-suggestion-lines">
          {s.lines.map((l, i) => (
            <SuggestionRow
              key={l.productId}
              line={l}
              index={i}
              draft={draft[l.productId] ?? { packages: 0, supplierId: '' }}
              editable={editable}
              suppliers={suppliers}
              error={error}
              onChange={(patch) => set(l.productId, patch)}
            />
          ))}
        </ul>
      )}

      <AiPanel
        suggestion={s}
        onExplained={(next) => setS(next)}
        onApply={(productId, packages) => set(productId, { packages })}
        editable={editable}
      />

      {editable && s.lines.length > 0 && (
        <section className="stock-subsection stock-confirm" aria-labelledby="suggestion-confirm">
          <h3 id="suggestion-confirm" className="stock-subtitle">
            {t('purchasing.suggestion.confirmTitle')}
          </h3>
          <p className="small muted">{t('purchasing.suggestion.confirmHint')}</p>
          <p className="stock-total">
            {t('purchasing.suggestion.confirmSummary', {
              n: chosen.length,
              packages: chosen.reduce((n, l) => n + (draft[l.productId]?.packages ?? 0), 0),
            })}{' '}
            <strong>{total ? money(total, locale) : ''}</strong>
          </p>
          {missingSupplier && <p className="small stock-bad">{t('purchasing.suggestion.missingSupplier')}</p>}
          <Field label={t('purchasing.order.notes')} optional>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={2} />
          </Field>
          <div className="stock-form__actions">
            {can('purchasing.suggestion.generate') && (
              <Button variant="quiet" onClick={() => setDismissing(true)}>
                {t('purchasing.suggestion.dismiss')}
              </Button>
            )}
            <Button
              loading={busy}
              disabled={chosen.length === 0 || missingSupplier}
              onClick={() => void confirm()}
            >
              {t('purchasing.suggestion.confirm')}
            </Button>
          </div>
        </section>
      )}
      <ReasonModal
        open={dismissing}
        onOpenChange={setDismissing}
        title={t('purchasing.suggestion.dismissTitle')}
        confirmLabel={t('purchasing.suggestion.dismiss')}
        onConfirm={async (reason) => {
          await call((api) =>
            api.POST('/purchasing/suggestions/{suggestionId}/dismiss', {
              params: { path: { suggestionId } },
              body: { reason },
            }),
          );
          setDismissing(false);
          overlay.closeAfterSave();
        }}
      />
    </div>
  );
}

function SuggestionRow({
  line: l,
  index,
  draft,
  editable,
  suppliers,
  error,
  onChange,
}: {
  line: SuggestionLine;
  index: number;
  draft: Draft[string];
  editable: boolean;
  suppliers: Supplier[];
  error: unknown;
  onChange: (patch: Partial<Draft[string]>) => void;
}) {
  const { t, locale } = useApp();
  const safety = l.reasons.includes('hyaluronidase_safety');
  const reduced = safety && (draft.packages ?? 0) < l.packages;
  const options =
    suppliers.some((s) => s.id === l.supplierId) || !l.supplierId
      ? suppliers
      : [{ id: l.supplierId, name: l.supplierName ?? '' } as Supplier, ...suppliers];
  return (
    <li className={`stock-suggestion${safety ? ' stock-suggestion--safety' : ''}`}>
      <div className="stock-suggestion__head">
        <Link className="stock-link" href={HREF.product(l.productId)}>
          <strong>{l.productName}</strong>
        </Link>
        <KindPill kind={l.productKind as 'toxin'} />
        {l.reasons.map((r) => (
          <Pill key={r} size="sm" tone={REASON_TONE[r]}>
            {t(`purchasing.reason.${r}`)}
          </Pill>
        ))}
      </div>
      <p className="small muted">
        {[
          t('purchasing.suggestion.usable', { qty: quantity(l.usablePackages, locale, 2) }),
          l.incomingPackages ? t('stock.incoming', { n: l.incomingPackages }) : null,
          l.dailyUse > 0
            ? t('purchasing.suggestion.dailyUse', { qty: withUnit(t, l.dailyUse, l.stockUnit, locale) })
            : null,
          l.daysLeft !== null ? t('stock.daysLeft.n', { n: Math.floor(l.daysLeft) }) : null,
          t('purchasing.suggestion.rule', {
            min: l.minPackages,
            reorder: l.reorderPointPackages,
            target: l.targetPackages,
          }),
          t('purchasing.suggestion.leadTime', { n: l.leadTimeDays }),
          l.wasteQuantity > 0
            ? t('purchasing.suggestion.waste', { qty: withUnit(t, l.wasteQuantity, l.stockUnit, locale) })
            : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {l.useFirstLot && (
        <p className="small">
          {t('stock.useFirstLong', {
            code: l.useFirstLot.code,
            date: calendarDate(l.useFirstLot.expiresOn, locale),
          })}
        </p>
      )}
      <div className="stock-line">
        <Field
          label={t('purchasing.order.packages')}
          hint={t('purchasing.suggestion.proposed', { n: l.packages })}
          error={reduced ? t('purchasing.suggestion.safetyReduced') : undefined}
        >
          <NumberInput
            value={draft.packages}
            onValueChange={(v) => onChange({ packages: v })}
            min={0}
            max={100_000}
            disabled={!editable}
          />
        </Field>
        <Field
          label={t('purchasing.col.supplier')}
          error={fieldMessage(t, error, `lines.${index}.supplierId`)}
        >
          <Select
            disabled={!editable || options.length === 0}
            value={draft.supplierId}
            placeholder={t('purchasing.suggestion.chooseSupplier')}
            onValueChange={(v) => onChange({ supplierId: v })}
            options={options.map((s) => ({ value: s.id, label: s.name }))}
          />
        </Field>
        <div className="stock-cell stock-line__price">
          <span className="small muted">{t('purchasing.col.unitPrice')}</span>
          <span>
            {draft.supplierId === l.supplierId
              ? money(l.unitPrice, locale)
              : t('purchasing.suggestion.priceFromSupplier')}
          </span>
        </div>
      </div>
    </li>
  );
}

/** The optional AI explanation: cost first, then the explanation and its proposals (applied by a person). */
function AiPanel({
  suggestion: s,
  onExplained,
  onApply,
  editable,
}: {
  suggestion: Suggestion;
  onExplained: (s: Suggestion) => void;
  onApply: (productId: string, packages: number) => void;
  editable: boolean;
}) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const ai = s.ai;
  const explain = async () => {
    setBusy(true);
    try {
      const next = await call((api) =>
        api.POST('/purchasing/suggestions/{suggestionId}/explain', {
          params: { path: { suggestionId: s.id } },
          body: { acceptCost: true },
        }),
      );
      onExplained(next);
      toast.success(t('purchasing.ai.done'));
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };
  if (!ai.explanation && (!can('purchasing.suggestion.ai') || s.status !== 'open' || s.lines.length === 0))
    return null;
  return (
    <section className="stock-subsection stock-ai" aria-labelledby="suggestion-ai">
      <h3 id="suggestion-ai" className="stock-subtitle">
        <Sparkle aria-hidden="true" /> {t('purchasing.ai.title')}
      </h3>
      {ai.explanation ? (
        <>
          <p className="stock-ai__text">{ai.explanation}</p>
          {ai.proposals.length > 0 && (
            <ul className="stock-list">
              {ai.proposals.map((p) => (
                <li key={p.productId}>
                  <strong>{p.productName}</strong>
                  <span className="small">{t('purchasing.ai.proposal', { n: p.packages })}</span>
                  <span className="small muted">{p.reason}</span>
                  {editable && (
                    <Button size="sm" variant="ghost" onClick={() => onApply(p.productId, p.packages)}>
                      {t('purchasing.ai.apply')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="small muted">
            {[
              t('purchasing.ai.disclaimer'),
              ai.requestedBy ? t('purchasing.ai.requestedBy', { name: ai.requestedBy.name }) : null,
              ai.cost ? t('purchasing.ai.cost', { cost: money(ai.cost, locale) }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </>
      ) : !ai.available ? (
        <p className="small muted">{t('purchasing.ai.notConfigured')}</p>
      ) : (
        <>
          <p className="small">{t('purchasing.ai.intro')}</p>
          <p className="small">
            {ai.estimate
              ? t('purchasing.ai.estimate', { cost: money(ai.estimate, locale) })
              : t('purchasing.ai.noPrice')}
          </p>
          <Checkbox checked={accepted} onCheckedChange={setAccepted} label={t('purchasing.ai.accept')} />
          <div className="stock-actions">
            <Button
              size="sm"
              variant="nacre"
              loading={busy}
              disabled={!accepted}
              onClick={() => void explain()}
              leadingIcon={<Sparkle aria-hidden="true" />}
            >
              {t('purchasing.ai.ask')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
