import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { lgpdExports, type lgpdRequests, lgpdSettings, patients, users, type Tx } from '@af/db';
import type { ActionContext, Services } from '../../actions/types';
import { L } from '../../i18n/index';
import { defineNotificationCategory, notify } from '../../platform/notifications';
import { patientNotifier } from '../../platform/patient-notifier';
import { signFileUrl } from '../../platform/signed-urls';
import { openText } from '../clinical/crypto';
import { holders } from '../messaging/store';
import { iso, isoOrNull, zId, zIso } from '../shared';
import { LGPD_PERMS } from './permissions';
import { LGPD_KINDS, LGPD_LEGAL_BASES, LGPD_POLICY, LGPD_SECTIONS, deadlineState } from './policy';

/** Shared pieces of the LGPD module: settings, request views, notifications, download links. */
export type RequestRow = typeof lgpdRequests.$inferSelect;
export type ExportRow = typeof lgpdExports.$inferSelect;

// ── Notifications ────────────────────────────────────────────────────────────────────
export const LGPD_REQUEST_CATEGORY = defineNotificationCategory({
  key: 'lgpd.request',
  label: L('Pedidos de privacidade (LGPD)', 'Privacy requests (LGPD)', 'Solicitudes de privacidad (LGPD)'),
  description: L(
    'Quando um paciente pede a correção, a exclusão ou a cópia dos dados, ou um pedido é atribuído a você.',
    'When a patient asks to correct, delete or copy their data, or a request is assigned to you.',
    'Cuando un paciente pide corregir, eliminar o copiar sus datos, o se te asigna una solicitud.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  pushPrivacy: 'generic',
});

export const LGPD_DEADLINE_CATEGORY = defineNotificationCategory({
  key: 'lgpd.deadline',
  label: L('Prazos de pedidos de privacidade', 'Privacy request deadlines', 'Plazos de solicitudes de privacidad'),
  description: L(
    'Lembretes antes do prazo legal de resposta e avisos de pedidos atrasados.',
    'Reminders before the legal answer deadline and notices of late requests.',
    'Recordatorios antes del plazo legal de respuesta y avisos de solicitudes atrasadas.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  // A legal deadline: the in-app notice cannot be switched off.
  required: true,
  pushPrivacy: 'generic',
});

/** The staff page of one request (law 13: straight to it). */
export const requestLink = (id: string) => `/privacidade/pedidos/${id}`;
/** The patient's page of one request in the portal. */
export const portalRequestLink = (id: string) => `/privacidade?pedido=${id}`;

type NotifyCtx = Pick<ActionContext, 'tx' | 'afterCommit'> & { services: Services };

/** People who decide requests for this unit (unit and organization holders). */
export const deciders = (services: Services, orgId: string, clinicId: string | null, orgWide = false) => holders(services, LGPD_PERMS.REQUEST_DECIDE, orgId, clinicId, { orgWide });

export const KIND_TEXT = {
  export: L('cópia dos dados', 'data copy', 'copia de los datos'),
  correction: L('correção de dados', 'data correction', 'corrección de datos'),
  deletion: L('exclusão de dados', 'data deletion', 'eliminación de datos'),
} as const;

export async function notifyStaff(ctx: NotifyCtx, r: RequestRow, userIds: readonly string[], v: { title: ReturnType<typeof L>; body?: ReturnType<typeof L>; category?: string; priority?: 'normal' | 'high' | 'urgent'; source: string; params?: Record<string, string | number> }) {
  if (!userIds.length) return;
  await notify(ctx, {
    userIds,
    category: v.category ?? LGPD_REQUEST_CATEGORY.key,
    orgId: r.organizationId,
    clinicId: r.clinicId,
    title: v.title,
    body: v.body ?? null,
    params: v.params ?? {},
    link: requestLink(r.id),
    priority: v.priority ?? 'normal',
    source: { type: v.source, id: r.id },
  });
}

/** Tells the patient (portal "Privacidade e seus dados") that their request moved. */
export async function notifyPatient(ctx: NotifyCtx, r: RequestRow, event: string) {
  await patientNotifier()?.notify(ctx, { orgId: r.organizationId, clinicId: r.clinicId, patientId: r.patientId, purpose: 'privacy', link: portalRequestLink(r.id), source: { type: `lgpd_request_${event}`, id: r.id } });
}

// ── Settings ─────────────────────────────────────────────────────────────────────────
export const zSettings = z.object({
  dpoName: z.string().nullable(),
  dpoEmail: z.string().nullable(),
  dpoPhone: z.string().nullable(),
  dpoNotes: z.string().nullable(),
  privacyPolicyUrl: z.string().nullable(),
  responseDays: z.number().int(),
  exportTtlDays: z.number().int(),
});
export type LgpdSettings = z.infer<typeof zSettings>;

export async function settingsOf(tx: Tx, orgId: string): Promise<LgpdSettings> {
  const [s] = await tx.select().from(lgpdSettings).where(and(eq(lgpdSettings.organizationId, orgId), isNull(lgpdSettings.deletedAt)));
  if (!s) return { dpoName: null, dpoEmail: null, dpoPhone: null, dpoNotes: null, privacyPolicyUrl: null, ...LGPD_POLICY.defaults };
  return { dpoName: s.dpoName, dpoEmail: s.dpoEmail, dpoPhone: s.dpoPhone, dpoNotes: s.dpoNotes, privacyPolicyUrl: s.privacyPolicyUrl, responseDays: s.responseDays, exportTtlDays: s.exportTtlDays };
}

// ── Request views ────────────────────────────────────────────────────────────────────
export const zExport = z.object({
  status: z.enum(['queued', 'building', 'ready', 'failed', 'expired']),
  readyAt: zIso().nullable(),
  expiresAt: zIso().nullable(),
  byteSize: z.number().int().nullable(),
  fileCount: z.number().int().nullable(),
  contents: z.record(z.string(), z.number()),
  downloads: z.number().int(),
  lastDownloadedAt: zIso().nullable(),
});

export const zRequest = z.object({
  id: zId(),
  kind: z.enum(LGPD_KINDS),
  status: z.enum(['open', 'in_review', 'completed', 'rejected', 'cancelled']),
  deadline: z.enum(['done', 'on_time', 'due_soon', 'overdue']),
  source: z.enum(['portal', 'staff']),
  section: z.enum(LGPD_SECTIONS).nullable(),
  details: z.string().nullable(),
  hasAttachment: z.boolean(),
  dueAt: zIso(),
  createdAt: zIso(),
  assignedTo: z.object({ id: zId(), name: z.string() }).nullable(),
  decidedAt: zIso().nullable(),
  decision: z.string().nullable(),
  legalBasis: z.enum(LGPD_LEGAL_BASES).nullable(),
  appliedFields: z.array(z.string()),
  export: zExport.nullable(),
});

export const zStaffRequest = zRequest.extend({
  patient: z.object({ id: zId(), name: z.string(), recordNumber: z.number().int(), archived: z.boolean() }),
  clinicId: zId().nullable(),
  requestedBy: z.string().nullable(),
  staffReason: z.string().nullable(),
  escalationLevel: z.number().int(),
});

const exportOut = (e: ExportRow | undefined) =>
  e
    ? {
        status: e.status,
        readyAt: isoOrNull(e.readyAt),
        expiresAt: isoOrNull(e.expiresAt),
        byteSize: e.byteSize,
        fileCount: e.fileCount,
        contents: e.contents,
        downloads: e.downloads,
        lastDownloadedAt: isoOrNull(e.lastDownloadedAt),
      }
    : null;

export async function requestsOut(ctx: Pick<ActionContext, 'tx' | 'services'>, rows: RequestRow[]): Promise<z.input<typeof zRequest>[]> {
  if (!rows.length) return [];
  const now = ctx.services.now();
  const crypto = ctx.services.crypto;
  const assignees = [...new Set(rows.map((r) => r.assignedTo).filter((x): x is string => !!x))];
  const [people, exports] = await Promise.all([
    assignees.length ? ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, assignees)) : Promise.resolve([]),
    ctx.tx.select().from(lgpdExports).where(inArray(lgpdExports.requestId, rows.map((r) => r.id))),
  ]);
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      deadline: deadlineState(r.status, r.dueAt, now),
      source: r.source,
      section: r.section,
      details: r.detailsCiphertext ? await openText(crypto, 'lgpd_requests', 'details', r.id, r.detailsCiphertext) : null,
      hasAttachment: !!r.attachmentObjectId,
      dueAt: iso(r.dueAt),
      createdAt: iso(r.createdAt),
      assignedTo: r.assignedTo ? { id: r.assignedTo, name: people.find((p) => p.id === r.assignedTo)?.name ?? '' } : null,
      decidedAt: isoOrNull(r.decidedAt),
      decision: r.decisionCiphertext ? await openText(crypto, 'lgpd_requests', 'decision', r.id, r.decisionCiphertext) : null,
      legalBasis: r.legalBasis,
      appliedFields: r.appliedFields,
      export: exportOut(exports.find((e) => e.requestId === r.id)),
    })),
  );
}

