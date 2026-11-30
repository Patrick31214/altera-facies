import type { ReactNode } from 'react';
import type {
  FaceSourceId,
  LayerId,
  PlannedPointView,
  PointSide,
  ProductKind,
  QuantityUnit,
  StudioHead,
  SurfaceAnchor,
} from '../model';

/** Props of the 3D Face Studio (screen 2). Fully props-driven: the page loads the data, the Studio displays it. */

export type StudioTab = 'anatomy' | 'planning' | 'evolution' | 'ar' | 'simulation';
export const STUDIO_TABS: readonly StudioTab[] = ['anatomy', 'planning', 'evolution', 'ar', 'simulation'];

export interface StudioPatient {
  readonly id: string;
  readonly name: string;
  readonly ageYears: number | null;
  readonly avatarUrl?: string | null;
  /** "Sessão 3 · 26 nov 2026 · Dra. Marina Alves". */
  readonly sessionLine?: string | null;
}

export type StudioSourceStatus = 'ready' | 'processing' | 'not_available' | 'not_installed';

export interface StudioSource {
  readonly id: FaceSourceId;
  readonly status: StudioSourceStatus;
  /** Present when `status` is ready. */
  readonly head?: StudioHead;
  /** Selector label ("Helena · 3D real", "Modelo feminino"). */
  readonly label: string;
  /** Origin card detail ("alinhado à sessão 1"). */
  readonly detail?: string;
}

export interface StudioProductChoice {
  readonly id: string;
  readonly kind: ProductKind;
  readonly name: string;
  readonly unit: QuantityUnit;
  readonly lots: readonly {
    readonly id: string;
    readonly code: string;
    readonly expiresOn?: string | null;
  }[];
}

export interface StudioChoice {
  readonly id: string;
  readonly label: string;
}

/** A treatment region of the clinical record ("glabella", "crows_feet"…), with its label. */
export interface StudioTreatmentRegion {
  readonly id: string;
  readonly label: string;
  /** Has a left and a right side (else always on the midline). */
  readonly lateralised: boolean;
}

export interface StudioHistoryEntry {
  readonly id: string;
  /** ISO 8601 time. */
  readonly at: string;
  readonly title: string;
  readonly detail?: string;
  readonly href?: string;
}

export interface StudioCosts {
  readonly productCostCents: number | null;
  readonly patientInvestmentCents: number | null;
  /** ISO 4217. */
  readonly currency: string;
}

export interface StudioMapping {
  /** "Sessão 3". */
  readonly sessionLabel: string | null;
  readonly points: readonly PlannedPointView[];
  readonly costs?: StudioCosts | null;
  readonly history: readonly StudioHistoryEntry[];
  /** Whether points can be added, edited and removed here (also needs `permissions.editPoints`). */
  readonly editable: boolean;
  /** Choices of the point form. */
  readonly products: readonly StudioProductChoice[];
  readonly depths: readonly StudioChoice[];
  readonly techniques: readonly StudioChoice[];
  readonly muscles: readonly StudioChoice[];
  /**
   * Treatment regions of the clinical record. When present, the point form asks for the region and side (suggested
   * from the picked surface region) and the points' `regionId` is one of these ids.
   */
  readonly treatmentRegions?: readonly StudioTreatmentRegion[];
  /** The suggested treatment region for a point picked on a surface region of the head. */
  readonly suggestTreatmentRegion?: (
    faceRegionId: string | null,
    kind: ProductKind,
  ) => { readonly regionId: string; readonly side: PointSide } | null;
}

export interface PointFormValues {
  readonly productKind: ProductKind;
  readonly productId: string | null;
  readonly productName: string | null;
  readonly lotId: string | null;
  readonly lotCode: string | null;
  readonly quantity: { readonly value: number; readonly unit: QuantityUnit };
  readonly depthId: string | null;
  readonly techniqueId: string | null;
  readonly targetMuscleId: string | null;
  /** Depth below the skin for the anchor, mm. */
  readonly depthMm: number;
  /** Face region of the anchor, when the head has a region map. */
  readonly regionId: string | null;
  /** The treatment region and side chosen in the form (when the mapping has `treatmentRegions`). */
  readonly treatmentRegion?: { readonly regionId: string; readonly side: PointSide } | null;
}

export interface StudioSafetyItem {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  /** Goes straight to where the item is fixed (law 13). */
  readonly href?: string;
}

export interface StudioTimelineItem {
  readonly id: string;
  /** "12 mar · Sessão 1". */
  readonly label: string;
  readonly state: 'done' | 'current' | 'upcoming';
  readonly href: string;
}

export interface StudioEvolutionRegion {
  readonly id: string;
  readonly label: string;
  readonly volumeMl: number;
  readonly meanMm?: number | null;
}

export interface StudioEvolution {
  readonly baselineLabel: string;
  readonly compareLabel: string;
  /** Signed displacement per model vertex of the displayed head, mm. */
  readonly perVertexMm: Float32Array;
  readonly regions: readonly StudioEvolutionRegion[];
  /** Heat-map range, mm (default 2). */
  readonly rangeMm?: number;
}

export interface StudioPermissions {
  readonly editPoints: boolean;
  readonly saveMap: boolean;
  readonly present: boolean;
  readonly compareSessions: boolean;
  readonly simulate: boolean;
  readonly viewCosts: boolean;
  readonly exportImage: boolean;
  readonly ar: boolean;
}

export interface FaceStudioProps {
  /** null: built-in models only (route /estudio-3d). */
  readonly patient: StudioPatient | null;
  /** Where "Pacientes" (or back) goes. */
  readonly backHref: string;
  readonly sources: readonly StudioSource[];
  readonly activeSource: FaceSourceId;
  readonly onSourceChange: (source: FaceSourceId) => void;
  readonly tab: StudioTab;
  /** The page keeps the tab in the URL (law 11). */
  readonly onTabChange: (tab: StudioTab) => void;
  readonly mapping: StudioMapping;
  readonly onAddPoint?: (anchor: SurfaceAnchor, form: PointFormValues) => Promise<void> | void;
  readonly onUpdatePoint?: (id: string, form: PointFormValues, anchor: SurfaceAnchor) => Promise<void> | void;
  readonly onRemovePoint?: (id: string) => Promise<void> | void;
  readonly onSaveMap?: () => Promise<void> | void;
  readonly onPresent?: () => void;
  readonly onCompareSessions?: () => void;
  /** `emergencyHref` null: no emergency protocol page on this surface (the button is not shown). */
  readonly safety: { readonly items: readonly StudioSafetyItem[]; readonly emergencyHref: string | null } | null;
  /** Where the clinical checklist is completed (pill link when something is pending). */
  readonly checklistHref?: string;
  readonly timeline: readonly StudioTimelineItem[];
  readonly evolution: StudioEvolution | null;
  readonly permissions: StudioPermissions;
  /** The AR mirror for this patient (null when not available on this device). */
  readonly arHref: string | null;
  /** The page's own floating content over the viewport (processing progress, "Novo 3D por fotos"). */
  readonly viewportAside?: ReactNode;
}

export type { LayerId };
