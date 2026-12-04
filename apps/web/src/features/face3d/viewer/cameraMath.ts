import type { CameraPreset } from '../model';

/**
 * Orbit camera maths of the Studio (pure, no three.js): presets, limits, easing and turntable timing. Angles in
 * radians; azimuth 0 looks at the face from the front (+Z), positive azimuth turns the camera towards the
 * patient's left (+X); elevation is positive above the eyes.
 */

export interface OrbitState {
  azimuth: number;
  elevation: number;
  /** Distance from the target, metres. */
  distance: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

export interface OrbitLimits {
  readonly minDistance: number;
  readonly maxDistance: number;
  readonly maxElevation: number;
}

const DEG = Math.PI / 180;

/** Field of view of the Studio camera (vertical, degrees): a portrait lens, little perspective distortion. */
export const CAMERA_FOV_DEG = 30;

export const PRESET_ANGLES: Record<Exclude<CameraPreset, 'orbit'>, { azimuth: number; elevation: number }> = {
  front: { azimuth: 0, elevation: 0 },
  three_quarter: { azimuth: 40 * DEG, elevation: 4 * DEG },
  profile: { azimuth: 90 * DEG, elevation: 0 },
};

/** Duration of an eased preset transition (ms); 0 with reduced motion. */
export const PRESET_DURATION_MS = 650;
/** One turntable turn (the 360° preset), ms. */
export const ORBIT_DURATION_MS = 7000;

export const KEY_ORBIT_STEP = 7.5 * DEG;
export const KEY_ZOOM_FACTOR = 0.88;

export interface HeadBounds {
  readonly center: readonly [number, number, number];
  /** Bounding-sphere radius, metres. */
  readonly radius: number;
}

/** Distance at which a sphere of `radius` fills `fill` of the viewport height (and fits its width). */
export function fitDistance(radius: number, aspect: number, fill = 0.82, fovDeg = CAMERA_FOV_DEG): number {
  const halfV = (fovDeg * DEG) / 2;
  const halfH = Math.atan(Math.tan(halfV) * Math.max(aspect, 1e-3));
  const half = Math.min(halfV, halfH);
  return radius / Math.sin(half) / fill;
}

export function orbitLimits(bounds: HeadBounds, aspect: number): OrbitLimits {
  const fit = fitDistance(bounds.radius, aspect);
  return { minDistance: fit * 0.28, maxDistance: fit * 2.4, maxElevation: 80 * DEG };
}

/** The orbit state of a preset, centred on the head, at the fitting distance. */
export function presetState(
  preset: Exclude<CameraPreset, 'orbit'>,
  bounds: HeadBounds,
  aspect: number,
): OrbitState {
  const angles = PRESET_ANGLES[preset];
  return {
    azimuth: angles.azimuth,
    elevation: angles.elevation,
    distance: fitDistance(bounds.radius, aspect),
    targetX: bounds.center[0],
    targetY: bounds.center[1],
    targetZ: bounds.center[2],
  };
}

export function clampState(state: OrbitState, limits: OrbitLimits): OrbitState {
  state.elevation = Math.min(limits.maxElevation, Math.max(-limits.maxElevation, state.elevation));
  state.distance = Math.min(limits.maxDistance, Math.max(limits.minDistance, state.distance));
  return state;
}

/** Wraps an angle to (−π, π]. */
export function wrapAngle(a: number): number {
  const t = (((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return t === 0 ? Math.PI : t - Math.PI;
}

export function easeInOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

/** Interpolates two states into `out` (azimuth along the shorter arc). */
export function lerpState(from: OrbitState, to: OrbitState, t: number, out: OrbitState): OrbitState {
  const k = easeInOutCubic(t);
  out.azimuth = from.azimuth + wrapAngle(to.azimuth - from.azimuth) * k;
  out.elevation = from.elevation + (to.elevation - from.elevation) * k;
  out.distance = from.distance + (to.distance - from.distance) * k;
  out.targetX = from.targetX + (to.targetX - from.targetX) * k;
  out.targetY = from.targetY + (to.targetY - from.targetY) * k;
  out.targetZ = from.targetZ + (to.targetZ - from.targetZ) * k;
  return out;
}

/** Azimuth of the turntable at time t (ms): one eased full turn from `start`. */
export function orbitAzimuth(start: number, elapsedMs: number, durationMs = ORBIT_DURATION_MS): number {
  return start + easeInOutCubic(elapsedMs / durationMs) * 2 * Math.PI;
}

/** Camera position for a state, written into `out` (x, y, z). */
export function cameraPosition(state: OrbitState, out: [number, number, number]): [number, number, number] {
  const cosE = Math.cos(state.elevation);
  out[0] = state.targetX + state.distance * cosE * Math.sin(state.azimuth);
  out[1] = state.targetY + state.distance * Math.sin(state.elevation);
  out[2] = state.targetZ + state.distance * cosE * Math.cos(state.azimuth);
  return out;
}

/**
 * Moves the target in the camera plane by a screen delta (CSS px) so the head follows the finger/mouse.
 * `viewportHeight` is in CSS px.
 */
export function panState(
  state: OrbitState,
  dxPx: number,
  dyPx: number,
  viewportHeight: number,
  fovDeg = CAMERA_FOV_DEG,
): OrbitState {
  const worldPerPx = (2 * state.distance * Math.tan((fovDeg * DEG) / 2)) / Math.max(1, viewportHeight);
  // Camera right = (cos az, 0, −sin az); camera up = (−sin el sin az, cos el, −sin el cos az).
  const rx = Math.cos(state.azimuth);
  const rz = -Math.sin(state.azimuth);
  const ux = -Math.sin(state.elevation) * Math.sin(state.azimuth);
  const uy = Math.cos(state.elevation);
  const uz = -Math.sin(state.elevation) * Math.cos(state.azimuth);
  const mx = -dxPx * worldPerPx;
  const my = dyPx * worldPerPx;
  state.targetX += rx * mx + ux * my;
  state.targetY += uy * my;
  state.targetZ += rz * mx + uz * my;
  return state;
}

/** Orbit by a screen drag (CSS px): a full viewport width turns the head by about 200°. */
export function dragOrbit(state: OrbitState, dxPx: number, dyPx: number, viewportWidth: number): OrbitState {
  const k = (200 * DEG) / Math.max(1, viewportWidth);
  state.azimuth -= dxPx * k;
  state.elevation += dyPx * k;
  return state;
}

/** Zoom by a factor (< 1 = closer). */
export function zoomState(state: OrbitState, factor: number): OrbitState {
  state.distance *= factor;
  return state;
}

/** Wheel delta (pixels or lines) to a zoom factor. */
export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(Math.max(-1, Math.min(1, px * 0.0015)));
}

/** Pixel-ratio cap of the performance budget: 1.5 on touch-first (mobile) devices, 2 elsewhere. */
export function pixelRatioCap(coarsePointer: boolean, shortSidePx: number): number {
  return coarsePointer && shortSidePx < 900 ? 1.5 : 2;
}
