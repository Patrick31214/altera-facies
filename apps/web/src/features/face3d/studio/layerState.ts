import { LAYER_IDS, PACK_LAYER_IDS, type LayerId, type LayerStatus, type StudioHead } from '../model';

/** Layer rows of the "Camadas" panel: status from the head, visibility and opacity from the person. Pure. */

export interface LayerView {
  readonly visible: boolean;
  /** 0–100. */
  readonly opacity: number;
}

/** Opening view (screen 2): translucent skin over muscles and vessels; SMAS, bone and risk zones off. */
export const DEFAULT_LAYER_VIEW: Record<LayerId, LayerView> = {
  skin: { visible: true, opacity: 30 },
  fat: { visible: true, opacity: 40 },
  smas_ligaments: { visible: false, opacity: 60 },
  muscles: { visible: true, opacity: 100 },
  arteries: { visible: true, opacity: 100 },
  veins: { visible: true, opacity: 100 },
  nerves: { visible: true, opacity: 100 },
  bone: { visible: false, opacity: 100 },
  risk_zones: { visible: false, opacity: 100 },
  planned_points: { visible: true, opacity: 100 },
};

/** Without any installed anatomy the skin opens opaque (there is nothing to see through it). */
export const SKIN_ONLY_VIEW: LayerView = { visible: true, opacity: 100 };

export interface LayerRowModel {
  readonly id: LayerId;
  readonly status: LayerStatus;
  readonly url: string | null;
  readonly visible: boolean;
  readonly opacity: number;
  /** Rows with a slider (risk zones, scan mesh and planned points only toggle). */
  readonly hasOpacity: boolean;
  /** Not installed or incompatible: the row is shown disabled, the layer is never faked. */
  readonly disabled: boolean;
}

export const TOGGLE_ONLY: readonly LayerId[] = ['risk_zones', 'planned_points'];

export function statusOf(
  head: StudioHead | undefined,
  id: LayerId,
): { status: LayerStatus; url: string | null } {
  if (id === 'skin' || id === 'planned_points') return { status: 'available', url: null };
  const entry = head?.layers.find((l) => l.id === id);
  if (!entry) return { status: 'not_installed', url: null };
  // An "installed" layer without a file cannot be shown: treat it as not installed rather than fake it.
  if (entry.status === 'installed' && !entry.url) return { status: 'not_installed', url: null };
  return { status: entry.status, url: entry.status === 'installed' ? entry.url : null };
}

export function hasInstalledAnatomy(head: StudioHead | undefined): boolean {
  return PACK_LAYER_IDS.some((id) => statusOf(head, id).status === 'installed');
}

export function layerRows(
  head: StudioHead | undefined,
  views: Partial<Record<LayerId, LayerView>>,
): LayerRowModel[] {
  const anatomy = hasInstalledAnatomy(head);
  return LAYER_IDS.map((id) => {
    const { status, url } = statusOf(head, id);
    const fallback = id === 'skin' && !anatomy ? SKIN_ONLY_VIEW : DEFAULT_LAYER_VIEW[id];
    const view = views[id] ?? fallback;
    const disabled = status === 'not_installed' || status === 'incompatible';
    return {
      id,
      status,
      url,
      visible: disabled ? false : view.visible,
      opacity: view.opacity,
      hasOpacity: !TOGGLE_ONLY.includes(id),
      disabled,
    };
  });
}

/** Whether any anatomy layer from the pack is on (the "Projeção anatômica estimada" notice must show). */
export function anatomyShown(rows: readonly LayerRowModel[]): boolean {
  return rows.some(
    (r) => r.status === 'installed' && r.visible && r.id !== 'skin' && r.id !== 'planned_points',
  );
}
