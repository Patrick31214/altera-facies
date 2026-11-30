'use client';

import {
  Button,
  EmptyState,
  formatMoney,
  GlassPanel,
  Icon,
  PillTabs,
  PillTabsPanel,
  useUiText,
} from '@af/ui';
import { MapPin, PencilSimple, ShieldCheck, Siren, Warning, CheckCircle } from '@phosphor-icons/react';
import Link from 'next/link';
import { useState } from 'react';
import { useApp } from '@/lib/app-context';
import { PRODUCT_COLORS, type PlannedPointView } from '../model';
import { kindLabel, pointDetail, pointTitle, quantityText } from './format';
import { productLines, quantityTotals, sortPoints } from './totals';
import type { StudioMapping, StudioSafetyItem } from './types';

export interface FaceMapPanelProps {
  readonly mapping: StudioMapping;
  readonly showCosts: boolean;
  readonly highlightedId: string | null;
  readonly canEdit: boolean;
  readonly regionName: (regionId: string) => string | null;
  readonly muscleName: (muscleId: string) => string | null;
  readonly onSelectPoint: (id: string) => void;
  readonly onEditPoint: (id: string) => void;
}

type MapTab = 'points' | 'products' | 'history';

/** "SMART FACE MAP · SESSÃO 3": the planned points, products with lots, and the map's history. */
export function FaceMapPanel({
  mapping,
  showCosts,
  highlightedId,
  canEdit,
  regionName,
  muscleName,
  onSelectPoint,
  onEditPoint,
}: FaceMapPanelProps) {
  const { t, locale } = useApp();
  const [tab, setTab] = useState<MapTab>('points');
  const points = sortPoints(mapping.points);
  const count = points.length;
  return (
    <GlassPanel
      className="studio-map"
      eyebrow={
        <span className="studio-eyebrow">
          <Icon icon={MapPin} size={14} />
          {mapping.sessionLabel
            ? t('studio.map.eyebrowSession', { session: mapping.sessionLabel })
            : t('studio.map.eyebrow')}
        </span>
      }
      actions={
        <span className="studio-muted-small">
          {count === 1 ? t('studio.map.countOne') : t('studio.map.countMany', { count })}
        </span>
      }
    >
      <PillTabs
        size="sm"
        aria-label={t('studio.map.tabsLabel')}
        value={tab}
        onValueChange={(v) => setTab(v as MapTab)}
        items={[
          { value: 'points', label: t('studio.map.points') },
          { value: 'products', label: t('studio.map.products') },
          { value: 'history', label: t('studio.map.history') },
        ]}
      >
        <PillTabsPanel value="points">
          {count === 0 ? (
            <EmptyState
              title={t('studio.map.empty')}
              description={canEdit ? t('studio.map.emptyEditable') : t('studio.map.emptyReadOnly')}
            />
          ) : (
            <ul className="studio-points" aria-label={t('studio.map.pointsList')}>
              {points.map((p) => (
                <PointRow
                  key={p.id}
                  point={p}
                  active={p.id === highlightedId}
                  canEdit={canEdit}
                  title={pointTitle(p, p.regionId ? regionName(p.regionId) : null, t)}
                  detail={pointDetail(p, t, locale, muscleName)}
                  onSelect={() => onSelectPoint(p.id)}
                  onEdit={() => onEditPoint(p.id)}
                />
              ))}
            </ul>
          )}
        </PillTabsPanel>
        <PillTabsPanel value="products">
          <ProductsList points={mapping.points} />
        </PillTabsPanel>
        <PillTabsPanel value="history">
          <HistoryList mapping={mapping} />
        </PillTabsPanel>
      </PillTabs>
      <Totals points={mapping.points} mapping={mapping} showCosts={showCosts} />
    </GlassPanel>
  );
}

function PointRow({
  point,
  active,
  canEdit,
  title,
  detail,
  onSelect,
  onEdit,
}: {
  point: PlannedPointView;
  active: boolean;
  canEdit: boolean;
  title: string;
  detail: string;
  onSelect: () => void;
  onEdit: () => void;
}) {
  const { t, locale } = useApp();
  const color = PRODUCT_COLORS[point.productKind];
  return (
    <li className={active ? 'studio-point studio-point--active' : 'studio-point'} data-point-id={point.id}>
      <button
        type="button"
        className="studio-point__main"
        onClick={onSelect}
        aria-pressed={active}
        aria-label={`${t('studio.point.select', { label: point.label })}: ${title}, ${detail}`}
      >
        <span className="studio-point__badge" style={{ color, borderColor: color }} aria-hidden="true">
          {point.label}
        </span>
        <span className="studio-point__text">
          <span className="studio-point__title">{title}</span>
          <span className="studio-point__detail">
            {detail}
            {point.status === 'applied' ? ` · ${t('studio.point.applied')}` : ''}
          </span>
        </span>
        <span className={`studio-qty studio-qty--${point.productKind}`}>
          {quantityText(t, point.quantity.value, point.quantity.unit, locale)}
        </span>
      </button>
      {canEdit && (
        <button
          type="button"
          className="studio-point__edit"
          onClick={onEdit}
          aria-label={t('studio.point.edit', { label: point.label })}
        >
          <Icon icon={PencilSimple} size={16} />
        </button>
      )}
    </li>
  );
}

