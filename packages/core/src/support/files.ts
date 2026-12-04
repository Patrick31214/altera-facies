import { and, eq, inArray, isNull } from 'drizzle-orm';
import { storedObjects, uploads, type SupportAttachment, type Tx } from '@af/db';
import type { ActionContext } from '../actions/types';
import { fileUrl } from '../domain/uploads';
import { AppError } from '../errors';
import { defineFileKind } from '../platform/file-kinds';

/**
 * Support attachments are ordinary files of the platform's object storage (Build 2's hand-off
 * "platform": chunked uploads, malware scan, metadata stripping, encryption at rest, signed
 * URLs). Support only defines the kind, checks the references and stores them on the message.
 */
const MB = 1024 * 1024;
export const SUPPORT_ATTACHMENT_KIND = 'support_attachment';
export const SUPPORT_ATTACHMENT_MAX_BYTES = 25 * MB;
export const SUPPORT_ATTACHMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'text/plain'] as const;

defineFileKind({
  kind: SUPPORT_ATTACHMENT_KIND,
  clinical: false,
  uploadPermission: 'files.support_attachment.upload',
  readPermission: 'files.support_attachment.read',
  maxBytes: SUPPORT_ATTACHMENT_MAX_BYTES,
  contentTypes: [...SUPPORT_ATTACHMENT_TYPES],
  requiresPatient: false,
  imageDerivativeWidths: [320, 1280],
});

/**
 * Turns `{ objectId }` references into stored attachments. Each file must be a support
 * attachment of the same organization, not deleted, and uploaded by the person attaching it.
 */
export async function resolveSupportAttachments(tx: Tx, organizationId: string | null, userId: string, refs: readonly { objectId: string }[]): Promise<SupportAttachment[]> {
  if (!refs.length) return [];
  if (!organizationId) throw new AppError('validation_failed', { details: { fields: { attachments: 'not_allowed' } } });
  const ids = [...new Set(refs.map((r) => r.objectId))];
  const rows = await tx
    .select({
      id: storedObjects.id,
      organizationId: storedObjects.organizationId,
      kind: storedObjects.kind,
      byteSize: storedObjects.byteSize,
      contentType: storedObjects.contentType,
      declared: storedObjects.declaredContentType,
      metadata: storedObjects.metadata,
      uploader: uploads.userId,
    })
    .from(storedObjects)
    .leftJoin(uploads, eq(uploads.id, storedObjects.uploadId))
    .where(and(inArray(storedObjects.id, ids), isNull(storedObjects.deletedAt)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const o = byId.get(id);
    // Another organization's or another person's file reads as missing (no existence oracle).
    if (!o || o.organizationId !== organizationId || o.uploader !== userId) throw new AppError('not_found', { details: { resource: 'file', objectId: id } });
    if (o.kind !== SUPPORT_ATTACHMENT_KIND) throw new AppError('validation_failed', { details: { fields: { attachments: 'wrong_kind' }, objectId: id } });
    return { objectId: id, name: (o.metadata.name ?? 'arquivo').slice(0, 200), size: o.byteSize, type: o.contentType ?? o.declared };
  });
}

export interface SupportAttachmentOut {
  readonly objectId: string | null;
  readonly name: string;
  readonly size: number;
  readonly type: string;
  /** `missing`: an attachment without a stored file (metadata only, e.g. from a channel). */
  readonly status: 'processing' | 'available' | 'quarantined' | 'rejected' | 'missing';
  /** Short-lived signed URL, null until the file has been scanned and is available. */
  readonly url: string | null;
}

/** The attachments of several messages, with their state and signed URLs (one query). */
export async function supportAttachmentsOut(ctx: Pick<ActionContext, 'tx' | 'services'>, lists: readonly (readonly SupportAttachment[])[]): Promise<SupportAttachmentOut[][]> {
  const ids = [...new Set(lists.flatMap((l) => l.map((a) => a.objectId).filter((x): x is string => !!x)))];
  const rows = ids.length
    ? await ctx.tx
        .select({ id: storedObjects.id, status: storedObjects.status, derivatives: storedObjects.derivatives, contentType: storedObjects.contentType })
        .from(storedObjects)
        .where(and(inArray(storedObjects.id, ids), isNull(storedObjects.deletedAt)))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return lists.map((l) =>
    l.map((a): SupportAttachmentOut => {
      const o = a.objectId ? byId.get(a.objectId) : undefined;
      if (!o) return { objectId: a.objectId ?? null, name: a.name, size: a.size, type: a.type, status: 'missing', url: null };
      return { objectId: o.id, name: a.name, size: a.size, type: o.contentType ?? a.type, status: o.status, url: fileUrl(ctx, o)?.url ?? null };
    }),
  );
}
