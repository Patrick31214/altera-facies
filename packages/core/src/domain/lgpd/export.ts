import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { BRAND_NAME } from '@af/config/brand';
import { lgpdExports, lgpdRequests, newId, patients, portalContacts, withContext } from '@af/db';
import { defineAction } from '../../actions/define';
import { auditDetached } from '../../actions/executor';
import type { ActionContext, Services } from '../../actions/types';
import { AppError } from '../../errors';
import { writeZip } from '../../face3d/zip';
import { L, type Locale } from '../../i18n/index';
import { newObjectKey, openObjectKey, openStream, sealBuffer } from '../../platform/envelope';
import { verifyFileUrl } from '../../platform/signed-urls';
import { openText } from '../clinical/crypto';
import { unitScope } from '../clinical/shared';
import { codeMatches, contactHint, generateCode, hashCode } from '../portal/policy';
import { requirePatient } from '../portal/sessions';
import { deliverCode, fill } from '../portal/store';
import { S, iso, zId, zIso } from '../shared';
import { collectPatientData, summaryHtml } from './data';
import { LGPD_PERMS as PERM } from './permissions';
import { LGPD_POLICY, exportExpiry, exportFileName } from './policy';
import { ownRequest, portalPatient, loadRequest, requireOnRequest } from './requests';
import { DOWNLOAD_VARIANT, exportDownloadUrl, notifyPatient, notifyStaff, settingsOf, type ExportRow } from './store';

/**
 * The patient's data export (LGPD art. 18, II and V): a ZIP with `dados.json` (everything,
 * machine-readable), `resumo.html` (readable) and the photos the clinic already shows the patient.
 * It is built by a job, envelope-encrypted at rest (its own data key, AES-256-GCM) in object
 * storage, downloadable only through a short-lived signed address issued after a fresh check
 * (the patient: a one-time code sent to their sign-in contact; staff: a recent second factor),
 * and its file is purged when it expires (the request record stays). Nothing here spends money
 * except a WhatsApp code, which goes through the spend guard.
 */
export const EXPORT_BUILD_JOB = 'lgpd.export_build';
const STORAGE_PREFIX = 'lgpd-exports';
const BLOB_VARIANT = 'export';

const objectKeyOf = (orgId: string, exportId: string) => `${STORAGE_PREFIX}/${orgId}/${exportId}.zip.enc`;

/** Builds one export. Idempotent: a ready or purged export is left alone. */
export async function buildExport(services: Services, exportId: string): Promise<{ status: ExportRow['status'] }> {
  const claimed = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [e] = await tx.select().from(lgpdExports).where(eq(lgpdExports.id, exportId)).for('update');
    if (!e || e.deletedAt || (e.status !== 'queued' && e.status !== 'building' && e.status !== 'failed')) return null;
    if (e.attempts >= LGPD_POLICY.maxExportAttempts) return null;
    const [r] = await tx.update(lgpdExports).set({ status: 'building', attempts: e.attempts + 1 }).where(eq(lgpdExports.id, e.id)).returning();
    return r!;
  });
  if (!claimed) {
    const [e] = await withContext(services.db, { scope: 'system' }, (tx) => tx.select({ status: lgpdExports.status }).from(lgpdExports).where(eq(lgpdExports.id, exportId)));
    return { status: e?.status ?? 'failed' };
  }
  try {
    const built = await withContext(services.db, { scope: 'system' }, async (tx) => {
      const [p] = await tx.select({ locale: patients.preferredLocale, recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, claimed.patientId));
      const data = await collectPatientData(tx, services, claimed.patientId, claimed.organizationId);
      const settings = await settingsOf(tx, claimed.organizationId);
      return { data, locale: p?.locale ?? 'pt-BR', recordNumber: p?.recordNumber ?? 0, ttlDays: settings.exportTtlDays };
    });
    const files = [
      { name: 'dados.json', data: Buffer.from(JSON.stringify(built.data.json, null, 2), 'utf8') },
      { name: 'resumo.html', data: Buffer.from(summaryHtml(built.data, built.locale), 'utf8') },
      ...built.data.photos,
    ];
    const zip = Buffer.from(writeZip(files));
    const key = newObjectKey(services.crypto, claimed.id);
    const sealed = sealBuffer(key.dek, claimed.id, BLOB_VARIANT, zip);
    const objectKey = objectKeyOf(claimed.organizationId, claimed.id);
    await services.storage.put(objectKey, sealed.ciphertext, { contentType: 'application/octet-stream' });
    const after: (() => Promise<void>)[] = [];
    await withContext(services.db, { scope: 'system' }, async (tx) => {
      const now = services.now();
      await tx
        .update(lgpdExports)
        .set({ status: 'ready', objectKey, dekCiphertext: key.dekCiphertext, iv: sealed.iv, authTag: sealed.authTag, byteSize: zip.length, sha256: createHash('sha256').update(zip).digest('hex'), fileCount: files.length, contents: built.data.counts, readyAt: now, expiresAt: exportExpiry(now, built.ttlDays), failure: null })
        .where(eq(lgpdExports.id, claimed.id));
      const [r] = await tx.update(lgpdRequests).set({ status: 'completed', decidedAt: now }).where(eq(lgpdRequests.id, claimed.requestId)).returning();
      const c = { tx, services, afterCommit: (fn: () => Promise<void>) => after.push(fn) };
      if (r!.source === 'portal') await notifyPatient(c, r!, 'export_ready');
      else if (r!.requestedByUser)
        await notifyStaff(c, r!, [r!.requestedByUser], { title: L('A cópia dos dados do paciente está pronta', 'The patient’s data copy is ready', 'La copia de los datos del paciente está lista'), source: 'lgpd_export_ready' });
    });
    for (const fn of after) await fn().catch(() => undefined);
    await auditDetached(services, { action: 'lgpd.export.built', outcome: 'success', actorType: 'system', organizationId: claimed.organizationId, targetType: 'lgpd_export', targetId: claimed.id, metadata: { requestId: claimed.requestId, files: files.length, bytes: zip.length } });
    return { status: 'ready' };
  } catch (error) {
    const final = claimed.attempts >= LGPD_POLICY.maxExportAttempts;
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    await withContext(services.db, { scope: 'system' }, (tx) => tx.update(lgpdExports).set({ status: final ? 'failed' : 'queued', failure: message }).where(eq(lgpdExports.id, claimed.id)));
    if (final) {
      await auditDetached(services, { action: 'lgpd.export.built', outcome: 'failure', actorType: 'system', organizationId: claimed.organizationId, targetType: 'lgpd_export', targetId: claimed.id, metadata: { requestId: claimed.requestId, error: message } });
      return { status: 'failed' };
    }
    throw error;
  }
}

