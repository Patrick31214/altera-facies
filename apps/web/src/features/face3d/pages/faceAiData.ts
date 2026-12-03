import type { FaceAiProposal, FaceAiReport, FaceAiViewProps } from '@/features/face-ai/FaceAiView';
import type { Point } from '@/features/face-ai/overlay2d';
import type { ApiFaceAi, ApiFaceAiTier } from './apiTypes';
import { studioKind } from './studioData';
import { suggestTreatmentRegion } from './treatmentRegions';

/** Pure mapping of `GET /patients/{id}/face-ai` to the Face AI view (screen 3). Unit-tested. */

const round = (v: number) => Math.round(v * 100) / 100;
/** A [min, max] pair as the client reads it (an array). */
const lo = (r: readonly number[]) => r[0] ?? 0;
const hi = (r: readonly number[]) => r[1] ?? r[0] ?? 0;

export interface ProposalText {
  /** "Toxina", "Ácido hialurônico", "Bioestimulador". */
  readonly kind: (kind: 'toxin' | 'filler' | 'biostimulator') => string;
  /** Label of a clinical treatment region ("malar", "olheiras"). */
  readonly region: (regionId: string) => string;
  /** "12–16 U", "0,8–1,2 ml". */
  readonly range: (min: number, max: number, unit: 'U' | 'ml') => string;
}

/**
 * Lines of a proposal: one per product family for toxin ("Toxina 12–16 U", all regions together), one per treatment
 * region for fillers and biostimulators ("Ácido hialurônico · malar 0,8–1,2 ml").
 */
export function proposalSummary(candidates: ApiFaceAiTier['candidates'], text: ProposalText): string[] {
  const toxin = candidates.filter((c) => c.productKind === 'toxin');
  const lines: string[] = [];
  if (toxin.length > 0) {
    const min = round(toxin.reduce((n, c) => n + lo(c.range), 0));
    const max = round(toxin.reduce((n, c) => n + hi(c.range), 0));
    lines.push(`${text.kind('toxin')} ${text.range(min, max, 'U')}`);
  }
  const groups = new Map<string, { kind: 'filler' | 'biostimulator'; region: string; min: number; max: number; unit: 'U' | 'ml' }>();
  for (const c of candidates) {
    if (c.productKind === 'toxin') continue;
    const region = suggestTreatmentRegion(c.regionId, c.productKind)?.regionId ?? c.regionId.replace(/_(left|right)$/, '');
    const key = `${c.productKind}:${region}`;
    const g = groups.get(key);
    if (g) {
      g.min += lo(c.range);
      g.max += hi(c.range);
    } else groups.set(key, { kind: c.productKind, region, min: lo(c.range), max: hi(c.range), unit: c.unit });
  }
  for (const g of groups.values()) lines.push(`${text.kind(g.kind)} · ${text.region(g.region)} ${text.range(round(g.min), round(g.max), g.unit)}`);
  return lines;
}


export function proposalsOf(tiers: readonly ApiFaceAiTier[], text: ProposalText): FaceAiProposal[] {
  const order = ['natural', 'balance', 'contour'] as const;
  return [...tiers]
    .sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier))
    .map((tier) => ({
      tier: tier.tier,
      summary: proposalSummary(tier.candidates, text),
      zones: tier.candidates.map((c) => ({ regionId: c.regionId, productKind: studioKind(c.productKind) })),
      // Prices come from the clinic's own procedures: the professional sets them in the plan.
      price: null,
    }));
}

/** The engine's report, when it has the shape of version face-ai-v1. */
export function reportOf(report: ApiFaceAi['report']): FaceAiReport | null {
  if (!report || typeof report !== 'object') return null;
  const basis = (report as { basis?: unknown }).basis;
  if (basis !== 'scan' && basis !== 'photos' && basis !== 'photo_2d') return null;
  const r = report as Partial<FaceAiReport>;
  return {
    basis,
    thirds: r.thirds ?? null,
    symmetryIndex: typeof r.symmetryIndex === 'number' ? r.symmetryIndex : null,
    brow: r.brow ?? null,
    lips: r.lips ?? null,
    nasolabialAngle: r.nasolabialAngle ?? null,
    wrinkles: r.wrinkles ?? null,
  };
}

export function photoOf(photo: ApiFaceAi['photo']): FaceAiViewProps['photo'] {
  if (!photo) return null;
  return {
    url: photo.url,
    width: photo.imageSize[0] ?? 0,
    height: photo.imageSize[1] ?? 0,
    landmarks: photo.landmarks.map((p) => [p[0] ?? 0, p[1] ?? 0] as Point),
  };
}

/** The view's state: running while an analysis is queued or running, failed when the last one failed. */
export function viewState(data: Pick<ApiFaceAi, 'active' | 'analysis' | 'report'>): FaceAiViewProps['state'] {
  if (data.active) return 'running';
  if (data.report) return 'ready';
  if (data.analysis?.state === 'failed') return 'failed';
  return 'empty';
}
