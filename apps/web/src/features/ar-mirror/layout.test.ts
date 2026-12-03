import { describe, expect, it } from 'vitest';
import { BLENDSHAPE_COUNT, blendshapeIndex } from '../camera/faceFrame';
import {
  layoutCallouts,
  overlaps,
  relaxColumn,
  type CalloutBounds,
  type CalloutInput,
} from './calloutLayout';
import { resolveMuscle } from './engine';
import { availability, packsToLoad, type MirrorLayerInput } from './layers';
import { pickRecorderMimeType, prefersMp4 } from './recorder';
import { MIRROR_INDEX, SideConventionDetector, swapSides } from './sides';
import { coverCrop, toView } from './viewMapping';

const bounds: CalloutBounds = {
  width: 1024,
  height: 768,
  faceLeft: 380,
  faceRight: 640,
  top: 80,
  bottom: 680,
  margin: 8,
  gap: 6,
  faceGap: 14,
};

const callout = (id: string, x: number, y: number, priority = 1, width = 140): CalloutInput => ({
  id,
  anchorX: x,
  anchorY: y,
  width,
  height: 40,
  priority,
});

describe('callout layout', () => {
  it('puts labels in the side column of their anchor, outside the face', () => {
    const placed = layoutCallouts([callout('a', 420, 300), callout('b', 600, 300)], bounds);
    const a = placed.find((p) => p.id === 'a')!;
    const b = placed.find((p) => p.id === 'b')!;
    expect(a.side).toBe('left');
    expect(a.x + a.width).toBeLessThanOrEqual(bounds.faceLeft - bounds.faceGap);
    expect(b.side).toBe('right');
    expect(b.x).toBeGreaterThanOrEqual(bounds.faceRight + bounds.faceGap);
  });

  it('never overlaps, keeps the anchors’ vertical order and stays inside the band', () => {
    const inputs = [
      callout('c1', 400, 300),
      callout('c2', 410, 302),
      callout('c3', 405, 305),
      callout('c4', 420, 290),
      callout('c5', 600, 670),
      callout('c6', 610, 675),
      callout('c7', 620, 90),
    ];
    const placed = layoutCallouts(inputs, bounds);
    expect(placed).toHaveLength(inputs.length);
    for (const p of placed) {
      expect(p.y).toBeGreaterThanOrEqual(bounds.top - 1e-6);
      expect(p.y + p.height).toBeLessThanOrEqual(bounds.bottom + 1e-6);
      expect(p.x).toBeGreaterThanOrEqual(bounds.margin);
      expect(p.x + p.width).toBeLessThanOrEqual(bounds.width - bounds.margin);
      for (const q of placed) if (p !== q) expect(overlaps(p, q)).toBe(false);
    }
    for (const side of ['left', 'right'] as const) {
      const col = placed.filter((p) => p.side === side).sort((a, b) => a.anchorY - b.anchorY);
      for (let i = 1; i < col.length; i++) expect(col[i]!.y).toBeGreaterThan(col[i - 1]!.y);
    }
  });

  it('drops the lowest-priority labels when a column runs out of room', () => {
    // Room for exactly three labels: 3 × 40 + 2 × 6 = 132 px.
    const tight = { ...bounds, top: 100, bottom: 232 };
    const placed = layoutCallouts(
      [
        callout('keep1', 400, 120, 5),
        callout('drop', 400, 140, 0.1),
        callout('keep2', 400, 160, 3),
        callout('keep3', 400, 180, 2),
      ],
      tight,
    );
    expect(placed.map((p) => p.id).sort()).toEqual(['keep1', 'keep2', 'keep3']);
  });

  it('relaxColumn pulls a crowded bottom back up', () => {
    const y = relaxColumn([500, 500, 500], [40, 40, 40], 0, 520, 10);
    expect(y[2]).toBe(500);
    expect(y[1]).toBe(450);
    expect(y[0]).toBe(400);
  });

  it('works on a narrow phone where the face fills the screen', () => {
    const phone = { ...bounds, width: 390, height: 844, faceLeft: 20, faceRight: 370 };
    const placed = layoutCallouts([callout('a', 100, 300), callout('b', 300, 300)], phone);
    for (const p of placed) {
      expect(p.x).toBeGreaterThanOrEqual(phone.margin);
      expect(p.x + p.width).toBeLessThanOrEqual(phone.width - phone.margin);
    }
  });
});

