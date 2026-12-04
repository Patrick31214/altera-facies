'use client';

import { Button, Card, EmptyState, Icon, Pill } from '@af/ui';
import { Ruler, Sparkle, Scales } from '@af/ui/icons';
import { useId, useMemo, useState } from 'react';
import type { MessageKey, TFunction } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { PRODUCT_COLORS, type ProductKind } from '../face3d/model';
import { faceBox, interOcular, KEY_POINTS, LM, midline, pointOf, thirdsBoundaries, zoneFor, type Point } from './overlay2d';
import './face-ai.css';

/** The Face AI report as served by the API (packages/core face3d/analysis.ts, version face-ai-v1). */
export interface FaceAiReport {
  readonly basis: 'scan' | 'photos' | 'photo_2d';
  readonly thirds: { upper: number; middle: number; lower: number; deviation: { upper: number; middle: number; lower: number } } | null;
  readonly symmetryIndex: number | null;
  readonly brow: { differenceMm: number; higherSide: 'left' | 'right' } | null;
  readonly lips: { lowerPerUpper: number; reference: number } | null;
  readonly nasolabialAngle: { deg: number; reference: readonly [number, number]; status: 'below' | 'within' | 'above' } | null;
  readonly wrinkles: { glabella: number | null; forehead: number | null; periorbital: number | null; lowConfidence: readonly string[] } | null;
}

export interface FaceAiProposal {
  readonly tier: 'natural' | 'balance' | 'contour';
  /** Lines like "Toxina 15 U", "malar 1 ml" (already localised by the caller). */
  readonly summary: readonly string[];
  readonly zones: readonly { readonly regionId: string; readonly productKind: ProductKind }[];
  readonly price: { readonly amountCents: number; readonly currency: string } | null;
}

export interface FaceAiViewProps {
  readonly sourceLabel: string;
  readonly photo: { readonly url: string; readonly width: number; readonly height: number; readonly landmarks: readonly Point[]; readonly trichionY?: number | null } | null;
  readonly report: FaceAiReport | null;
  readonly proposals: readonly FaceAiProposal[];
  /** AI explanation of the findings (metered; shown only after someone asked for it). */
  readonly explanation?: string | null;
  readonly state: 'ready' | 'running' | 'empty' | 'failed';
  readonly canAnalyse: boolean;
  readonly onAnalyse?: () => void;
  /** The price of one analysis, shown under the button before the tap (law 15). */
  readonly analyseCost?: string;
  readonly canBuildPlan: boolean;
  readonly onBuildPlan?: (tier: FaceAiProposal['tier']) => void;
  readonly building?: boolean;
  readonly locale: string;
}

const TIER_KEY: Record<FaceAiProposal['tier'], MessageKey> = {
  natural: 'faceAi.tier.natural',
  balance: 'faceAi.tier.balance',
  contour: 'faceAi.tier.contour',
};
const TIER_LETTER: Record<FaceAiProposal['tier'], string> = { natural: 'A', balance: 'B', contour: 'C' };

const pct = (v: number, locale: string) => `${Math.round(v).toLocaleString(locale)}%`;
const num = (v: number, locale: string, d = 1) => v.toLocaleString(locale, { maximumFractionDigits: d, minimumFractionDigits: 0 });

