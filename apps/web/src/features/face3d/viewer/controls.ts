import { KEY_ORBIT_STEP, KEY_ZOOM_FACTOR, wheelZoomFactor } from './cameraMath';

/**
 * Pointer, touch, wheel and keyboard input for the orbit camera:
 * - mouse: left drag orbits, right/middle drag or Shift+drag pans, wheel zooms;
 * - touch: one finger orbits, two fingers pinch to zoom and drag to pan;
 * - keyboard (canvas focused): arrows orbit, Shift+arrows pan, + / − zoom, 0 resets the view.
 * A press that does not move is reported as a tap (selection), never as a camera move.
 */

export interface OrbitInputTarget {
  orbitBy(dxPx: number, dyPx: number): void;
  panBy(dxPx: number, dyPx: number): void;
  zoomBy(factor: number): void;
  orbitStep(dAzimuth: number, dElevation: number): void;
  reset(): void;
  tap(x: number, y: number): void;
  interact(): void;
}

const TAP_SLOP_PX = 6;
const TAP_MAX_MS = 600;
const KEY_PAN_PX = 24;

interface PointerState {
  x: number;
  y: number;
}

export class OrbitInput {
  private readonly pointers = new Map<number, PointerState>();
  private mode: 'orbit' | 'pan' | 'pinch' | null = null;
  private tapCandidate = false;
  private startX = 0;
  private startY = 0;
  private startTime = 0;
  private pinchDistance = 0;
  private pinchMidX = 0;
  private pinchMidY = 0;

  constructor(
    private readonly element: HTMLElement,
    private readonly target: OrbitInputTarget,
  ) {
    element.addEventListener('pointerdown', this.onPointerDown);
    element.addEventListener('pointermove', this.onPointerMove);
    element.addEventListener('pointerup', this.onPointerUp);
    element.addEventListener('pointercancel', this.onPointerCancel);
    element.addEventListener('wheel', this.onWheel, { passive: false });
    element.addEventListener('keydown', this.onKeyDown);
    element.addEventListener('contextmenu', this.onContextMenu);
  }

  dispose() {
    const el = this.element;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('pointercancel', this.onPointerCancel);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('keydown', this.onKeyDown);
    el.removeEventListener('contextmenu', this.onContextMenu);
    this.pointers.clear();
  }

  private readonly onContextMenu = (event: Event) => event.preventDefault();

  private readonly onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button > 2) return;
    this.element.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 1) {
      this.tapCandidate = event.button === 0;
      this.startX = event.clientX;
      this.startY = event.clientY;
      this.startTime = event.timeStamp;
      this.mode = event.button === 1 || event.button === 2 || event.shiftKey ? 'pan' : 'orbit';
    } else if (this.pointers.size === 2) {
      this.tapCandidate = false;
      this.mode = 'pinch';
      this.measurePinch();
    }
  };

  private measurePinch() {
    let a: PointerState | null = null;
    let b: PointerState | null = null;
    for (const p of this.pointers.values()) {
      if (!a) a = p;
      else if (!b) b = p;
    }
    if (!a || !b) return;
    this.pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
    this.pinchMidX = (a.x + b.x) / 2;
    this.pinchMidY = (a.y + b.y) / 2;
  }

  private readonly onPointerMove = (event: PointerEvent) => {
    const p = this.pointers.get(event.pointerId);
    if (!p) return;
    const dx = event.clientX - p.x;
    const dy = event.clientY - p.y;
    p.x = event.clientX;
    p.y = event.clientY;
    if (
      this.tapCandidate &&
      Math.hypot(event.clientX - this.startX, event.clientY - this.startY) > TAP_SLOP_PX
    ) {
      this.tapCandidate = false;
    }
    if (this.tapCandidate) return;
    if (this.mode === 'pinch') {
      const before = this.pinchDistance;
      const midX = this.pinchMidX;
      const midY = this.pinchMidY;
      this.measurePinch();
      if (before > 0 && this.pinchDistance > 0) this.target.zoomBy(before / this.pinchDistance);
      this.target.panBy(this.pinchMidX - midX, this.pinchMidY - midY);
    } else if (this.mode === 'pan') {
      this.target.panBy(dx, dy);
    } else if (this.mode === 'orbit') {
      this.target.orbitBy(dx, dy);
    }
    this.target.interact();
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.delete(event.pointerId);
    if (this.element.hasPointerCapture(event.pointerId)) this.element.releasePointerCapture(event.pointerId);
    if (this.tapCandidate && this.pointers.size === 0 && event.timeStamp - this.startTime <= TAP_MAX_MS) {
      const rect = this.element.getBoundingClientRect();
      this.target.tap(event.clientX - rect.left, event.clientY - rect.top);
    }
    this.tapCandidate = false;
    if (this.pointers.size === 1) {
      // Lifting one finger of a pinch continues as a one-finger orbit, without a jump.
      this.mode = 'orbit';
    } else if (this.pointers.size === 0) {
      this.mode = null;
    }
  };

  private readonly onPointerCancel = (event: PointerEvent) => {
    this.pointers.delete(event.pointerId);
    this.tapCandidate = false;
    if (this.pointers.size === 0) this.mode = null;
  };

  private readonly onWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.target.zoomBy(wheelZoomFactor(event.deltaY, event.deltaMode));
    this.target.interact();
  };

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let handled = true;
    switch (event.key) {
      case 'ArrowLeft':
        if (event.shiftKey) this.target.panBy(KEY_PAN_PX, 0);
        else this.target.orbitStep(KEY_ORBIT_STEP, 0);
        break;
      case 'ArrowRight':
        if (event.shiftKey) this.target.panBy(-KEY_PAN_PX, 0);
        else this.target.orbitStep(-KEY_ORBIT_STEP, 0);
        break;
      case 'ArrowUp':
        if (event.shiftKey) this.target.panBy(0, KEY_PAN_PX);
        else this.target.orbitStep(0, KEY_ORBIT_STEP);
        break;
      case 'ArrowDown':
        if (event.shiftKey) this.target.panBy(0, -KEY_PAN_PX);
        else this.target.orbitStep(0, -KEY_ORBIT_STEP);
        break;
      case '+':
      case '=':
        this.target.zoomBy(KEY_ZOOM_FACTOR);
        break;
      case '-':
      case '_':
        this.target.zoomBy(1 / KEY_ZOOM_FACTOR);
        break;
      case '0':
        this.target.reset();
        break;
      default:
        handled = false;
    }
    if (handled) {
      event.preventDefault();
      this.target.interact();
    }
  };
}
