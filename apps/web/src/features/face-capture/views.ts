/**
 * The photos each capture mode asks for. View ids match the API's photo angles (`front`, `left_45`, `right_45`) and
 * the guided expressions of the wrinkle scale. `left_45` shows the subject's left side (the head turns toward the
 * subject's own right: yaw −45°), as in the iOS scan plan.
 */
export type CaptureMode = 'reconstruction' | 'standardized';
export type CaptureView = 'front' | 'left_45' | 'right_45' | 'frown' | 'raise_brows' | 'smile';
export type ViewExpression = 'neutral' | 'frown' | 'raise_brows' | 'smile';

export interface ViewSpec {
  readonly id: CaptureView;
  readonly yawDeg: number;
  readonly expression: ViewExpression;
  readonly required: boolean;
}

export const VIEW_SPECS: Record<CaptureView, Omit<ViewSpec, 'required'>> = {
  front: { id: 'front', yawDeg: 0, expression: 'neutral' },
  left_45: { id: 'left_45', yawDeg: -45, expression: 'neutral' },
  right_45: { id: 'right_45', yawDeg: 45, expression: 'neutral' },
  frown: { id: 'frown', yawDeg: 0, expression: 'frown' },
  raise_brows: { id: 'raise_brows', yawDeg: 0, expression: 'raise_brows' },
  smile: { id: 'smile', yawDeg: 0, expression: 'smile' },
};

/**
 * - reconstruction ("3D estimado"): the front photo is required; 45° left and right are optional and improve the 3D;
 * - standardized: front, left 45° and right 45° are required; frown, raised brows and smile are optional extras
 *   for the dynamic-wrinkle scale.
 */
export function capturePlan(mode: CaptureMode, includeExpressions: boolean): ViewSpec[] {
  if (mode === 'reconstruction') {
    return [
      { ...VIEW_SPECS.front, required: true },
      { ...VIEW_SPECS.left_45, required: false },
      { ...VIEW_SPECS.right_45, required: false },
    ];
  }
  const base: ViewSpec[] = [
    { ...VIEW_SPECS.front, required: true },
    { ...VIEW_SPECS.left_45, required: true },
    { ...VIEW_SPECS.right_45, required: true },
  ];
  if (!includeExpressions) return base;
  return [
    ...base,
    { ...VIEW_SPECS.frown, required: false },
    { ...VIEW_SPECS.raise_brows, required: false },
    { ...VIEW_SPECS.smile, required: false },
  ];
}

/** The next view without a photo, in plan order, or null when every view has one (or was skipped). */
export function nextView(plan: readonly ViewSpec[], done: ReadonlySet<CaptureView>): ViewSpec | null {
  return plan.find((v) => !done.has(v.id)) ?? null;
}

/** Whether the set of photos can be submitted (every required view present). */
export function canSubmit(plan: readonly ViewSpec[], photos: ReadonlySet<CaptureView>): boolean {
  return plan.every((v) => !v.required || photos.has(v.id));
}