describe('view mapping (cover-fit, mirrored)', () => {
  it('crops the longer side and mirrors x', () => {
    const crop = coverCrop(1280, 720, 390, 844);
    expect(crop.vSpan).toBe(1);
    expect(crop.uSpan).toBeCloseTo(390 / 844 / (1280 / 720), 9);
    const [cx, cy] = toView(0.5, 0.5, crop, 390, 844, true);
    expect(cx).toBeCloseTo(195, 9);
    expect(cy).toBeCloseTo(422, 9);
    const [x] = toView(crop.u0, 0, crop, 390, 844, true);
    expect(x).toBeCloseTo(390, 9); // the frame's left edge is on screen right in a mirror
    const [xs] = toView(crop.u0, 0, crop, 390, 844, false);
    expect(xs).toBeCloseTo(0, 9);
  });

  it('a wide view crops top and bottom', () => {
    const crop = coverCrop(720, 1280, 1024, 768);
    expect(crop.uSpan).toBe(1);
    expect(crop.v0).toBeGreaterThan(0);
  });
});

describe('MediaPipe side convention', () => {
  it('keeps the ARKit convention until there is clear evidence', () => {
    const d = new SideConventionDetector();
    expect(d.swapped).toBe(false);
    for (let i = 0; i < 5; i++) d.observe(0.9, 0.1, 0.3, 0.05); // MediaPipe "Left" closed, subject's right closed
    expect(d.swapped).toBe(false); // not enough votes yet
    for (let i = 0; i < 5; i++) d.observe(0.9, 0.1, 0.3, 0.05);
    expect(d.swapped).toBe(true);
  });

  it('agrees when the subject’s own left eye is the closed one', () => {
    const d = new SideConventionDetector();
    for (let i = 0; i < 20; i++) d.observe(0.9, 0.1, 0.05, 0.3);
    expect(d.swapped).toBe(false);
    expect(d.votes.agree).toBe(20);
  });

  it('ignores symmetric blinks and ambiguous geometry', () => {
    const d = new SideConventionDetector();
    for (let i = 0; i < 20; i++) {
      d.observe(0.9, 0.85, 0.05, 0.3);
      d.observe(0.9, 0.1, 0.3, 0.28);
    }
    expect(d.votes).toEqual({ agree: 0, disagree: 0 });
  });

  it('swaps every Left/Right pair', () => {
    const shapes = new Float32Array(BLENDSHAPE_COUNT);
    shapes[blendshapeIndex('browDownLeft')] = 0.7;
    shapes[blendshapeIndex('mouthLeft')] = 0.4;
    shapes[blendshapeIndex('jawOpen')] = 0.2;
    const out = swapSides(shapes, new Float32Array(BLENDSHAPE_COUNT));
    expect(out[blendshapeIndex('browDownRight')]).toBeCloseTo(0.7, 6);
    expect(out[blendshapeIndex('browDownLeft')]).toBe(0);
    expect(out[blendshapeIndex('mouthRight')]).toBeCloseTo(0.4, 6);
    expect(out[blendshapeIndex('jawOpen')]).toBeCloseTo(0.2, 6);
    for (let i = 0; i < BLENDSHAPE_COUNT; i++) expect(MIRROR_INDEX[MIRROR_INDEX[i]!]).toBe(i);
  });
});

