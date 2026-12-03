import { eq, inArray } from 'drizzle-orm';
import { faceAnalyses, faceReconstructions, patientPhotos, patients, withContext } from '@af/db';
import { auditDetached } from '../actions/executor';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { clinicChannel } from '../platform/realtime';
import { openJson, sealJson } from '../domain/clinical/crypto';
import { analyseFace, proposalTiers, type EngineMeasurements, type FaceAnalysisReport, type PhotoProportions, type Sex, type WrinkleResult } from './analysis';
import { FaceEngineError, type EngineFile } from './engine-client';
import { FACE3D_TOPIC } from './events';
import { storageOf } from './views';

/**
 * The worker's face3d.analysis_run: Face AI (proportions, asymmetries, dynamic wrinkles) or Photo AI checks of
 * a patient's photos on the face engine. Photos are read from encrypted storage only inside the worker; the
 * report is sealed per field; the analysis is metered once when it succeeds.
 */
export const METER_ANALYSIS = 'face_ai.analysis';
const EXPRESSION_VIEWS = ['frown', 'raise_brows', 'smile', 'squint'] as const;

export interface PhotoCheck {
  photoId: string;
  view: string;
  passed: boolean;
  checks: { id: string; ok: boolean; value: number | null; target: string; message: string }[];
  pose: { yawDeg: number; pitchDeg: number; rollDeg: number } | null;
  imageSize: [number, number];
  alignment: { matrix: number[]; canonicalSize: [number, number] } | null;
}

export interface FaceAiDocument {
  analysis: FaceAnalysisReport;
  photo: { photoId: string; imageSize: [number, number]; landmarks: [number, number][]; alignment: PhotoCheck['alignment']; checks: PhotoCheck['checks']; passed: boolean } | null;
  tiers: ReturnType<typeof proposalTiers>;
  wrinkleSkipped: string[];
}

interface EnginePhotoResult {
  view: string;
  passed: boolean;
  checks: PhotoCheck['checks'];
  pose: PhotoCheck['pose'];
  imageSize: [number, number];
  landmarks: [number, number][];
  alignment: PhotoCheck['alignment'];
  proportions: {
    facialThirds?: { upperPercent: number; middlePercent: number; lowerPercent: number };
    browHeight?: { differenceMm: number; higherSide: 'left' | 'right' };
    lipRatio?: { lowerPerUpper: number };
    symmetry?: { index2d: number };
  } | null;
}

/** The engine's view of a stored photo: its angle and expression as captured. */
export function engineView(angle: string, expression: string): string {
  if (expression === 'frown') return 'frown';
  if (expression === 'raised_brows') return 'raise_brows';
  if (expression === 'smile') return 'smile';
  if (expression === 'squint') return 'squint';
  if (angle === 'left_45' || angle === 'left_profile') return 'left';
  if (angle === 'right_45' || angle === 'right_profile') return 'right';
  return 'front';
}

export function photoProportions(p: EnginePhotoResult['proportions']): PhotoProportions | null {
  if (!p) return null;
  return {
    thirds: p.facialThirds,
    browHeightDifferenceMm: p.browHeight?.differenceMm,
    browHigherSide: p.browHeight?.higherSide,
    lipLowerPerUpper: p.lipRatio?.lowerPerUpper,
    symmetryIndex: p.symmetry?.index2d,
  };
}

async function update(services: Services, id: string, set: Partial<typeof faceAnalyses.$inferInsert>) {
  await withContext(services.db, { scope: 'system' }, (tx) => tx.update(faceAnalyses).set(set).where(eq(faceAnalyses.id, id)));
}

