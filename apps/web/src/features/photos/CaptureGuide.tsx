import { guideFor } from './logic';
import type { PhotoAngle } from './types';

/** The standard framing for an angle drawn over the preview: face oval, eye line and midline. */
export function CaptureGuide({ angle }: { angle: PhotoAngle }) {
  const g = guideFor(angle);
  return (
    <svg className="photo-guide" viewBox="0 0 100 125" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <ellipse cx={g.cx} cy={58} rx={g.rx} ry={g.ry} />
      <line x1={g.cx - g.rx} x2={g.cx + g.rx} y1={52} y2={52} className="photo-guide__eyes" />
      {g.midline !== null && <line x1={g.midline} x2={g.midline} y1={24} y2={94} className="photo-guide__mid" />}
    </svg>
  );
}
