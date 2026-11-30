import { RetryableRunError, failStalledReconstruction, runAnalysis, runPackInstall, runReconstruction, syncFace3dEngine } from '@af/core';
import type { face3dAnalysisRun, face3dEngineSync, face3dPackInstall, face3dReconstructionRun } from '@af/jobs';
import type { JobHandler } from '../framework';

/** Build 3B · runs one reconstruction; on the last attempt a stuck run is closed as failed (nobody waits forever). */
export const reconstructionRunHandler: JobHandler<typeof face3dReconstructionRun.schema> = async ({ data, job, services, log }) => {
  try {
    return await runReconstruction(services, data.reconstructionId, { budgetMs: 20 * 60_000 });
  } catch (error) {
    const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    log.warn({ err: error instanceof Error ? error.message : String(error), reconstructionId: data.reconstructionId, last, retryable: error instanceof RetryableRunError }, 'reconstruction run interrupted');
    if (last) await failStalledReconstruction(services, data.reconstructionId, error instanceof RetryableRunError ? 'engine_unavailable' : 'processing_failed');
    throw error;
  }
};

export const packInstallHandler: JobHandler<typeof face3dPackInstall.schema> = ({ data, services }) => runPackInstall(services, data.packId, data.requestedBy);

export const engineSyncHandler: JobHandler<typeof face3dEngineSync.schema> = ({ services }) => syncFace3dEngine(services);

export const analysisRunHandler: JobHandler<typeof face3dAnalysisRun.schema> = ({ data, services }) => runAnalysis(services, data.analysisId);