describe('recording format', () => {
  const supports = (types: string[]) => (t: string) => types.includes(t);

  it('MP4/H.264 on Safari and iOS, WebM/VP9 elsewhere', () => {
    const all = supports([
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm',
      'video/webm;codecs=vp9',
      'video/mp4;codecs=avc1.42E01E',
    ]);
    expect(pickRecorderMimeType(all, { preferMp4: true, withAudio: true })).toBe(
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    );
    expect(pickRecorderMimeType(all, { preferMp4: false, withAudio: true })).toBe(
      'video/webm;codecs=vp9,opus',
    );
    expect(pickRecorderMimeType(all, { preferMp4: false, withAudio: false })).toBe('video/webm;codecs=vp9');
    expect(pickRecorderMimeType(all, { preferMp4: true, withAudio: false })).toBe(
      'video/mp4;codecs=avc1.42E01E',
    );
  });

  it('falls back across containers and reports when nothing records', () => {
    expect(pickRecorderMimeType(supports(['video/mp4']), { preferMp4: false, withAudio: true })).toBe(
      'video/mp4',
    );
    expect(
      pickRecorderMimeType(supports(['video/webm;codecs=vp8,opus']), { preferMp4: true, withAudio: true }),
    ).toBe('video/webm;codecs=vp8,opus');
    expect(pickRecorderMimeType(supports([]), { preferMp4: true, withAudio: true })).toBeNull();
  });

  it('detects WebKit', () => {
    expect(
      prefersMp4(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131 Mobile/15E148 Safari/604.1',
      ),
    ).toBe(true);
    expect(
      prefersMp4(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      ),
    ).toBe(true);
    expect(
      prefersMp4(
        'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ),
    ).toBe(false);
    expect(
      prefersMp4(
        'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Mobile Safari/537.36',
      ),
    ).toBe(false);
  });
});

describe('layer availability', () => {
  const layers: MirrorLayerInput[] = [
    { id: 'muscles', status: 'installed', packUrl: 'https://s3/m.zip' },
    { id: 'arteries', status: 'installed', packUrl: 'https://s3/a.zip' },
    { id: 'veins', status: 'not_installed' },
    { id: 'nerves', status: 'incompatible' },
    { id: 'skin', status: 'available' },
  ];
  const data = { plannedPoints: 0, beforeAfter: false };

  it('"Em breve" without an installed pack; vessels need arteries and veins (as on iOS)', () => {
    expect(availability('vessels', layers, { arteries: 'ready' }, data)).toBe('coming_soon');
    expect(availability('muscles', [], {}, data)).toBe('coming_soon');
    expect(availability('nerves', layers, {}, data)).toBe('incompatible');
  });

  it('loading, ready and failed packs', () => {
    expect(availability('muscles', layers, { muscles: 'loading' }, data)).toBe('loading');
    expect(availability('muscles', layers, {}, data)).toBe('loading');
    expect(availability('muscles', layers, { muscles: 'ready' }, data)).toBe('available');
    expect(availability('muscles', layers, { muscles: 'failed' }, data)).toBe('failed');
    expect(availability('muscles', [{ id: 'muscles', status: 'installed' }], {}, data)).toBe('failed');
  });

  it('points and before/after are never "Em breve": they have data or not', () => {
    expect(availability('points', layers, {}, data)).toBe('no_data');
    expect(availability('points', layers, {}, { ...data, plannedPoints: 3 })).toBe('available');
    expect(availability('before_after', layers, {}, data)).toBe('no_data');
    expect(availability('before_after', layers, {}, { ...data, beforeAfter: true })).toBe('available');
  });

  it('downloads only installed pack layers with a URL', () => {
    expect(packsToLoad(layers)).toEqual([
      { id: 'muscles', url: 'https://s3/m.zip' },
      { id: 'arteries', url: 'https://s3/a.zip' },
    ]);
  });
});

describe('planned point targets', () => {
  it('accepts group ids with or without a side', () => {
    expect(resolveMuscle('corrugator')).toEqual({ group: 'corrugator', side: null });
    expect(resolveMuscle('corrugator_left')).toEqual({ group: 'corrugator', side: 'left' });
    expect(resolveMuscle('orbicularis_oculi.right')).toEqual({ group: 'orbicularis_oculi', side: 'right' });
    expect(resolveMuscle('procerus_left')).toEqual({ group: 'procerus', side: null });
    expect(resolveMuscle('depressor_anguli_oris')).toEqual({ group: 'depressor_anguli_oris', side: null });
    expect(resolveMuscle('temporalis')).toBeNull();
    expect(resolveMuscle(null)).toBeNull();
  });
});
