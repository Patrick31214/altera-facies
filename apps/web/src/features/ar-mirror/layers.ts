import { type LayerId, type LayerStatus } from '@/features/face3d/model';

/** The bottom layer switcher (Músculos · Vasos · Nervos · Pontos · Antes / depois), as on iOS. */
export const MIRROR_LAYERS = ['muscles', 'vessels', 'nerves', 'points', 'before_after'] as const;
export type MirrorLayer = (typeof MIRROR_LAYERS)[number];

/** The licensed anatomy layers each entry draws, in draw order (contracts.md §6). */
export const ANATOMY_LAYERS: Record<MirrorLayer, readonly LayerId[]> = {
  muscles: ['muscles'],
  vessels: ['veins', 'arteries'],
  nerves: ['nerves'],
  points: [],
  before_after: [],
};

export const DEFAULT_OPACITY: Record<MirrorLayer, number> = {
  muscles: 0.85,
  vessels: 0.9,
  nerves: 0.9,
  points: 1,
  before_after: 1,
};

export interface MirrorLayerInput {
  readonly id: LayerId;
  readonly status: LayerStatus;
  /** AR pack ZIP (short-lived signed URL). */
  readonly packUrl?: string;
}

/**
 * - `available`: can be shown;
 * - `loading`: its packs are downloading and being verified;
 * - `coming_soon`: a licensed pack is not installed — "Em breve", nothing drawn (law 14, never faked);
 * - `incompatible`: the installed pack targets another head model;
 * - `failed`: the pack could not be downloaded or failed verification — nothing drawn;
 * - `no_data`: built, but nothing to show for this patient (never "Em breve").
 */
export type LayerAvailability =
  'available' | 'loading' | 'coming_soon' | 'incompatible' | 'failed' | 'no_data';

export type PackState = 'loading' | 'ready' | 'failed';

export function availability(
  layer: MirrorLayer,
  inputs: readonly MirrorLayerInput[],
  packs: Readonly<Partial<Record<LayerId, PackState>>>,
  data: { plannedPoints: number; beforeAfter: boolean },
): LayerAvailability {
  if (layer === 'points') return data.plannedPoints > 0 ? 'available' : 'no_data';
  if (layer === 'before_after') return data.beforeAfter ? 'available' : 'no_data';
  const needed = ANATOMY_LAYERS[layer];
  const byId = new Map(inputs.map((l) => [l.id, l]));
  // Every anatomy layer of the entry must be installed (vessels = arteries and veins), as on iOS.
  for (const id of needed) {
    const input = byId.get(id);
    // Pack layers are drawable only from an installed pack; `available` is for skin and planned points.
    if (!input || input.status === 'not_installed' || input.status === 'available') return 'coming_soon';
    if (input.status === 'incompatible') return 'incompatible';
    if (!input.packUrl) return 'failed';
  }
  const states = needed.map((id) => packs[id]);
  if (states.some((s) => s === 'failed')) return 'failed';
  if (states.some((s) => s !== 'ready')) return 'loading';
  return 'available';
}

/** The pack layers to download: installed ones with a pack URL. */
export function packsToLoad(inputs: readonly MirrorLayerInput[]): { id: LayerId; url: string }[] {
  const wanted = new Set<LayerId>(Object.values(ANATOMY_LAYERS).flat());
  return inputs.flatMap((l) =>
    l.status === 'installed' && l.packUrl && wanted.has(l.id) ? [{ id: l.id, url: l.packUrl }] : [],
  );
}