/** The export, if it can be downloaded now (ready, not expired, file not purged). */
function assertDownloadable(e: ExportRow | undefined, now: Date): ExportRow {
  if (!e || e.deletedAt) throw new AppError('not_found', { details: { resource: 'lgpd_export' } });
  if (e.status === 'expired' || e.purgedAt || (e.expiresAt && e.expiresAt <= now)) throw new AppError('link_expired', { details: { reason: 'export_expired' } });
  if (e.status !== 'ready') throw new AppError('file_not_ready', { details: { status: e.status } });
  return e;
}

async function readyExport(ctx: Pick<ActionContext, 'tx' | 'services'>, requestId: string): Promise<ExportRow> {
  const [e] = await ctx.tx.select().from(lgpdExports).where(eq(lgpdExports.requestId, requestId));
  return assertDownloadable(e, ctx.services.now());
}

const zDownload = z.object({ url: z.string(), expiresAt: zIso(), fileName: z.string(), byteSize: z.number().int() });

async function downloadOut(ctx: ActionContext, e: ExportRow) {
  const [p] = await ctx.tx.select({ recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, e.patientId));
  return { ...exportDownloadUrl(ctx.services, e.id), fileName: exportFileName(p?.recordNumber ?? 0, e.readyAt!), byteSize: e.byteSize ?? 0 };
}

// ── Staff download (sensitive: a recent second factor) ───────────────────────────────
export const staffDownloadExport = defineAction({
  tags: ['lgpd'],
  auth: 'session',
  tenant: 'organization',
  scope: unitScope,
  id: 'lgpd.exports.download',
  method: 'POST',
  path: '/lgpd/requests/{requestId}/export/download',
  summary: S('Baixar a cópia dos dados do paciente', 'Download the patient’s data copy', 'Descargar la copia de los datos del paciente'),
  permission: PERM.EXPORT_DOWNLOAD,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ requestId: zId() }),
  output: zDownload,
  handler: async (ctx, input) => {
    const r = await loadRequest(ctx, input.requestId);
    requireOnRequest(ctx, PERM.EXPORT_DOWNLOAD, r);
    const e = await readyExport(ctx, r.id);
    await ctx.audit({ action: 'lgpd.exports.download', targetType: 'lgpd_export', targetId: e.id, metadata: { requestId: r.id, patientId: r.patientId } });
    return downloadOut(ctx, e);
  },
});

