import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { documents, documentSigningRequests } from '@af/db';
import { defineAction } from '../../actions/define';
import { AppError } from '../../errors';
import { signFileUrl } from '../../platform/signed-urls';
import { PORTAL_PERMS } from '../portal/permissions';
import { enterRecord, mergePages, recordsOf } from '../portal/records';
import { S, iso, isoOrNull, pageLimit, readCursor, zId, zIso, zPageInput } from '../shared';
import { sealUnavailableReason } from './config';
import { patientBlock } from './documents';
import { loadDocument } from './model';
import { openSigningRequest } from './signing';

/**
 * The patient's own documents in the portal ("Documentos"): what waits for their signature and
 * what they signed, across every clinic they are linked to, with the clinic's name. Downloads are
 * short-lived signed URLs; signing opens the module's own one-time-code flow (a portal request,
 * replacing any pending link). Archived documents are not shown to the patient.
 */
const TAGS = ['portal', 'documents'];
const base = { tags: TAGS, auth: 'patient', tenant: 'none', permission: PORTAL_PERMS.SELF, ai: 'never' } as const;

/** How long a link the patient opened in the portal stays valid. */
export const PORTAL_SIGNING_TTL_MS = 60 * 60_000;

const zPortalDocument = z.object({
  id: zId(),
  patientId: zId(),
  clinicName: z.string(),
  title: z.string(),
  kind: z.enum(['consent', 'image_use', 'treatment', 'post_care', 'contract', 'other', 'clinical_record']),
  status: z.enum(['issued', 'partially_signed', 'signed']),
  /** Waiting for the patient's signature (and the platform seal is available to sign it). */
  awaitingSignature: z.boolean(),
  patientSignedAt: zIso().nullable(),
  issuedAt: zIso(),
  pageCount: z.number().int(),
  /** Until when the link the clinic sent works (null: none pending). */
  linkExpiresAt: zIso().nullable(),
});

export const portalDocuments = defineAction({
  ...base,
  id: 'portal.documents.list',
  method: 'GET',
  path: '/portal/documents',
  summary: S('Meus documentos (todas as clínicas)', 'My documents (every clinic)', 'Mis documentos (todas las clínicas)'),
  audit: 'read',
  input: z.object({ patientId: zId().optional(), awaiting: z.enum(['true', 'false']).optional(), ...zPageInput }),
  output: z.object({ items: z.array(zPortalDocument), nextCursor: z.string().nullable(), awaitingCount: z.number().int() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const sealOk = sealUnavailableReason() === null;
    const lists: z.input<typeof zPortalDocument>[][] = [];
    let awaitingCount = 0;
    for (const patientId of recordsOf(ctx, input.patientId)) {
      const rec = await enterRecord(ctx, patientId);
      const awaitingSql = sql`(${documents.requiresPatientSignature} and ${documents.patientSignedAt} is null)`;
      const rows = await ctx.tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.patientId, patientId),
            isNull(documents.deletedAt),
            input.awaiting === 'true' ? awaitingSql : input.awaiting === 'false' ? sql`not ${awaitingSql}` : undefined,
            cursor ? sql`(${documents.issuedAt}, ${documents.id}) < (${cursor[0] as string}::timestamptz, ${cursor[1] as string}::uuid)` : undefined,
          ),
        )
        .orderBy(desc(documents.issuedAt), desc(documents.id))
        .limit(limit + 1);
      const [{ n } = { n: 0 }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(documents).where(and(eq(documents.patientId, patientId), isNull(documents.deletedAt), awaitingSql));
      awaitingCount += n;
      const pending = rows.length
        ? await ctx.tx
            .select({ documentId: documentSigningRequests.documentId, expiresAt: documentSigningRequests.expiresAt })
            .from(documentSigningRequests)
            .where(and(inArray(documentSigningRequests.documentId, rows.map((r) => r.id)), eq(documentSigningRequests.status, 'pending'), isNull(documentSigningRequests.deletedAt), sql`${documentSigningRequests.expiresAt} > ${ctx.services.now()}`))
        : [];
      const until = new Map(pending.map((p) => [p.documentId, p.expiresAt]));
      lists.push(
        rows.map((d) => ({
          id: d.id,
          patientId: d.patientId,
          clinicName: rec.clinicName,
          title: d.title,
          kind: d.kind,
          status: d.status,
          awaitingSignature: patientBlock(d) === null && sealOk,
          patientSignedAt: isoOrNull(d.patientSignedAt),
          issuedAt: iso(d.issuedAt),
          pageCount: d.pageCount,
          linkExpiresAt: isoOrNull(until.get(d.id) ?? null),
        })),
      );
    }
    const page = mergePages(lists, (d) => [new Date(d.issuedAt), d.id], limit);
    return { ...page, awaitingCount };
  },
});

export const portalDocumentDownload = defineAction({
  ...base,
  id: 'portal.documents.download',
  method: 'POST',
  path: '/portal/patients/{patientId}/documents/{documentId}/download',
  summary: S('Baixar meu documento (PDF)', 'Download my document (PDF)', 'Descargar mi documento (PDF)'),
  audit: 'read',
  successStatus: 200,
  input: z.object({ patientId: zId(), documentId: zId() }),
  output: z.object({ url: z.string(), expiresAt: zIso(), fileName: z.string(), signed: z.boolean() }),
  handler: async (ctx, input) => {
    const rec = await enterRecord(ctx, input.patientId);
    const d = await loadDocument({ tx: ctx.tx, tenant: { orgId: rec.orgId, clinicId: null } }, input.documentId);
    if (d.patientId !== rec.patientId) throw new AppError('not_found', { details: { resource: 'document' } });
    const link = signFileUrl(ctx.services.config.secretKey, d.currentObjectId, 'original', ctx.services.now());
    await ctx.audit({ action: 'portal.documents.download', targetType: 'document', targetId: d.id, metadata: { patientId: d.patientId, sha256: d.currentSha256 } });
    const base = d.title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'documento';
    const signed = d.patientSignedAt !== null || d.professionalSignedAt !== null;
    return { url: link.url, expiresAt: iso(link.expiresAt), fileName: `${base}-${d.id.slice(0, 8)}${signed ? '-assinado' : ''}.pdf`, signed };
  },
});

export const portalDocumentSign = defineAction({
  ...base,
  id: 'portal.documents.sign_start',
  method: 'POST',
  path: '/portal/patients/{patientId}/documents/{documentId}/sign',
  summary: S('Assinar um documento pelo portal (abre o pedido de assinatura)', 'Sign a document in the portal (opens the signing request)', 'Firmar un documento en el portal (abre la solicitud de firma)'),
  audit: 'mutation',
  successStatus: 201,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ patientId: zId(), documentId: zId() }),
  output: z.object({ token: z.string(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const rec = await enterRecord(ctx, input.patientId);
    const d = await loadDocument({ tx: ctx.tx, tenant: { orgId: rec.orgId, clinicId: null } }, input.documentId, { lock: true });
    if (d.patientId !== rec.patientId) throw new AppError('not_found', { details: { resource: 'document' } });
    const r = await openSigningRequest(ctx, d, { channel: 'portal', deliveryChannel: 'portal', sentBy: null, expiresAt: new Date(ctx.services.now().getTime() + PORTAL_SIGNING_TTL_MS) });
    await ctx.audit({ action: 'portal.documents.sign_start', targetType: 'document', targetId: d.id, metadata: { patientId: d.patientId, signingRequestId: r.id } });
    return { token: r.token, expiresAt: iso(r.expiresAt) };
  },
});

export const patientDocumentActions = [portalDocuments, portalDocumentDownload, portalDocumentSign];
