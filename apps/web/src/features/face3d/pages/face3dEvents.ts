import type { RealtimeEvent } from '@/lib/realtime';

/** Events of the unit's 3D topic (payloads carry ids only; the page re-reads through the API). */
export type Face3dEvent =
  | {
      readonly type: 'face3d.reconstruction.progress';
      readonly reconstructionId: string;
      readonly state: string;
      readonly stage: string | null;
      readonly progress: number;
    }
  | { readonly type: 'face3d.reconstruction.finished'; readonly reconstructionId: string; readonly state: string; readonly errorCode: string | null }
  | { readonly type: 'face3d.analysis.finished'; readonly analysisId: string; readonly patientId: string | null; readonly kind: string; readonly state: string };

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Parses a realtime event of the 3D topic (null for anything else or a malformed payload). */
export function parseFace3dEvent(e: RealtimeEvent): Face3dEvent | null {
  const d = e.data;
  if (e.type === 'face3d.reconstruction.progress') {
    const id = str(d.reconstructionId);
    const state = str(d.state);
    if (!id || !state) return null;
    return { type: e.type, reconstructionId: id, state, stage: str(d.stage), progress: typeof d.progress === 'number' ? d.progress : 0 };
  }
  if (e.type === 'face3d.reconstruction.finished') {
    const id = str(d.reconstructionId);
    const state = str(d.state);
    if (!id || !state) return null;
    return { type: e.type, reconstructionId: id, state, errorCode: str(d.errorCode) };
  }
  if (e.type === 'face3d.analysis.finished') {
    const id = str(d.analysisId);
    const state = str(d.state);
    if (!id || !state) return null;
    return { type: e.type, analysisId: id, patientId: str(d.patientId), kind: str(d.kind) ?? '', state };
  }
  return null;
}
