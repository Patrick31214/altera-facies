import { type FaceFrame } from '../camera/faceFrame';
import { LM } from '../camera/landmarks';
import { layoutCallouts, type CalloutInput } from './calloutLayout';
import { toViewInto, type CoverCrop } from './viewMapping';

/** One label on the face: a muscle callout or a planned point's target. */
export interface CalloutSpec {
  readonly id: string;
  /** MediaPipe landmark the leader line points at. */
  readonly landmark: number;
  readonly title: string;
  readonly detail: string;
  /** Title and dot colour. */
  readonly accent: string;
  readonly priority: number;
}

interface Placed {
  x: number;
  y: number;
  tx: number;
  ty: number;
  w: number;
  side: 'left' | 'right';
  fresh: boolean;
}

const TITLE_FONT = `600 13px "Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const DETAIL_FONT = `400 11.5px "Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const LABEL_H = 40;
const PAD_X = 10;
const LAYOUT_INTERVAL_MS = 100;
const EASE = 0.3;

/**
 * Callouts with leader lines, drawn on a 2D canvas over the mirror (and composited into recordings). Labels sit in
 * side columns outside the face without overlaps; the layout is solved at ≤ 10 Hz and labels ease toward it while
 * leader lines follow the anchors every frame. The same information is in the accessible meters list.
 */
export class CalloutOverlay {
  private readonly ctx: CanvasRenderingContext2D | null;
  private specs: readonly CalloutSpec[] = [];
  private readonly placed = new Map<string, Placed>();
  private readonly widths = new Map<string, number>();
  private width = 0;
  private height = 0;
  private dpr = 1;
  private top = 0;
  private bottom = 0;
  private minX = 0;
  private maxX = Infinity;
  private lastLayout = -Infinity;
  private drawn = false;
  private readonly scratch = new Float64Array(2);

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = dpr;
    const w = Math.round(cssWidth * dpr);
    const h = Math.round(cssHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.lastLayout = -Infinity;
  }

  /** The area free of controls and panels (CSS px). */
  setBand(top: number, bottom: number, minX = 0, maxX = Infinity): void {
    this.top = top;
    this.bottom = bottom;
    this.minX = minX;
    this.maxX = maxX;
    this.lastLayout = -Infinity;
  }

  setCallouts(specs: readonly CalloutSpec[]): void {
    this.specs = specs;
    this.lastLayout = -Infinity;
  }

  private textWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    const key = `${font}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      ctx.font = font;
      w = ctx.measureText(text).width;
      if (this.widths.size > 400) this.widths.clear();
      this.widths.set(key, w);
    }
    return w;
  }

  clear(): void {
    if (!this.ctx || !this.drawn) return;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.drawn = false;
    this.placed.clear();
  }

  /** Draws the callouts for this frame (or clears them when there is no face). */
  draw(frame: FaceFrame, crop: CoverCrop, nowMs: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!frame.hasFace || this.specs.length === 0) {
      this.clear();
      return;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawn = true;
    const anchor = (i: number) =>
      toViewInto(
        frame.landmarks[i * 3] ?? 0,
        frame.landmarks[i * 3 + 1] ?? 0,
        crop,
        this.width,
        this.height,
        true,
        this.scratch,
      );

    if (nowMs - this.lastLayout >= LAYOUT_INTERVAL_MS) {
      this.lastLayout = nowMs;
      const ax = anchor(LM.rightCheekEdge)[0] ?? 0;
      const bx = anchor(LM.leftCheekEdge)[0] ?? 0;
      const inputs: CalloutInput[] = this.specs.map((s) => {
        const a = anchor(s.landmark);
        const x = a[0] ?? 0;
        const y = a[1] ?? 0;
        const w =
          Math.max(this.textWidth(ctx, TITLE_FONT, s.title), this.textWidth(ctx, DETAIL_FONT, s.detail)) +
          PAD_X * 2;
        return { id: s.id, anchorX: x, anchorY: y, width: w, height: LABEL_H, priority: s.priority };
      });
      const placements = layoutCallouts(inputs, {
        width: this.width,
        height: this.height,
        faceLeft: Math.min(ax, bx),
        faceRight: Math.max(ax, bx),
        top: this.top,
        bottom: this.bottom > this.top ? this.bottom : this.height,
        margin: 8,
        minX: this.minX,
        maxX: Math.min(this.maxX, this.width),
        gap: 6,
        faceGap: 14,
      });
      const keep = new Set<string>();
      for (const p of placements) {
        keep.add(p.id);
        const cur = this.placed.get(p.id);
        if (cur && cur.side === p.side) {
          cur.tx = p.x;
          cur.ty = p.y;
          cur.w = p.width;
        } else {
          this.placed.set(p.id, { x: p.x, y: p.y, tx: p.x, ty: p.y, w: p.width, side: p.side, fresh: true });
        }
      }
      for (const id of this.placed.keys()) if (!keep.has(id)) this.placed.delete(id);
    }

    for (const s of this.specs) {
      const p = this.placed.get(s.id);
      if (!p) continue;
      if (!p.fresh) {
        p.x += (p.tx - p.x) * EASE;
        p.y += (p.ty - p.y) * EASE;
      }
      p.fresh = false;
      const a = anchor(s.landmark);
      const axp = a[0] ?? 0;
      const ayp = a[1] ?? 0;
      const edgeX = p.side === 'left' ? p.x + p.w : p.x;
      const edgeY = p.y + LABEL_H / 2;
      // Leader line and anchor dot.
      ctx.strokeStyle = s.accent;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(edgeX, edgeY);
      ctx.lineTo(axp, ayp);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = s.accent;
      ctx.beginPath();
      ctx.arc(axp, ayp, 3, 0, Math.PI * 2);
      ctx.fill();
      // Glass label.
      ctx.fillStyle = 'rgba(16, 17, 23, 0.74)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.beginPath();
      ctx.roundRect(p.x, p.y, p.w, LABEL_H, 8);
      ctx.fill();
      ctx.stroke();
      const right = p.side === 'left';
      ctx.textAlign = right ? 'right' : 'left';
      ctx.textBaseline = 'alphabetic';
      const tx = right ? p.x + p.w - PAD_X : p.x + PAD_X;
      ctx.font = TITLE_FONT;
      ctx.fillStyle = s.accent;
      ctx.fillText(s.title, tx, p.y + 17);
      ctx.font = DETAIL_FONT;
      ctx.fillStyle = 'rgba(236, 233, 243, 0.86)';
      ctx.fillText(s.detail, tx, p.y + 32);
    }
  }
}

/** The "projeção estimada · educacional" label burnt into every recording (law 18). */
export function drawEstimateLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
): void {
  const size = Math.max(13, Math.round(Math.min(width, height) * 0.03));
  ctx.save();
  ctx.font = `600 ${size}px "Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const pad = size * 0.7;
  const w = ctx.measureText(text).width + pad * 2;
  const h = size * 2;
  const x = size;
  const y = height - h - size;
  ctx.fillStyle = 'rgba(16, 17, 23, 0.78)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = '#DCCDF7';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + pad, y + h / 2);
  ctx.restore();
}