export async function staffRequestsOut(ctx: Pick<ActionContext, 'tx' | 'services'>, rows: RequestRow[], patientName: (p: typeof patients.$inferSelect) => Promise<string>) {
  const base = await requestsOut(ctx, rows);
  const patientIds = [...new Set(rows.map((r) => r.patientId))];
  const requesters = [...new Set(rows.map((r) => r.requestedByUser).filter((x): x is string => !!x))];
  const [pts, people] = await Promise.all([
    patientIds.length ? ctx.tx.select().from(patients).where(inArray(patients.id, patientIds)) : Promise.resolve([]),
    requesters.length ? ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, requesters)) : Promise.resolve([]),
  ]);
  const nameOf = new Map(await Promise.all(pts.map(async (p) => [p.id, await patientName(p)] as const)));
  return rows.map((r, i) => {
    const p = pts.find((x) => x.id === r.patientId)!;
    return {
      ...base[i]!,
      patient: { id: p.id, name: nameOf.get(p.id) ?? '', recordNumber: p.recordNumber, archived: !!p.deletedAt },
      clinicId: r.clinicId,
      requestedBy: r.requestedByUser ? (people.find((x) => x.id === r.requestedByUser)?.name ?? null) : null,
      staffReason: r.staffReason,
      escalationLevel: r.escalationLevel,
    };
  });
}

// ── Download addresses ───────────────────────────────────────────────────────────────
const DOWNLOAD_VARIANT = 'lgpd-export';

/** A short-lived signed address of the export file (`/v1/lgpd/exports/<id>/download?…`). */
export function exportDownloadUrl(services: Services, exportId: string) {
  const signed = signFileUrl(services.config.secretKey, exportId, DOWNLOAD_VARIANT, services.now(), LGPD_POLICY.downloadUrlSeconds);
  const query = signed.url.slice(signed.url.indexOf('?'));
  return { url: `/v1/lgpd/exports/${exportId}/download${query}`, expiresAt: iso(signed.expiresAt) };
}
export { DOWNLOAD_VARIANT };