export async function runAnalysis(services: Services, analysisId: string): Promise<{ state: string }> {
  const engine = services.face3d?.engine;
  if (!engine) throw new AppError('face_engine_not_configured');
  const [row] = await withContext(services.db, { scope: 'system' }, (tx) => tx.select().from(faceAnalyses).where(eq(faceAnalyses.id, analysisId)));
  if (!row || row.deletedAt) return { state: 'missing' };
  if (row.state === 'succeeded' || row.state === 'failed') return { state: row.state };
  await update(services, row.id, { state: 'running' });
  const storage = storageOf(services);
  const photoIds = Object.values(row.photoIds);
  const photos = await withContext(services.db, { scope: 'system' }, (tx) => tx.select().from(patientPhotos).where(inArray(patientPhotos.id, photoIds)));
  const fileOf = async (photoId: string): Promise<EngineFile> => {
    const p = photos.find((x) => x.id === photoId && x.patientId === row.patientId);
    if (!p) throw new AppError('not_found', { details: { resource: 'photo', photoId } });
    return { name: `${photoId}.jpg`, contentType: 'application/octet-stream', bytes: await storage.read(p.objectId) };
  };
  const finish = async (state: 'succeeded' | 'failed', doc: unknown, errorCode: string | null) => {
    await withContext(services.db, { scope: 'system' }, async (tx) => {
      let ledgerId: string | null = null;
      if (state === 'succeeded') {
        const entry = await services.spend.record(tx, {
          orgId: row.organizationId,
          clinicId: row.clinicId,
          meter: METER_ANALYSIS,
          quantity: 1,
          idempotencyKey: `${METER_ANALYSIS}:${row.id}`,
          sourceType: 'job',
          sourceId: row.id,
          actorUserId: row.requestedBy,
        });
        ledgerId = entry.id || null;
      }
      await tx
        .update(faceAnalyses)
        .set({ state, errorCode, finishedAt: new Date(), spendLedgerId: ledgerId, ...(doc ? { reportCt: sealJson(services.crypto, 'face_analyses', 'report', row.id, doc) } : {}) })
        .where(eq(faceAnalyses.id, row.id));
    });
    await services.realtime.publish(clinicChannel(row.organizationId, row.clinicId, FACE3D_TOPIC.topic), {
      type: 'face3d.analysis.finished',
      data: { analysisId: row.id, patientId: row.patientId, kind: row.kind, state, errorCode },
    });
    await auditDetached(services, {
      action: `face3d.analysis.${state}`,
      outcome: state === 'succeeded' ? 'success' : 'failure',
      actorType: 'system',
      organizationId: row.organizationId,
      clinicId: row.clinicId,
      targetType: 'face_analysis',
      targetId: row.id,
      reason: errorCode,
      metadata: { kind: row.kind },
    });
    return { state };
  };

  try {
    if (row.kind === 'photo_check') {
      const checks: PhotoCheck[] = [];
      for (const [, photoId] of Object.entries(row.photoIds)) {
        const p = photos.find((x) => x.id === photoId);
        const r = (await engine.photoAnalysis({ orgId: row.organizationId, view: engineView(p?.angle ?? 'front', p?.expression ?? 'neutral'), photo: await fileOf(photoId) })) as unknown as EnginePhotoResult;
        checks.push({ photoId, view: r.view, passed: r.passed, checks: r.checks, pose: r.pose, imageSize: r.imageSize, alignment: r.alignment });
      }
      return await finish('succeeded', { checks }, null);
    }

    const frontId = row.photoIds.front;
    let front: EnginePhotoResult | null = null;
    if (frontId) front = (await engine.photoAnalysis({ orgId: row.organizationId, view: 'front', photo: await fileOf(frontId) })) as unknown as EnginePhotoResult;
    let wrinkles: WrinkleResult | null = null;
    let wrinkleSkipped: string[] = [];
    const expressions = EXPRESSION_VIEWS.filter((v) => row.photoIds[v]);
    if (frontId && expressions.length > 0) {
      const files: Partial<Record<'neutral' | (typeof EXPRESSION_VIEWS)[number], EngineFile>> = { neutral: await fileOf(frontId) };
      for (const v of expressions) files[v] = await fileOf(row.photoIds[v]!);
      const w = (await engine.wrinkleAnalysis({ orgId: row.organizationId, photos: files })) as unknown as WrinkleResult & { skipped?: { id: string }[] };
      wrinkles = { regions: w.regions };
      wrinkleSkipped = (w.skipped ?? []).map((s) => s.id);
    }
    let measurements: EngineMeasurements | null = null;
    let basis: FaceAnalysisReport['basis'] = 'photo_2d';
    if (row.reconstructionId) {
      const [recon] = await withContext(services.db, { scope: 'system' }, (tx) => tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, row.reconstructionId!)));
      if (recon?.state === 'succeeded' && recon.summaryCt && recon.patientId === row.patientId) {
        const summary = JSON.parse(await services.crypto.decrypt(recon.summaryCt, `face_reconstructions.summary_ct:${recon.id}`)) as { measurements?: EngineMeasurements };
        measurements = summary.measurements ?? null;
        basis = recon.source === 'patient_scan' ? 'scan' : 'photos';
      }
    }
    const [patient] = await withContext(services.db, { scope: 'system' }, (tx) => tx.select().from(patients).where(eq(patients.id, row.patientId)));
    const profile = patient ? await openJson<{ sex?: string }>(services.crypto, 'patients', 'profile', patient.id, patient.profileCiphertext) : null;
    const sex: Sex = profile?.sex === 'female' || profile?.sex === 'male' ? profile.sex : null;
    const analysis = analyseFace({ basis, measurements, photo: photoProportions(front?.proportions ?? null), wrinkles, sex });
    const doc: FaceAiDocument = {
      analysis,
      photo: front && frontId ? { photoId: frontId, imageSize: front.imageSize, landmarks: front.landmarks, alignment: front.alignment, checks: front.checks, passed: front.passed } : null,
      tiers: proposalTiers(analysis.candidates),
      wrinkleSkipped,
    };
    return await finish('succeeded', doc, null);
  } catch (error) {
    if (error instanceof FaceEngineError && error.retryable) throw error;
    const code = error instanceof FaceEngineError || error instanceof AppError ? error.code : 'processing_failed';
    if (!(error instanceof FaceEngineError) && !(error instanceof AppError)) throw error;
    return finish('failed', null, code);
  }
}
