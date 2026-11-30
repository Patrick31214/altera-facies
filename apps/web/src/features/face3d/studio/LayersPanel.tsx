'use client';

import { BRAND_NAME } from '@af/config/brand';
import { ComingSoon, GlassPanel, Icon, LayerRow, Pill, Spinner, Toggle, Tooltip, useUiText } from '@af/ui';
import { CubeFocus, Info, Stack, Warning } from '@phosphor-icons/react';
import { useId, type ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import { LAYER_COLORS, type LayerId } from '../model';
import { layerLabel } from './format';
import type { LayerRowModel } from './layerState';
import type { StudioSource } from './types';

export interface LayersPanelProps {
  readonly rows: readonly LayerRowModel[];
  readonly loading: ReadonlySet<LayerId>;
  readonly failed: ReadonlySet<LayerId>;
  readonly wireframe: boolean;
  readonly onVisibleChange: (id: LayerId, visible: boolean) => void;
  readonly onOpacityChange: (id: LayerId, opacity: number) => void;
  readonly onWireframeChange: (on: boolean) => void;
}

const ANATOMY: readonly LayerId[] = [
  'skin',
  'fat',
  'smas_ligaments',
  'muscles',
  'arteries',
  'veins',
  'nerves',
  'bone',
];
const EXTRAS: readonly LayerId[] = ['risk_zones'];

/** "CAMADAS": one row per layer (swatch, name, opacity, switch); packs not installed show "Em breve", never fakes. */
export function LayersPanel({
  rows,
  loading,
  failed,
  wireframe,
  onVisibleChange,
  onOpacityChange,
  onWireframeChange,
}: LayersPanelProps) {
  const { t } = useApp();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const row = (id: LayerId) => {
    const r = byId.get(id);
    return r ? (
      <LayerLine
        key={id}
        row={r}
        loading={loading.has(id)}
        failed={failed.has(id)}
        onVisibleChange={onVisibleChange}
        onOpacityChange={onOpacityChange}
      />
    ) : null;
  };
  return (
    <GlassPanel
      className="studio-layers"
      eyebrow={
        <span className="studio-eyebrow">
          <Icon icon={Stack} size={14} />
          {t('studio.layers.title')}
        </span>
      }
      actions={<span className="studio-muted-small">{t('studio.layers.opacity')}</span>}
    >
      <div className="studio-layer-list">{ANATOMY.map(row)}</div>
      <div className="studio-layer-list studio-layer-list--extras">
        {EXTRAS.map(row)}
        <LayerRow
          label={t('studio.layer.mesh')}
          color="#C9C0EA"
          visible={wireframe}
          onVisibleChange={onWireframeChange}
        />
        {row('planned_points')}
      </div>
    </GlassPanel>
  );
}

function LayerLine({
  row,
  loading,
  failed,
  onVisibleChange,
  onOpacityChange,
}: {
  row: LayerRowModel;
  loading: boolean;
  failed: boolean;
  onVisibleChange: (id: LayerId, visible: boolean) => void;
  onOpacityChange: (id: LayerId, opacity: number) => void;
}) {
  const { t } = useApp();
  const label = layerLabel(t, row.id);
  const hatch = row.id === 'risk_zones' ? <span className="studio-hatch" /> : undefined;
  if (row.disabled) {
    return <UnavailableLayer row={row} label={label} icon={hatch} />;
  }
  return (
    <div className="studio-layer-row">
      <LayerRow
        label={label}
        color={LAYER_COLORS[row.id]}
        icon={hatch}
        visible={row.visible}
        onVisibleChange={(v) => onVisibleChange(row.id, v)}
        {...(row.hasOpacity
          ? { opacity: row.opacity, onOpacityChange: (o: number) => onOpacityChange(row.id, o) }
          : {})}
      />
      {loading && (
        <span className="studio-layer-status">
          <Spinner size={12} label={t('studio.layer.loading', { layer: label })} />
        </span>
      )}
      {failed && !loading && (
        <Tooltip content={t('studio.layer.loadError', { layer: label })}>
          <button
            type="button"
            className="studio-layer-status studio-layer-status--error"
            aria-label={t('studio.layer.loadError', { layer: label })}
          >
            <Icon icon={Warning} size={14} />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** A layer whose licensed pack is not installed (or targets another head): "Em breve" / "incompatível", disabled. */
function UnavailableLayer({ row, label, icon }: { row: LayerRowModel; label: string; icon?: ReactNode }) {
  const { t } = useApp();
  const id = useId();
  const incompatible = row.status === 'incompatible';
  const hint = incompatible ? t('studio.layer.incompatibleHint') : t('studio.layer.notInstalledHint');
  return (
    <div
      className="af-layer af-layer--hidden studio-layer-unavailable"
      data-layer={row.id}
      data-status={row.status}
    >
      {icon ? (
        <span className="af-layer__icon" aria-hidden="true" style={{ color: LAYER_COLORS[row.id] }}>
          {icon}
        </span>
      ) : (
        <span
          className="af-layer__swatch"
          aria-hidden="true"
          style={{ background: LAYER_COLORS[row.id], opacity: 0.45 }}
        />
      )}
      <span className="af-layer__label" id={`${id}-l`}>
        {label}
      </span>
      <span className="studio-layer-soon" id={`${id}-d`} title={hint}>
        {incompatible ? (
          <Pill tone="warn" size="sm">
            {t('studio.layer.incompatible')}
          </Pill>
        ) : (
          <ComingSoon />
        )}
        <span className="af-visually-hidden">{hint}</span>
      </span>
      <Toggle
        size="sm"
        checked={false}
        disabled
        aria-label={t('studio.layer.visibility', { layer: label })}
        aria-describedby={`${id}-d`}
      />
    </div>
  );
}

export interface OriginCardProps {
  readonly source: StudioSource | undefined;
}

/** "ORIGEM DO 3D": how this head was made and how far to trust it. */
export function OriginCard({ source }: OriginCardProps) {
  const { t, locale } = useApp();
  const { intlLocale } = useUiText();
  const head = source?.head;
  const captured = head?.capturedAt
    ? new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(head.capturedAt),
      )
    : null;
  const accuracy =
    head?.accuracyMm !== null && head?.accuracyMm !== undefined
      ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(head.accuracyMm)
      : null;
  return (
    <GlassPanel
      className="studio-origin"
      eyebrow={
        <span className="studio-eyebrow">
          <Icon icon={CubeFocus} size={14} />
          {t('studio.origin.title')}
        </span>
      }
    >
      {source && (
        <div className="studio-origin__body">
          <p className="studio-origin__title">{t(`studio.origin.${source.id}`)}</p>
          {(captured || source.detail) && (
            <p className="studio-muted-small">{[captured, source.detail].filter(Boolean).join(' · ')}</p>
          )}
          {head && (
            <div className="studio-origin__pills">
              {head.fidelity === 'precise' && (
                <Pill tone="ok" size="sm">
                  {t('studio.origin.precise')}
                </Pill>
              )}
              {head.fidelity === 'precise' && accuracy && (
                <Pill tone="line" size="sm">
                  {t('studio.origin.accuracy', { mm: accuracy })}
                </Pill>
              )}
              {head.fidelity === 'estimated' && (
                <Pill tone="warn" size="sm">
                  {t('studio.origin.estimated')}
                </Pill>
              )}
              {head.fidelity === 'reference' && (
                <Pill tone="line" size="sm">
                  {t('studio.origin.reference')}
                </Pill>
              )}
            </div>
          )}
        </div>
      )}
      <p className="studio-note">{t('studio.origin.notePhotos')}</p>
      <p className="studio-note">{t('studio.origin.noteModels', { brand: BRAND_NAME })}</p>
    </GlassPanel>
  );
}

/** "Projeção anatômica estimada" (law 18): always on screen while anatomy layers are shown. */
export function EstimatedNotice() {
  const { t } = useApp();
  return (
    <aside
      className="studio-notice"
      aria-labelledby="studio-notice-title"
      data-testid="studio-estimated-notice"
    >
      <p className="studio-notice__title" id="studio-notice-title">
        <Icon icon={Info} size={16} />
        {t('studio.notice.title')}
      </p>
      <p className="studio-notice__body">{t('studio.notice.body')}</p>
    </aside>
  );
}
