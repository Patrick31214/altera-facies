import type { FaceRegionId } from '../model';

/**
 * Simulation controls of the Studio: each slider adds (or removes) volume over one or more face regions, split by
 * fixed anatomical weights (lips follow the 1 : 1.6 upper:lower reference; paired regions split evenly). The
 * displacement itself is computed by @af/face3d `simulateVolumes`. Always illustrative, never a prediction.
 */

export interface SimulationProfile {
  readonly id: 'lips' | 'malar' | 'chin' | 'jawline' | 'temples' | 'nasolabial';
  readonly regions: readonly { readonly region: FaceRegionId; readonly weight: number }[];
  /** Slider range and step, ml. */
  readonly minMl: number;
  readonly maxMl: number;
  readonly stepMl: number;
}

export const SIMULATION_PROFILES: readonly SimulationProfile[] = [
  {
    id: 'lips',
    regions: [
      { region: 'upper_lip', weight: 1 },
      { region: 'lower_lip', weight: 1.6 },
    ],
    minMl: 0,
    maxMl: 2,
    stepMl: 0.1,
  },
  {
    id: 'malar',
    regions: [
      { region: 'cheek_left', weight: 1 },
      { region: 'cheek_right', weight: 1 },
    ],
    minMl: 0,
    maxMl: 3,
    stepMl: 0.1,
  },
  { id: 'chin', regions: [{ region: 'chin', weight: 1 }], minMl: 0, maxMl: 2, stepMl: 0.1 },
  {
    id: 'jawline',
    regions: [
      { region: 'jawline_left', weight: 1 },
      { region: 'jawline_right', weight: 1 },
    ],
    minMl: 0,
    maxMl: 4,
    stepMl: 0.2,
  },
  {
    id: 'temples',
    regions: [
      { region: 'temple_left', weight: 1 },
      { region: 'temple_right', weight: 1 },
    ],
    minMl: 0,
    maxMl: 2,
    stepMl: 0.1,
  },
  {
    id: 'nasolabial',
    regions: [
      { region: 'nasolabial_left', weight: 1 },
      { region: 'nasolabial_right', weight: 1 },
    ],
    minMl: 0,
    maxMl: 2,
    stepMl: 0.1,
  },
];

export type SimulationValues = Partial<Record<SimulationProfile['id'], number>>;

export interface ProfileTarget {
  readonly regionId: string;
  readonly volumeMl: number;
}

/** Snaps a slider value to the profile's step and range (floating-point safe). */
export function clampProfileValue(profile: SimulationProfile, value: number): number {
  if (!Number.isFinite(value)) return profile.minMl;
  const stepped = Math.round(value / profile.stepMl) * profile.stepMl;
  return Math.round(Math.min(profile.maxMl, Math.max(profile.minMl, stepped)) * 1000) / 1000;
}

/**
 * Volume per region for the slider values. Regions the head does not have are left out and their share goes to
 * the profile's other regions; a profile with none of its regions available contributes nothing (`unavailable`).
 */
export function profileTargets(
  values: SimulationValues,
  availableRegions: ReadonlySet<string>,
  profiles: readonly SimulationProfile[] = SIMULATION_PROFILES,
): { targets: ProfileTarget[]; unavailable: SimulationProfile['id'][] } {
  const targets: ProfileTarget[] = [];
  const unavailable: SimulationProfile['id'][] = [];
  for (const profile of profiles) {
    const regions = profile.regions.filter((r) => availableRegions.has(r.region));
    if (regions.length === 0) {
      unavailable.push(profile.id);
      continue;
    }
    const ml = clampProfileValue(profile, values[profile.id] ?? 0);
    if (ml === 0) continue;
    const total = regions.reduce((s, r) => s + r.weight, 0);
    for (const r of regions) targets.push({ regionId: r.region, volumeMl: (ml * r.weight) / total });
  }
  return { targets, unavailable };
}

/** True when every slider is at zero (no simulation to show). */
export function isNeutral(values: SimulationValues): boolean {
  return Object.values(values).every((v) => !v);
}
