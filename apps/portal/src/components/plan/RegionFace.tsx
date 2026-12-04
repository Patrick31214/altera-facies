import { isDrawnRegion, SHAPES } from '@/lib/regions';

/**
 * The plan's areas on an illustrated face (line art drawn for this product, no photo, no third-party
 * asset). Always captioned "simulação ilustrativa" by the caller (law 18): it shows where the plan
 * works, never a predicted result. Regions use the clinical vocabulary ids; lateralised regions are
 * drawn on both sides. Unknown ids are simply not drawn (they still appear in the list of areas).
 */
export function RegionFace({ regionIds, label }: { regionIds: readonly string[]; label: string }) {
  const shown = regionIds.filter(isDrawnRegion);
  return (
    <svg className="bp-face" viewBox="0 0 200 262" role="img" aria-label={label}>
      <g className="bp-face__lines" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M100 22C140 22 162 55 162 105C162 150 150 190 128 212C118 222 110 226 100 226C90 226 82 222 72 212C50 190 38 150 38 105C38 55 60 22 100 22Z" />
        <path d="M82 222L80 260M118 222L120 260" />
        <path d="M64 96Q76 88 90 94M136 96Q124 88 110 94" />
        <path d="M68 112Q78 106 88 112Q78 116 68 112ZM132 112Q122 106 112 112Q122 116 132 112Z" />
        <path d="M98 104L94 142Q100 147 106 142" />
        <path d="M86 172Q100 166 114 172Q100 182 86 172Z" />
      </g>
      <g className="bp-face__areas">
        {shown.flatMap((id) => {
          const [cx, cy, rx, ry, mirrored] = SHAPES[id]!;
          const own = <ellipse key={id} cx={cx} cy={cy} rx={rx} ry={ry} />;
          return mirrored ? [own, <ellipse key={`${id}-r`} cx={200 - cx} cy={cy} rx={rx} ry={ry} />] : [own];
        })}
      </g>
    </svg>
  );
}
