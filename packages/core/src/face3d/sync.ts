import { and, eq, isNull, sql } from 'drizzle-orm';
import { facePacks, faceReconstructions, withContext } from '@af/db';
import { auditDetached } from '../actions/executor';
import type { Services } from '../actions/types';
import { FaceEngineError } from './engine-client';
import { storageOf } from './views';
import { expirePackUploads } from '../domain/face3d-pack-upload';

/**
 * The worker's periodic face3d.engine_sync: keeps the engine and the platform in step.
 * - An engine that lost an installed pack (new container or volume) gets it again from storage.
 * - Reconstructions queued but never picked up (the enqueue after commit failed) are enqueued again.
 */
export async function syncFace3dEngine(services: Services): Promise<{ reinstalled: string[]; requeued: number; reachable: boolean; expiredUploads?: number }> {
  const expiredUploads = await expirePackUploads(services);
  const face3d = services.face3d;
  if (!face3d?.engine || face3d.storage === null) return { reinstalled: [], requeued: 0, reachable: false, expiredUploads };
  const engine = face3d.engine;
  const storage = storageOf(services);
  const reinstalled: string[] = [];
  let info: Awaited<ReturnType<typeof engine.info>>;
  try {
    info = await engine.info();
  } catch (error) {
    if (error instanceof FaceEngineError) return { reinstalled, requeued: 0, reachable: false, expiredUploads };
    throw error;
  }
  const installed = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select()
      .from(facePacks)
      .where(and(eq(facePacks.status, 'installed'), isNull(facePacks.deletedAt), sql`${facePacks.kind} in ('anatomy', 'builtin_head')`)),
  );
  const engineAnatomySha = (info.anatomy as { sha256?: string | null } | undefined)?.sha256 ?? null;
  const engineBuiltins = new Map(
    ((info.builtinModels as { id: string; sha256?: string | null; status?: string }[] | undefined) ?? []).map((b) => [b.id, b.sha256 ?? null]),
  );
  for (const pack of installed) {
    const engineSha = pack.kind === 'anatomy' ? engineAnatomySha : (engineBuiltins.get(pack.target) ?? null);
    if (engineSha === pack.sha256 || !pack.storageRef) continue;
    const zip = await storage.read(pack.storageRef);
    if (pack.kind === 'anatomy') await engine.installAnatomyPack(zip);
    else await engine.installBuiltinHead(pack.target as 'model_female' | 'model_male', zip);
    reinstalled.push(`${pack.kind}:${pack.target}`);
    await auditDetached(services, {
      action: 'face3d.engine_sync.reinstall',
      outcome: 'success',
      actorType: 'system',
      targetType: 'face_pack',
      targetId: pack.id,
      metadata: { kind: pack.kind, target: pack.target, engineSha },
    });
  }
  const stale = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: faceReconstructions.id, organizationId: faceReconstructions.organizationId })
      .from(faceReconstructions)
      .where(
        and(
          eq(faceReconstructions.state, 'queued'),
          isNull(faceReconstructions.engineJobId),
          isNull(faceReconstructions.deletedAt),
          isNull(faceReconstructions.cancelRequestedAt),
          sql`coalesce(${faceReconstructions.submittedAt}, ${faceReconstructions.createdAt}) < now() - interval '15 minutes'`,
        ),
      )
      .limit(500),
  );
  for (const r of stale) await face3d.jobs.reconstructionRun({ reconstructionId: r.id, organizationId: r.organizationId });
  return { reinstalled, requeued: stale.length, reachable: true, expiredUploads };
}