// ── Patient download (a one-time code to the sign-in contact first) ──────────────────
const CODE_SUBJECT = L('Código para baixar seus dados · {brand}', 'Code to download your data · {brand}', 'Código para descargar tus datos · {brand}');
const CODE_BODY = L(
  'Seu código para baixar a cópia dos seus dados é {code}.\n\nEle vale por {minutes} minutos e só pode ser usado uma vez. Se não foi você que pediu, entre no portal e encerre as outras sessões.',
  'Your code to download the copy of your data is {code}.\n\nIt is valid for {minutes} minutes and can be used only once. If you did not ask for it, sign in to the portal and end your other sessions.',
  'Tu código para descargar la copia de tus datos es {code}.\n\nEs válido por {minutes} minutos y solo se puede usar una vez. Si no lo pediste, entra al portal y cierra las otras sesiones.',
);
const challengeKey = (id: string) => `lgpd-export-code:${id}`;

export const portalExportCode = defineAction({
  tags: ['portal', 'lgpd'],
  auth: 'patient',
  tenant: 'none',
  permission: PERM.PORTAL,
  ai: 'never',
  id: 'lgpd.portal.exports.request_code',
  method: 'POST',
  path: '/portal/patients/{patientId}/privacy/requests/{requestId}/export/code',
  summary: S('Receber o código para baixar meus dados', 'Get the code to download my data', 'Recibir el código para descargar mis datos'),
  audit: 'mutation',
  successStatus: 200,
  rateLimit: { max: 5, windowSeconds: 900, by: 'ip' },
  input: z.object({ patientId: zId(), requestId: zId() }),
  output: z.object({ challengeId: zId(), channel: z.enum(['email', 'whatsapp']), hint: z.string(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const { p } = await portalPatient(ctx, input.patientId);
    const r = await ownRequest(ctx, p.id, input.requestId);
    const e = await readyExport(ctx, r.id);
    const contacts = await ctx.tx.select().from(portalContacts).where(and(eq(portalContacts.accountId, principal.accountId), isNull(portalContacts.deletedAt))).orderBy(sql`${portalContacts.lastUsedAt} desc nulls last`, portalContacts.createdAt);
    // E-mail first (free); WhatsApp when the account has only a phone.
    const contact = contacts.find((c) => c.kind === 'email') ?? contacts[0];
    if (!contact) throw new AppError('invalid_state', { details: { reason: 'no_contact' } });
    const to = await openText(ctx.services.crypto, 'portal_contacts', 'value', contact.id, contact.valueCiphertext);
    const challengeId = newId();
    const code = generateCode(LGPD_POLICY.downloadCode.digits);
    const ttl = LGPD_POLICY.downloadCode.ttlSeconds;
    await ctx.services.challenges.put(challengeKey(challengeId), JSON.stringify({ h: hashCode(ctx.services.config.secretKey, challengeId, code).toString('hex'), e: e.id, a: principal.accountId }), ttl);
    const locale: Locale = principal.locale;
    if (contact.kind === 'email') {
      ctx.afterCommit(() => ctx.services.mailer.send({ to, subject: fill(CODE_SUBJECT, locale, { brand: BRAND_NAME }), text: fill(CODE_BODY, locale, { code, minutes: Math.round(ttl / 60) }), kind: 'security_notice' }));
    } else {
      await deliverCode(ctx, { channel: 'whatsapp', to, code, locale, orgId: p.organizationId, challengeId });
    }
    await ctx.audit({ action: 'lgpd.portal.exports.request_code', organizationId: p.organizationId, targetType: 'lgpd_export', targetId: e.id, metadata: { channel: contact.kind === 'email' ? 'email' : 'whatsapp' } });
    return { challengeId, channel: contact.kind === 'email' ? ('email' as const) : ('whatsapp' as const), hint: contactHint(contact.kind, to), expiresAt: iso(new Date(ctx.services.now().getTime() + ttl * 1000)) };
  },
});

export const portalDownloadExport = defineAction({
  tags: ['portal', 'lgpd'],
  auth: 'patient',
  tenant: 'none',
  permission: PERM.PORTAL,
  ai: 'never',
  id: 'lgpd.portal.exports.download',
  method: 'POST',
  path: '/portal/patients/{patientId}/privacy/requests/{requestId}/export/download',
  summary: S('Baixar a cópia dos meus dados', 'Download the copy of my data', 'Descargar la copia de mis datos'),
  audit: 'mutation',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 900, by: 'ip' },
  input: z.object({ patientId: zId(), requestId: zId(), challengeId: zId(), code: z.string().trim().min(4).max(12) }),
  output: zDownload,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const { p } = await portalPatient(ctx, input.patientId);
    const r = await ownRequest(ctx, p.id, input.requestId);
    const e = await readyExport(ctx, r.id);
    // Single use: a wrong code spends the challenge (a new code must be asked for).
    const raw = await ctx.services.challenges.take(challengeKey(input.challengeId));
    const stored = raw ? (JSON.parse(raw) as { h: string; e: string; a: string }) : null;
    if (!stored || stored.e !== e.id || stored.a !== principal.accountId || !codeMatches(ctx.services.config.secretKey, input.challengeId, input.code, Buffer.from(stored.h, 'hex'))) {
      await auditDetached(ctx.services, { action: 'lgpd.portal.exports.download', outcome: 'denied', actorType: 'patient', organizationId: p.organizationId, targetType: 'lgpd_export', targetId: e.id, metadata: { reason: 'code' }, ip: ctx.request.ip, userAgent: ctx.request.userAgent, requestId: ctx.request.requestId });
      throw new AppError('otp_invalid');
    }
    await ctx.audit({ action: 'lgpd.portal.exports.download', organizationId: p.organizationId, targetType: 'lgpd_export', targetId: e.id, metadata: { requestId: r.id } });
    return downloadOut(ctx, e);
  },
});