function ProductsList({ points }: { points: readonly PlannedPointView[] }) {
  const { t, locale } = useApp();
  const lines = productLines(points);
  if (lines.length === 0) return <EmptyState title={t('studio.map.productsEmpty')} />;
  return (
    <ul className="studio-products">
      {lines.map((l) => (
        <li key={l.key} className="studio-product">
          <span
            className="studio-product__swatch"
            style={{ background: PRODUCT_COLORS[l.kind] }}
            aria-hidden="true"
          />
          <span className="studio-point__text">
            <span className="studio-point__title">{l.productName ?? kindLabel(t, l.kind)}</span>
            <span className="studio-point__detail">
              {[
                kindLabel(t, l.kind),
                t('studio.map.pointsCount', { count: l.pointIds.length }),
                l.lots.length > 0 ? t('studio.map.lots', { lots: l.lots.join(', ') }) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
          <span className={`studio-qty studio-qty--${l.kind}`}>
            {quantityText(t, l.value, l.unit, locale)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function HistoryList({ mapping }: { mapping: StudioMapping }) {
  const { t } = useApp();
  const { intlLocale } = useUiText();
  if (mapping.history.length === 0) return <EmptyState title={t('studio.map.historyEmpty')} />;
  const fmt = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <ol className="studio-history">
      {mapping.history.map((h) => (
        <li key={h.id} className="studio-history__item">
          <time dateTime={h.at} className="studio-muted-small">
            {fmt.format(new Date(h.at))}
          </time>
          {h.href ? (
            <Link href={h.href} className="studio-history__title">
              {h.title}
            </Link>
          ) : (
            <span className="studio-history__title">{h.title}</span>
          )}
          {h.detail && <span className="studio-point__detail">{h.detail}</span>}
        </li>
      ))}
    </ol>
  );
}

function Totals({
  points,
  mapping,
  showCosts,
}: {
  points: readonly PlannedPointView[];
  mapping: StudioMapping;
  showCosts: boolean;
}) {
  const { t, locale } = useApp();
  const totals = quantityTotals(points);
  const costs = showCosts ? mapping.costs : null;
  if (totals.length === 0 && !costs) return null;
  return (
    <dl className="studio-totals" aria-label={t('studio.map.totals')}>
      {totals.map((q) => (
        <div key={`${q.kind}|${q.unit}`} className="studio-totals__row">
          <dt>{kindLabel(t, q.kind)}</dt>
          <dd>{quantityText(t, q.value, q.unit, locale)}</dd>
        </div>
      ))}
      {costs?.productCostCents !== null && costs?.productCostCents !== undefined && (
        <div className="studio-totals__row">
          <dt>{t('studio.totals.productCost')}</dt>
          <dd>{formatMoney(costs.productCostCents, costs.currency, locale)}</dd>
        </div>
      )}
      {costs?.patientInvestmentCents !== null && costs?.patientInvestmentCents !== undefined && (
        <div className="studio-totals__row studio-totals__row--strong">
          <dt>{t('studio.totals.investment')}</dt>
          <dd>{formatMoney(costs.patientInvestmentCents, costs.currency, locale)}</dd>
        </div>
      )}
    </dl>
  );
}

export interface SafetyCardProps {
  readonly items: readonly StudioSafetyItem[];
  readonly emergencyHref: string | null;
}

/** "SEGURANÇA DESTA SESSÃO": the checklist items and the way into Emergency Assist. */
export function SafetyCard({ items, emergencyHref }: SafetyCardProps) {
  const { t } = useApp();
  return (
    <GlassPanel
      className="studio-safety"
      eyebrow={
        <span className="studio-eyebrow">
          <Icon icon={ShieldCheck} size={14} />
          {t('studio.safety.title')}
        </span>
      }
    >
      <ul className="studio-safety__list">
        {items.map((item) => {
          const body = (
            <>
              <span
                className={item.ok ? 'studio-check studio-check--ok' : 'studio-check studio-check--pending'}
                aria-hidden="true"
              >
                <Icon icon={item.ok ? CheckCircle : Warning} size={14} weight={item.ok ? 'fill' : 'light'} />
              </span>
              <span>{item.label}</span>
              <span className="af-visually-hidden">
                {item.ok ? t('studio.safety.ok') : t('studio.safety.pending')}
              </span>
            </>
          );
          return (
            <li key={item.id} className="studio-safety__item">
              {item.href && !item.ok ? (
                <Link href={item.href} className="studio-safety__link">
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
      {emergencyHref && (
        <Button
          href={emergencyHref}
          variant="danger"
          size="sm"
          fullWidth
          className="studio-emergency"
          leadingIcon={<Icon icon={Siren} size={16} />}
        >
          {t('studio.safety.emergency')}
        </Button>
      )}
    </GlassPanel>
  );
}
