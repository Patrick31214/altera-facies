import { eq } from 'drizzle-orm';
import { conversations, messages, withContext } from '@af/db';
import type { Services } from '../../actions/types';
import { fileKind } from '../../platform/file-kinds';
import { GraphApiError, GraphClient, whatsAppConfig } from './graph';
import { ingestBytes, type MediaPipeline } from './media';
import { senderFor, TransientSendError } from './send';
import { clinicAccount, publishConversation, runSystem } from './store';

/**
 * Downloads one inbound WhatsApp media file (job `messaging.media_fetch`) with the receiving
 * number's token, then runs it through the file pipeline (scan, real type, metadata removal,
 * encryption) as a `message_attachment` of the patient. Idempotent: a message whose media is
 * no longer pending is left alone.
 */
export async function fetchInboundMedia(
  services: Services,
  deps: MediaPipeline,
  messageId: string,
): Promise<{ status: string }> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [m] = await tx.select().from(messages).where(eq(messages.id, messageId));
    if (!m || m.mediaStatus !== 'pending' || !m.providerMediaId) return null;
    const [conv] = await tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
    return { m, conv: conv!, account: await clinicAccount(tx, m.clinicId) };
  });
  if (!loaded) return { status: 'skipped' };
  const { m, conv, account } = loaded;
  const finish = (
    mediaStatus: 'available' | 'rejected' | 'failed',
    objectId: string | null,
    reason: string | null,
  ) =>
    runSystem(services, async (c) => {
      await c.tx
        .update(messages)
        .set({ mediaStatus, mediaObjectId: objectId, errorCode: reason })
        .where(eq(messages.id, m.id));
      publishConversation(c, conv, 'message.media', { messageId: m.id, status: mediaStatus });
    });
  // Inbound media to the platform number is downloaded with the platform's token.
  const sender =
    (await senderFor(services, account)) ??
    (whatsAppConfig().platform ? { token: whatsAppConfig().platform!.accessToken } : null);
  if (!sender) {
    await finish('failed', null, 'channel_not_connected');
    return { status: 'failed' };
  }
  const client = new GraphClient(whatsAppConfig(), sender.token);
  const maxBytes = fileKind('message_attachment')!.maxBytes;
  let bytes: Buffer;
  let mime: string;
  try {
    const info = await client.mediaInfo(m.providerMediaId!);
    mime = info.mime_type;
    bytes = await client.download(info.url, maxBytes);
  } catch (error) {
    if (error instanceof GraphApiError && error.transient) throw new TransientSendError(error.message);
    await finish('failed', null, error instanceof GraphApiError ? error.reason : 'download_failed');
    return { status: 'failed' };
  }
  const filename = typeof m.systemParams.filename === 'string' ? m.systemParams.filename : null;
  const out = await ingestBytes(services, deps, {
    orgId: m.organizationId,
    clinicId: m.clinicId,
    patientId: conv.patientId,
    kind: 'message_attachment',
    bytes,
    declaredContentType: mime,
    ownerType: 'message',
    ownerId: m.id,
    metadata: filename ? { filename: filename.slice(0, 200) } : {},
  });
  await finish(out.status === 'available' ? 'available' : 'rejected', out.objectId, out.reason);
  return { status: out.status };
}