// ── The download itself (API route, signed address) ──────────────────────────────────
export interface ExportDownload {
  readonly fileName: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly stream: Readable;
}

/**
 * Verifies the signed address and opens the decrypted ZIP as a stream (the tag is checked at the
 * end, so a tampered file fails before its tail is released). Every download is counted and audited.
 */
export async function openExportDownload(services: Services, exportId: string, q: { v?: string; exp?: string; sig?: string }, meta: { ip: string | null; userAgent: string | null; requestId: string }): Promise<ExportDownload> {
  if (!/^[0-9a-f-]{36}$/.test(exportId) || q.v !== DOWNLOAD_VARIANT) throw new AppError('not_found');
  const verdict = verifyFileUrl(services.config.secretKey, exportId, DOWNLOAD_VARIANT, Number(q.exp), q.sig ?? '', services.now());
  if (verdict === 'expired') throw new AppError('link_expired');
  if (verdict !== 'ok') throw new AppError('not_found');
  const row = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [found] = await tx.select().from(lgpdExports).where(eq(lgpdExports.id, exportId)).for('update');
    const e = assertDownloadable(found, services.now());
    const [p] = await tx.select({ recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, e.patientId));
    await tx.update(lgpdExports).set({ downloads: sql`${lgpdExports.downloads} + 1`, lastDownloadedAt: services.now() }).where(eq(lgpdExports.id, e.id));
    return { e, recordNumber: p?.recordNumber ?? 0 };
  });
  const { e } = row;
  await auditDetached(services, { action: 'lgpd.export.downloaded', outcome: 'success', actorType: 'system', organizationId: e.organizationId, targetType: 'lgpd_export', targetId: e.id, metadata: { requestId: e.requestId }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
  const dek = await openObjectKey(services.crypto, e.id, e.dekCiphertext!);
  const source = await services.storage.get(e.objectKey!);
  return { fileName: exportFileName(row.recordNumber, e.readyAt!), byteSize: e.byteSize ?? 0, sha256: e.sha256 ?? '', stream: openStream(source, dek, e.id, BLOB_VARIANT, e.iv!, e.authTag!) };
}

/** Purges the files of exports past their expiry (the request record stays). Run by the maintenance job. */
export async function purgeExpiredExports(services: Services): Promise<number> {
  const now = services.now();
  const due = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: lgpdExports.id, objectKey: lgpdExports.objectKey, organizationId: lgpdExports.organizationId })
      .from(lgpdExports)
      .where(and(eq(lgpdExports.status, 'ready'), isNull(lgpdExports.purgedAt), sql`${lgpdExports.expiresAt} <= ${now}`))
      .limit(500),
  );
  for (const e of due) {
    if (e.objectKey) await services.storage.deleteTransient(e.objectKey);
    // The data key is a secret: it is erased with the file (law 3 allows it for secrets).
    await withContext(services.db, { scope: 'system' }, (tx) => tx.update(lgpdExports).set({ status: 'expired', purgedAt: now, dekCiphertext: null, iv: null, authTag: null }).where(eq(lgpdExports.id, e.id)));
    await auditDetached(services, { action: 'lgpd.export.purged', outcome: 'success', actorType: 'system', organizationId: e.organizationId, targetType: 'lgpd_export', targetId: e.id });
  }
  return due.length;
}

/** Exports waiting too long (a lost job) are queued again; their attempts are limited. */
export async function requeueStalledExports(services: Services): Promise<number> {
  const stale = new Date(services.now().getTime() - 15 * 60_000);
  const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: lgpdExports.id })
      .from(lgpdExports)
      .where(and(sql`${lgpdExports.status} in ('queued', 'building')`, sql`${lgpdExports.updatedAt} < ${stale}`, sql`${lgpdExports.attempts} < ${LGPD_POLICY.maxExportAttempts}`, isNull(lgpdExports.deletedAt)))
      .limit(100),
  );
  for (const r of rows) await services.jobs.enqueue(EXPORT_BUILD_JOB, { exportId: r.id });
  return rows.length;
}

export const exportActions = [staffDownloadExport, portalExportCode, portalDownloadExport];
