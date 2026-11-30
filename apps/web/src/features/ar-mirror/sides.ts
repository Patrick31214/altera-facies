import { BLENDSHAPE_COUNT, BLENDSHAPE_NAMES, blendshapeIndex } from '../camera/faceFrame';

/**
 * Which side MediaPipe's "Left"/"Right" blend shapes refer to. ARKit names them from the subject's own point of
 * view, and the muscle catalog assumes that convention. Rather than trusting it blindly, the mirror checks it on
 * the live face: whenever one eye is clearly more closed than the other, it compares the blink blend shapes with
 * the eyelid geometry of the subject's left and right eyes (landmarks 386/374 and 159/145). A clear majority of
 * disagreeing observations switches to the swapped convention. Until there is evidence the ARKit convention holds.
 */
export class SideConventionDetector {
  private agree = 0;
  private disagree = 0;
  /** Minimum observations and majority before deciding. */
  static readonly minVotes = 8;
  static readonly majority = 0.75;

  /**
   * @param blinkLeft MediaPipe `eyeBlinkLeft`
   * @param blinkRight MediaPipe `eyeBlinkRight`
   * @param opennessLeft lid gap / eye width of the subject's left eye
   * @param opennessRight same for the subject's right eye
   */
  observe(blinkLeft: number, blinkRight: number, opennessLeft: number, opennessRight: number): void {
    const blinkGap = blinkLeft - blinkRight;
    const larger = Math.max(opennessLeft, opennessRight);
    if (Math.abs(blinkGap) < 0.35 || larger <= 0) return;
    const geometryGap = (opennessRight - opennessLeft) / larger; // > 0: the subject's left eye is more closed
    if (Math.abs(geometryGap) < 0.3) return;
    if (blinkGap > 0 === geometryGap > 0) this.agree++;
    else this.disagree++;
  }

  /** True when MediaPipe's "Left" turned out to be the subject's right. */
  get swapped(): boolean {
    const total = this.agree + this.disagree;
    return (
      total >= SideConventionDetector.minVotes && this.disagree / total >= SideConventionDetector.majority
    );
  }

  get votes(): { agree: number; disagree: number } {
    return { agree: this.agree, disagree: this.disagree };
  }
}

/** For each blend shape index, the index of its mirror-side counterpart (itself when it has no side). */
export const MIRROR_INDEX: Int16Array = (() => {
  const out = new Int16Array(BLENDSHAPE_COUNT);
  BLENDSHAPE_NAMES.forEach((name, i) => {
    let twin = -1;
    if (name.endsWith('Left')) twin = blendshapeIndex(`${name.slice(0, -4)}Right`);
    else if (name.endsWith('Right')) twin = blendshapeIndex(`${name.slice(0, -5)}Left`);
    // mouthLeft / mouthRight and jawLeft / jawRight are movements toward a side, which also swap.
    out[i] = twin >= 0 ? twin : i;
  });
  return out;
})();

/** Copies blend shapes into `out`, swapping every Left/Right pair. */
export function swapSides(shapes: ArrayLike<number>, out: Float32Array): Float32Array {
  for (let i = 0; i < BLENDSHAPE_COUNT; i++) out[i] = shapes[MIRROR_INDEX[i] ?? i] ?? 0;
  return out;
}
