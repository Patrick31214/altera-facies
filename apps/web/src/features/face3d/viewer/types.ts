import type { EngineAnchor, LocalizedLabel, RegionMap } from '@af/face3d';
import type { CameraPreset, LayerId, SurfaceAnchor } from '../model';

/**
 * Public shapes of the WebGL engine. This file imports no three.js code, so React components can depend on the
 * types without pulling the engine into the route's first-load bundle.
 */

export type ViewerStatus = 'loading' | 'ready' | 'context-lost' | 'error';

export interface FaceViewerOptions {
  /** "simulação ilustrativa" from the message catalog: burnt into screenshots of simulations and heat maps. */
  readonly watermarkText: string;
  /** Locale for structure labels (default pt-BR). */
  readonly locale?: 'pt-BR' | 'en' | 'es';
  /** Device pixel ratio cap; default 1.5 on touch-first devices, 2 otherwise. */
  readonly maxPixelRatio?: number;
  /** Skip eased camera transitions (default: the user's prefers-reduced-motion). */
  readonly reducedMotion?: boolean;
  /** Called when the renderer state changes (context lost and restored automatically). */
  readonly onStatus?: (status: ViewerStatus) => void;
  /** A short press or click on the canvas that did not move the camera (CSS pixels, canvas-relative). */
  readonly onTap?: (x: number, y: number) => void;
  /** Called after any camera move started by the person (to stop an automatic turn, close popovers…). */
  readonly onInteract?: () => void;
  /** Background behind the head; null = transparent (the page's theatre background shows through). */
  readonly background?: string | null;
}

export interface StructureInfo {
  readonly id: string;
  readonly label: LocalizedLabel;
  readonly notes: string | null;
  readonly kind: string | null;
}

export interface LayerInfo {
  readonly id: LayerId;
  readonly structures: readonly StructureInfo[];
  readonly estimated: boolean;
}

/** An anatomy anchor of the engine (anchors.json) placed on this head's topology. */
export interface StructureAnchor extends Omit<EngineAnchor, 'position' | 'surfacePoint'> {
  readonly anchor: SurfaceAnchor;
}

export interface HeadInfo {
  readonly vertexCount: number;
  readonly regions: RegionMap | null;
  readonly structureAnchors: readonly StructureAnchor[];
  /** `scenes[0].extras` of the head file. */
  readonly extras: Readonly<Record<string, unknown>>;
  /** Present when an optional companion file could not be read (regions, anchors). */
  readonly warnings: readonly string[];
}

export type PickResult =
  | {
      readonly kind: 'structure';
      readonly layerId: LayerId;
      readonly structureId: string;
      readonly label: string;
      readonly notes?: string;
      /** Distance from the picked point to the skin, mm (estimated). */
      readonly depthMm: number;
    }
  | { readonly kind: 'point'; readonly id: string }
  | { readonly kind: 'surface'; readonly anchor: SurfaceAnchor; readonly regionId?: string };

export type PickTarget = 'point' | 'structure' | 'surface';

export interface PickOptions {
  /** What may be picked, in priority order of the default: points, structures, surface. */
  readonly targets?: readonly PickTarget[];
}

export interface TrackedAnchor {
  readonly id: string;
  readonly anchor: SurfaceAnchor;
}

/**
 * Screen positions of the tracked anchors, emitted after a render in which the camera or the scene changed.
 * The object and its arrays are reused between frames (no allocation): copy what you keep.
 */
export interface ViewerFrame {
  /** Increments on every emission. */
  readonly version: number;
  /** Canvas size in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** The head's projected bounding circle (CSS px): callout columns stand outside it. */
  readonly headX: number;
  readonly headY: number;
  readonly headRadius: number;
  readonly ids: readonly string[];
  /** CSS pixels from the canvas' top-left corner. */
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** 1 when the anchor faces the camera and is not hidden behind the face. */
  readonly visible: Uint8Array;
}

export type FrameListener = (frame: ViewerFrame) => void;

export type { CameraPreset };
