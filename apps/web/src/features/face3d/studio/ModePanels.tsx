'use client';

import { DEFAULT_HEAT_RANGE_MM, heatMapGradientCss } from '@af/face3d/colormap';
import { Button, ComingSoon, EmptyState, GlassPanel, Icon, Slider } from '@af/ui';
import { ArrowCounterClockwise, ChartBar, MagicWand, ScanSmiley } from '@phosphor-icons/react';
import { useApp } from '@/lib/app-context';
import { signedNumber } from './format';
import {
  clampProfileValue,
  SIMULATION_PROFILES,
  type SimulationProfile,
  type SimulationValues,
} from './simulationProfiles';
import type { StudioEvolution } from './types';

const LEGEND = heatMapGradientCss(9);

export interface EvolutionPanelProps {
  readonly evolution: StudioEvolution | null;
  /** The comparison does not match the displayed head (another topology): the heat map is not shown. */
  readonly mismatch: boolean;
  readonly onCompare: (() => void) | null;
}

/** Evolução: heat-map legend and the volume change per region (Beauty Evolution). */
export function EvolutionPanel({ evolution, mismatch, onCompare }: EvolutionPanelProps) {
  const { t, locale } = useApp();
  const eyebrow = (
    <span className="studio-eyebrow">
      <Icon icon={ChartBar} size={14} />
      {t('studio.evolution.title')}
    </span>
  );
  if (!evolution || mismatch) {
    return (
      <GlassPanel className="studio-mode" eyebrow={eyebrow}>
        <EmptyState
          title={t('studio.evolution.empty')}
          action={
            onCompare ? (
              <Button size="sm" variant="ghost" onClick={onCompare}>
                {t('studio.compareSessions')}
              </Button>
            ) : undefined
          }
        />
      </GlassPanel>
    );
  }
  const range = evolution.rangeMm ?? DEFAULT_HEAT_RANGE_MM;
  const mm = (v: number) => t('studio.evolution.mm', { value: signedNumber(v, locale, 1) });
  return (
    <GlassPanel className="studio-mode" eyebrow={eyebrow} data-testid="studio-evolution">
      <p className="studio-muted-small">
        {t('studio.evolution.compare', {
          compare: evolution.compareLabel,
          baseline: evolution.baselineLabel,
        })}{' '}
        · {t('studio.evolution.alignment')}
      </p>
      <figure className="studio-legend">
        <figcaption className="af-visually-hidden">{t('studio.evolution.legend')}</figcaption>
        <div className="studio-legend__bar" style={{ background: LEGEND }} aria-hidden="true" />
        <div className="studio-legend__ticks">
          <span>
            {mm(-range)}
            <span className="studio-muted-small">{t('studio.evolution.loss')}</span>
          </span>
          <span>{mm(0)}</span>
          <span>
            {mm(range)}
            <span className="studio-muted-small">{t('studio.evolution.gain')}</span>
          </span>
        </div>
      </figure>
      {evolution.regions.length === 0 ? (
        <p className="studio-note">{t('studio.evolution.noRegions')}</p>
      ) : (
        <table className="studio-table">
          <caption className="af-visually-hidden">{t('studio.evolution.table')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('studio.evolution.region')}</th>
              <th scope="col" className="studio-num">
                {t('studio.evolution.volume')}
              </th>
              <th scope="col" className="studio-num">
                {t('studio.evolution.mean')}
              </th>
            </tr>
          </thead>
          <tbody>
            {evolution.regions.map((r) => (
              <tr key={r.id}>
                <th scope="row">{r.label}</th>
                <td className="studio-num">
                  {t('studio.evolution.ml', { value: signedNumber(r.volumeMl, locale, 2) })}
                </td>
                <td className="studio-num">
                  {r.meanMm !== null && r.meanMm !== undefined ? mm(r.meanMm) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="studio-real">{t('studio.evolution.real')}</p>
    </GlassPanel>
  );
}

export interface SimulationPanelProps {
  readonly values: SimulationValues;
  readonly onChange: (values: SimulationValues) => void;
  /** Profiles the head cannot simulate (none of their regions exist). */
  readonly unavailable: ReadonlySet<SimulationProfile['id']>;
  /** null while the head is loading; false when the head has no region map. */
  readonly hasRegions: boolean | null;
}

/** Simulação: one volume slider per area; the 3D shows the illustrative deformation (always watermarked). */
export function SimulationPanel({ values, onChange, unavailable, hasRegions }: SimulationPanelProps) {
  const { t, locale } = useApp();
  const fmt = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <GlassPanel
      className="studio-mode"
      data-testid="studio-simulation"
      eyebrow={
        <span className="studio-eyebrow">
          <Icon icon={MagicWand} size={14} />
          {t('studio.simulation.title')}
        </span>
      }
      actions={
        hasRegions ? (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => onChange({})}
            leadingIcon={<Icon icon={ArrowCounterClockwise} size={14} />}
          >
            {t('studio.simulation.reset')}
          </Button>
        ) : undefined
      }
    >
      <p className="studio-note">{t('studio.simulation.intro')}</p>
      {hasRegions === null ? (
        <p className="studio-muted-small" role="status">
          {t('studio.simulation.waiting')}
        </p>
      ) : !hasRegions ? (
        <p className="studio-note" role="status">
          {t('studio.simulation.noRegions')}
        </p>
      ) : (
        <ul className="studio-sim">
          {SIMULATION_PROFILES.map((profile) => {
            const name = t(`studio.simulation.profile.${profile.id}`);
            const value = clampProfileValue(profile, values[profile.id] ?? 0);
            const off = unavailable.has(profile.id);
            return (
              <li key={profile.id} className="studio-sim__row">
                <span className="studio-sim__name">{name}</span>
                <Slider
                  tone="pearl"
                  size="sm"
                  min={profile.minMl}
                  max={profile.maxMl}
                  step={profile.stepMl}
                  value={value}
                  disabled={off}
                  onValueChange={(v) => onChange({ ...values, [profile.id]: clampProfileValue(profile, v) })}
                  aria-label={t('studio.simulation.slider', { region: name })}
                  valueText={(v) => t('studio.simulation.value', { value: fmt.format(v) })}
                />
                <span className="studio-sim__value">
                  {off
                    ? t('studio.simulation.unavailable')
                    : t('studio.simulation.value', { value: fmt.format(value) })}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </GlassPanel>
  );
}

/** AR ao vivo: the live mirror is its own screen; this mode leads there. */
export function ArPanel({ arHref }: { readonly arHref: string | null }) {
  const { t } = useApp();
  return (
    <GlassPanel
      className="studio-mode"
      eyebrow={
        <span className="studio-eyebrow">
          <Icon icon={ScanSmiley} size={14} />
          {t('studio.ar.title')}
        </span>
      }
    >
      <p className="studio-note">{t('studio.ar.body')}</p>
      {arHref ? (
        <Button href={arHref} variant="nacre" size="sm" leadingIcon={<Icon icon={ScanSmiley} size={14} />}>
          {t('studio.ar.open')}
        </Button>
      ) : (
        <ComingSoon variant="card" />
      )}
    </GlassPanel>
  );
}