/** Face AI · analysis and proposals (screen 3). The professional decides; every simulation is illustrative. */
export function FaceAiView(props: FaceAiViewProps) {
  const { t } = useApp();
  const { report, photo, proposals, state } = props;
  const [chosen, setChosen] = useState<FaceAiProposal['tier'] | null>(proposals.find((p) => p.tier === 'balance')?.tier ?? proposals[0]?.tier ?? null);
  return (
    <div className="face-ai">
      <Card
        className="face-ai__frontal"
        icon={<Icon icon={Ruler} />}
        eyebrow={t('faceAi.frontal')}
        actions={<Pill tone="ink">{props.sourceLabel}</Pill>}
      >
        {photo ? <FrontalAnalysis photo={photo} report={report} locale={props.locale} /> : <EmptyState title={t('faceAi.noPhotoTitle')} description={t('faceAi.noPhotoBody')} />}
      </Card>

      <div className="face-ai__side">
        <Card
          icon={<Icon icon={Scales} />}
        eyebrow={t('faceAi.proportions')}
          actions={report && report.symmetryIndex !== null ? <Pill tone="ok">{t('faceAi.symmetry', { value: pct(report.symmetryIndex, props.locale) })}</Pill> : undefined}
        >
          {report ? (
            <Proportions report={report} locale={props.locale} />
          ) : (
            <EmptyState
              title={state === 'running' ? t('faceAi.runningTitle') : state === 'failed' ? t('faceAi.failedTitle') : t('faceAi.emptyTitle')}
              description={state === 'running' ? t('faceAi.runningBody') : t('faceAi.emptyBody')}
              action={
                props.canAnalyse && props.onAnalyse && state !== 'running' ? (
                  <span className="face-ai__analyse">
                    <Button onClick={props.onAnalyse} leadingIcon={<Icon icon={Sparkle} />}>
                      {t('faceAi.analyse')}
                    </Button>
                    {props.analyseCost && <span className="face-ai__cost">{props.analyseCost}</span>}
                  </span>
                ) : undefined
              }
            />
          )}
          {props.explanation && (
            <div className="face-ai__explanation" role="note">
              <span className="af-eyebrow">{t('faceAi.explanation')}</span>
              <p>{props.explanation}</p>
            </div>
          )}
        </Card>

        {report && (
          <Card
            icon={<Icon icon={Sparkle} />}
        eyebrow={t('faceAi.proposals')}
            actions={<span className="small">{t('faceAi.professionalDecides')}</span>}
          >
            {proposals.length === 0 ? (
              <p className="small">{t('faceAi.noProposals')}</p>
            ) : (
              <>
                <ProposalCards proposals={proposals} photo={photo} chosen={chosen} onChoose={setChosen} locale={props.locale} t={t} />
                {props.canBuildPlan && chosen && props.onBuildPlan && (
                  <Button className="face-ai__build" loading={props.building} leadingIcon={<Icon icon={Sparkle} />} onClick={() => props.onBuildPlan?.(chosen)}>
                    {t('faceAi.buildPlan', { letter: TIER_LETTER[chosen] })}
                  </Button>
                )}
              </>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}

function FrontalAnalysis({ photo, report, locale }: { photo: NonNullable<FaceAiViewProps['photo']>; report: FaceAiReport | null; locale: string }) {
  const { t } = useApp();
  const l = photo.landmarks;
  const ok = l.length >= 468;
  const box = ok ? faceBox(l, 0.22) : { x: 0, y: 0, width: photo.width, height: photo.height };
  const iod = ok ? interOcular(l) : 0;
  const [top, glabella, subnasale, menton] = ok ? thirdsBoundaries(l, photo.trichionY) : [0, 0, 0, 0];
  const [m0, m1] = ok ? midline(l) : [[0, 0] as Point, [0, 0] as Point];
  const brows = ok ? [pointOf(l, LM.rightBrowApex), pointOf(l, LM.leftBrowApex)] : [];
  const label = ok
    ? t('faceAi.altFrontal', {
        upper: report?.thirds ? pct(report.thirds.upper, locale) : '—',
        middle: report?.thirds ? pct(report.thirds.middle, locale) : '—',
        lower: report?.thirds ? pct(report.thirds.lower, locale) : '—',
      })
    : t('faceAi.altPhoto');
  const stroke = iod / 90;
  const chip = (y0: number, y1: number, value: number | undefined, dev: number | undefined) => {
    if (value === undefined) return null;
    const warn = dev !== undefined && Math.abs(dev) >= 5;
    const y = (y0 + y1) / 2;
    const x = box.x + box.width - iod * 0.42;
    return (
      <g className={warn ? 'face-ai__chip face-ai__chip--warn' : 'face-ai__chip'} transform={`translate(${x} ${y})`}>
        <rect x={-iod * 0.3} y={-iod * 0.13} width={iod * 0.6} height={iod * 0.26} rx={iod * 0.13} />
        <text textAnchor="middle" dominantBaseline="central" fontSize={iod * 0.14}>
          {pct(value, locale)}
        </text>
      </g>
    );
  };
  return (
    <svg className="face-ai__photo" viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} role="img" aria-label={label} preserveAspectRatio="xMidYMid slice">
      <image href={photo.url} x={0} y={0} width={photo.width} height={photo.height} />
      {ok && (
        <g fill="none" strokeWidth={stroke}>
          {[top, glabella, subnasale, menton].map((y) => (
            <line key={y} className="face-ai__third" x1={box.x + iod * 0.2} x2={box.x + box.width - iod * 0.8} y1={y} y2={y} strokeDasharray={`${stroke * 6} ${stroke * 5}`} />
          ))}
          <line className="face-ai__midline" x1={m0[0]} y1={m0[1] - iod * 0.3} x2={m1[0]} y2={m1[1] + iod * 0.2} />
          {report?.brow && brows.length === 2 && (
            <g>
              <line className="face-ai__brow" x1={brows[0]![0]} y1={brows[0]![1]} x2={brows[1]![0]} y2={brows[1]![1]} strokeWidth={stroke * 1.6} />
              <g className="face-ai__chip face-ai__chip--warn" transform={`translate(${(brows[0]![0] + brows[1]![0]) / 2 + iod * 0.45} ${Math.min(brows[0]![1], brows[1]![1]) - iod * 0.22})`}>
                <rect x={-iod * 0.36} y={-iod * 0.12} width={iod * 0.72} height={iod * 0.24} rx={iod * 0.12} />
                <text textAnchor="middle" dominantBaseline="central" fontSize={iod * 0.12}>
                  Δ {num(report.brow.differenceMm, locale)} mm
                </text>
              </g>
            </g>
          )}
          {KEY_POINTS.map((i) => {
            const p = pointOf(l, i);
            return <circle key={i} className="face-ai__dot" cx={p[0]} cy={p[1]} r={iod * 0.035} strokeWidth={stroke} />;
          })}
          {report?.thirds && (
            <>
              {chip(top, glabella, report.thirds.upper, report.thirds.deviation.upper)}
              {chip(glabella, subnasale, report.thirds.middle, report.thirds.deviation.middle)}
              {chip(subnasale, menton, report.thirds.lower, report.thirds.deviation.lower)}
            </>
          )}
        </g>
      )}
    </svg>
  );
}

function Bar({ value, warn }: { value: number; warn?: boolean }) {
  return (
    <span className={warn ? 'face-ai__bar face-ai__bar--warn' : 'face-ai__bar'} aria-hidden="true">
      <span style={{ width: `${Math.max(0, Math.min(100, (value / 50) * 100))}%` }} />
    </span>
  );
}

function Proportions({ report, locale }: { report: FaceAiReport; locale: string }) {
  const { t } = useApp();
  const rows: { key: string; label: string; value: string; bar?: { v: number; warn: boolean }; aside?: string; asideWarn?: boolean }[] = [];
  if (report.thirds) {
    for (const k of ['upper', 'middle', 'lower'] as const) {
      const dev = report.thirds.deviation[k];
      const warn = Math.abs(dev) >= 5;
      rows.push({
        key: k,
        label: t(`faceAi.third.${k}` as MessageKey),
        value: pct(report.thirds[k], locale),
        bar: { v: report.thirds[k], warn },
        aside: warn ? `${dev > 0 ? '+' : '−'}${pct(Math.abs(dev), locale)}` : undefined,
        asideWarn: warn,
      });
    }
  }
  if (report.brow) {
    rows.push({
      key: 'brow',
      label: report.brow.higherSide === 'left' ? t('faceAi.browLeftHigher') : t('faceAi.browRightHigher'),
      value: `${num(report.brow.differenceMm, locale)} mm`,
    });
  }
  if (report.lips) {
    rows.push({ key: 'lips', label: t('faceAi.lipRatio'), value: `1 : ${num(report.lips.lowerPerUpper, locale)}`, aside: t('faceAi.lipReference', { value: num(report.lips.reference, locale) }) });
  }
  if (report.nasolabialAngle) {
    rows.push({ key: 'nasolabial', label: t('faceAi.nasolabial'), value: `${num(report.nasolabialAngle.deg, locale, 0)}°`, aside: report.basis === 'photo_2d' ? undefined : t('faceAi.profile3d') });
  }
  if (report.wrinkles) {
    const w = report.wrinkles;
    const g = (v: number | null) => (v === null ? '–' : String(v));
    rows.push({ key: 'wrinkles', label: t('faceAi.wrinkles'), value: `${g(w.glabella)} · ${g(w.forehead)} · ${g(w.periorbital)}`, aside: t('faceAi.wrinkleScale') });
  }
  return (
    <dl className="face-ai__rows">
      {rows.map((r) => (
        <div key={r.key} className="face-ai__row">
          <dt>{r.label}</dt>
          <dd>
            <strong>{r.value}</strong>
            {r.bar && <Bar value={r.bar.v} warn={r.bar.warn} />}
            {r.aside && <span className={r.asideWarn ? 'face-ai__aside face-ai__aside--warn' : 'face-ai__aside'}>{r.aside}</span>}
          </dd>
        </div>
      ))}
      {report.wrinkles && report.wrinkles.lowConfidence.length > 0 && <p className="small">{t('faceAi.lowConfidence')}</p>}
      <p className="small face-ai__estimate">{t('faceAi.estimateNote')}</p>
    </dl>
  );
}

function ProposalCards({
  proposals,
  photo,
  chosen,
  onChoose,
  locale,
  t,
}: {
  proposals: readonly FaceAiProposal[];
  photo: FaceAiViewProps['photo'];
  chosen: FaceAiProposal['tier'] | null;
  onChoose: (tier: FaceAiProposal['tier']) => void;
  locale: string;
  t: TFunction;
}) {
  const name = useId();
  return (
    <div className="face-ai__proposals" role="radiogroup" aria-label={t('faceAi.proposals')}>
      {proposals.map((p) => {
        const id = `${name}-${p.tier}`;
        return (
          <label key={p.tier} htmlFor={id} className={chosen === p.tier ? 'face-ai__proposal is-chosen' : 'face-ai__proposal'}>
            <input id={id} type="radio" name={name} value={p.tier} checked={chosen === p.tier} onChange={() => onChoose(p.tier)} className="af-visually-hidden" />
            {photo && <Simulation photo={photo} zones={p.zones} t={t} />}
            <strong>
              {TIER_LETTER[p.tier]} · {t(TIER_KEY[p.tier])}
            </strong>
            <span className="small">{p.summary.join(' + ')}</span>
            {p.price && <span className="small face-ai__price">{new Intl.NumberFormat(locale, { style: 'currency', currency: p.price.currency, maximumFractionDigits: 0 }).format(p.price.amountCents / 100)}</span>}
          </label>
        );
      })}
    </div>
  );
}

/** Illustrative simulation: the treated zones tinted on the patient's own photo, always watermarked (law 18). */
export function Simulation({ photo, zones, t }: { photo: NonNullable<FaceAiViewProps['photo']>; zones: FaceAiProposal['zones']; t: TFunction }) {
  const blur = useId().replace(/:/g, '');
  const ellipses = useMemo(
    () => zones.map((z) => ({ z, e: zoneFor(photo.landmarks, z.regionId) })).filter((x): x is { z: (typeof zones)[number]; e: NonNullable<ReturnType<typeof zoneFor>> } => x.e !== null),
    [photo.landmarks, zones],
  );
  if (photo.landmarks.length < 468) return null;
  const box = faceBox(photo.landmarks, 0.1);
  const iod = interOcular(photo.landmarks);
  return (
    <svg className="face-ai__sim" viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} role="img" aria-label={t('faceAi.simulationAlt')} preserveAspectRatio="xMidYMid slice">
      <defs>
        <filter id={blur} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation={iod * 0.06} />
        </filter>
      </defs>
      <image href={photo.url} x={0} y={0} width={photo.width} height={photo.height} />
      <g filter={`url(#${blur})`}>
        {ellipses.map(({ z, e }) => (
          <ellipse key={`${z.regionId}-${z.productKind}`} cx={e.cx} cy={e.cy} rx={e.rx} ry={e.ry} transform={`rotate(${e.rotate} ${e.cx} ${e.cy})`} fill={PRODUCT_COLORS[z.productKind]} opacity={0.45} />
        ))}
      </g>
      <g className="face-ai__watermark" transform={`translate(${box.x + iod * 0.12} ${box.y + box.height - iod * 0.42})`}>
        <rect width={iod * 1.15} height={iod * 0.3} rx={iod * 0.05} />
        <text x={iod * 0.08} y={iod * 0.12} fontSize={iod * 0.1}>
          {t('faceAi.watermarkLine1')}
        </text>
        <text x={iod * 0.08} y={iod * 0.24} fontSize={iod * 0.1}>
          {t('faceAi.watermarkLine2')}
        </text>
      </g>
    </svg>
  );
}
