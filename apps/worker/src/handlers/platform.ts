import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { uploadParts, uploads, withContext } from '@af/db';
import { deliverNotification, TransientDeliveryError, type PushSender } from '@af/core';
import type { mediaProcess, notificationsDeliver, uploadsExpire } from '@af/jobs';
import { processStoredObject, type MalwareScanner } from '@af/platform';
import type { JobHandler } from '../framework';

/** Build 2: the file pipeline (scan before anything becomes available). */
export function mediaProcessHandler(scanner: MalwareScanner): JobHandler<typeof mediaProcess.schema> {
  return async ({ data, services, log }) => {
    const outcome = await processStoredObject(services, scanner, data.objectId);
    if (outcome.status !== 'available') log.info({ objectId: data.objectId, ...outcome }, 'file not made available');
    return outcome;
  };
}

/** Build 2: notification delivery (push and e-mail; in-app is created with the notification). */
export function notificationsDeliverHandler(push: PushSender): JobHandler<typeof notificationsDeliver.schema> {
  return async ({ data, services }) => {
    try {
      return await deliverNotification(services, push, data.notificationId, data.channel);
    } catch (error) {
      // Transient push failures are retried by the queue with backoff.
      if (error instanceof TransientDeliveryError) throw error;
      throw error;
    }
  };
}

/** Build 2: expires abandoned uploads and removes their transient staging parts. */
export const uploadsExpireHandler: JobHandler<typeof uploadsExpire.schema> = async ({ services }) => {
  const expired = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .update(uploads)
      .set({ state: 'expired' })
      .where(and(inArray(uploads.state, ['open', 'completing']), lte(uploads.expiresAt, sql`now()`)))
      .returning({ id: uploads.id, stagingPrefix: uploads.stagingPrefix }),
  );
  let removed = 0;
  for (const u of expired) {
    const parts = await withContext(services.db, { scope: 'system' }, (tx) => tx.select({ n: uploadParts.partNumber }).from(uploadParts).where(eq(uploadParts.uploadId, u.id)));
    for (const p of parts) {
      await services.storage.deleteTransient(`${u.stagingPrefix}/${String(p.n).padStart(5, '0')}`).catch(() => undefined);
      removed++;
    }
  }
  return { expired: expired.length, partsRemoved: removed };
};
