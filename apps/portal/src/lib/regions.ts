/**
 * Where each region of the clinical vocabulary sits on the illustrated face of the plan (viewBox
 * 200 × 262): centre, radii and whether it is drawn on both sides. Pure data, unit tested. The same
 * geometry as the clinic app (apps/web/src/features/beautyplan/regions.ts), so the clinic preview and
 * the portal show the same illustration.
 */
export type Shape = readonly [cx: number, cy: number, rx: number, ry: number, mirrored: boolean];

export const SHAPES: Readonly<Record<string, Shape>> = {
  forehead: [100, 62, 36, 13, false],
  glabella: [100, 92, 7, 6, false],
  procerus: [100, 101, 5, 6, false],
  corrugator: [86, 90, 9, 4, true],
  brow_lift: [68, 86, 9, 4, true],
  temple: [48, 92, 7, 13, true],
  crows_feet: [54, 112, 6, 9, true],
  tear_trough: [78, 124, 10, 4, true],
  bunny_lines: [92, 130, 4, 5, true],
  nose: [100, 136, 8, 14, false],
  malar: [67, 142, 12, 8, true],
  nasolabial: [83, 160, 4, 12, true],
  philtrum: [100, 160, 4, 4, false],
  gummy_smile: [100, 165, 10, 3, false],
  upper_lip: [100, 169, 14, 4, false],
  lips: [100, 175, 16, 9, false],
  lower_lip: [100, 181, 13, 4, false],
  masseter: [58, 176, 8, 13, true],
  marionette: [84, 190, 4, 9, true],
  dao: [80, 198, 6, 5, true],
  mentalis: [100, 199, 8, 5, false],
  chin: [100, 208, 14, 8, false],
  jawline: [68, 198, 14, 6, true],
  neck: [100, 246, 22, 10, false],
};

export const isDrawnRegion = (id: string) => id in SHAPES;
