import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { emergencyProtocols, emergencyProtocolVersions, newId, type EmergencyStep } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { notify } from '../../platform/notifications';
import { clinicChannel } from '../../platform/realtime';
import { iso, isoOrNull, requireActor, S, zId, zIso, zLocale, zReason } from '../shared';
import { orgOf } from '../clinical/shared';
import { PROTOCOL_REVIEW_CATEGORY } from './messages';
import { displayNames, holdersAt } from './people';
import { normaliseSteps, pathClinicScope, requireClinic, stepsOut, TAGS, tenantClinicScope, versionHash, zStepOut, zStepsInput } from './shared';
import { materialiseSteps, PROTOCOL_TEMPLATES, templateByKey, TEMPLATE_PACK_VERSION } from './templates';

/**
 * Emergency protocols, versioned. A clinic installs the default pack (or writes its own) as drafts; a
 * version is usable in Emergency Assist only after the clinic's medical lead approved exactly that
 * content (its SHA-256 is checked at approval). An approved version never changes (database trigger):
 * edits create the next version, and approving it supersedes the previous one.
 */
type ProtocolRow = typeof emergencyProtocols.$inferSelect;
type VersionRow = typeof emergencyProtocolVersions.$inferSelect;

/** The iPhone app's `EmergencyProtocol` (approved version), with the web's extras. */
export const zAppProtocol = z.object({
  id: zId(),
  title: z.string(),
  version: z.string(),
  approvedBy: z.string().nullable(),
  updatedAt: zIso(),
  steps: z.array(zStepOut),
  versionId: zId(),
  summary: z.string().nullable(),
  references: z.string().nullable(),
  templateKey: z.string().nullable(),
  contentHash: z.string(),
});

const zVersion = z.object({
  id: zId(),
  number: z.number().int(),
  status: z.enum(['draft', 'approved', 'superseded', 'discarded']),
  title: z.string(),
  summary: z.string().nullable(),
  locale: zLocale(),
  steps: z.array(zStepOut),
  references: z.string().nullable(),
  contentHash: z.string(),
  templateKey: z.string().nullable(),
  templateVersion: z.number().int().nullable(),
  approvedAt: zIso().nullable(),
  approvedBy: zId().nullable(),
  approvedByName: z.string().nullable(),
  approvalNote: z.string().nullable(),
  createdAt: zIso(),
  createdBy: zId().nullable(),
  createdByName: z.string().nullable(),
});

const zVersionSummary = zVersion.pick({ id: true, number: true, status: true, title: true, approvedAt: true, approvedByName: true, createdAt: true });

const zProtocolSummary = z.object({
  id: zId(),
  clinicId: zId(),
  templateKey: z.string().nullable(),
  position: z.number().int(),
  title: z.string(),
  approved: zVersionSummary.nullable(),
  latest: zVersionSummary,
  /** The latest version is a draft waiting for the medical lead. */
  needsApproval: z.boolean(),
  archived: z.boolean(),
});

const zProtocolDetail = zProtocolSummary.extend({ versions: z.array(zVersion) });

async function versionsOut(ctx: ActionContext, rows: VersionRow[]) {
  const names = await displayNames(ctx.tx, rows.flatMap((v) => [v.approvedBy, v.createdBy]));
  return rows.map((v) => ({
    id: v.id,
    number: v.number,
    status: v.status,
    title: v.title,
    summary: v.summary,
    locale: v.locale,
    steps: stepsOut(v.steps),
    references: v.referencesText,
    contentHash: v.contentHash,
    templateKey: v.templateKey,
    templateVersion: v.templateVersion,
    approvedAt: isoOrNull(v.approvedAt),
    approvedBy: v.approvedBy,
    approvedByName: v.approvedBy ? (names.get(v.approvedBy) ?? null) : null,
    approvalNote: v.approvalNote,
    createdAt: iso(v.createdAt),
    createdBy: v.createdBy,
    createdByName: v.createdBy ? (names.get(v.createdBy) ?? null) : null,
  }));
}

async function summariesOut(ctx: ActionContext, protocols: ProtocolRow[]) {
  const ids = [...new Set(protocols.flatMap((p) => [p.approvedVersionId, p.latestVersionId]).filter((x): x is string => !!x))];
  const versions = ids.length ? await ctx.tx.select().from(emergencyProtocolVersions).where(inArray(emergencyProtocolVersions.id, ids)) : [];
  const out = await versionsOut(ctx, versions);
  const byId = new Map(out.map((v) => [v.id, v]));
  const pick = (v: (typeof out)[number]) => ({ id: v.id, number: v.number, status: v.status, title: v.title, approvedAt: v.approvedAt, approvedByName: v.approvedByName, createdAt: v.createdAt });
  return protocols.map((p) => {
    const latest = byId.get(p.latestVersionId!)!;
    const approved = p.approvedVersionId ? byId.get(p.approvedVersionId) : undefined;
    return {
      id: p.id,
      clinicId: p.clinicId,
      templateKey: p.templateKey,
      position: p.position,
      title: (approved ?? latest).title,
      approved: approved ? pick(approved) : null,
      latest: pick(latest),
      needsApproval: latest.status === 'draft',
      archived: p.deletedAt !== null,
    };
  });
}

async function loadProtocol(ctx: ActionContext, protocolId: string, opts: { lock?: boolean; includeArchived?: boolean } = {}): Promise<ProtocolRow> {
  const q = ctx.tx
    .select()
    .from(emergencyProtocols)
    .where(and(eq(emergencyProtocols.id, protocolId), eq(emergencyProtocols.organizationId, orgOf(ctx)), eq(emergencyProtocols.clinicId, ctx.tenant.clinicId!), opts.includeArchived ? undefined : isNull(emergencyProtocols.deletedAt)));
  const [p] = opts.lock ? await q.for('update') : await q;
  if (!p) throw new AppError('not_found', { details: { resource: 'protocol' } });
  return p;
}

async function protocolDetail(ctx: ActionContext, p: ProtocolRow) {
  const [summary] = await summariesOut(ctx, [p]);
  const versions = await ctx.tx.select().from(emergencyProtocolVersions).where(eq(emergencyProtocolVersions.protocolId, p.id)).orderBy(desc(emergencyProtocolVersions.number));
  return { ...summary!, versions: await versionsOut(ctx, versions) };
}

/** Tells the people who may approve protocols in this unit that a version waits for them. */
async function askForApproval(ctx: ActionContext, p: ProtocolRow, v: { id: string; title: string; number: number }) {
  const approvers = await holdersAt(ctx.tx, p.organizationId, p.clinicId, 'emergency.protocol.approve');
  const me = requireActor(ctx).userId;
  await notify(ctx, {
    userIds: approvers.map((a) => a.id).filter((id) => id !== me),
    category: PROTOCOL_REVIEW_CATEGORY.key,
    orgId: p.organizationId,
    clinicId: p.clinicId,
    title: { 'pt-BR': 'Protocolo de emergência para aprovar: {title}', en: 'Emergency protocol to approve: {title}', es: 'Protocolo de emergencia por aprobar: {title}' },
    body: { 'pt-BR': 'Versão {n} aguarda a revisão do responsável técnico.', en: 'Version {n} waits for the medical lead’s review.', es: 'La versión {n} espera la revisión del responsable técnico.' },
    params: { title: v.title, n: v.number },
    link: `/emergencia/protocolos/${p.id}?versao=${v.id}`,
    source: { type: 'emergency_protocol_version', id: v.id },
  });
}

async function insertVersion(
  ctx: ActionContext,
  p: { id: string; organizationId: string },
  number: number,
  content: { title: string; summary: string | null; steps: EmergencyStep[]; referencesText: string | null; locale: 'pt-BR' | 'en' | 'es'; templateKey?: string | null; templateVersion?: number | null },
): Promise<VersionRow> {
  const [v] = await ctx.tx
    .insert(emergencyProtocolVersions)
    .values({
      id: newId(),
      protocolId: p.id,
      organizationId: p.organizationId,
      number,
      status: 'draft',
      title: content.title,
      summary: content.summary,
      locale: content.locale,
      steps: content.steps,
      referencesText: content.referencesText,
      templateKey: content.templateKey ?? null,
      templateVersion: content.templateVersion ?? null,
      contentHash: versionHash(content),
    })
    .returning();
  return v!;
}

function publishProtocols(ctx: ActionContext, clinicId: string, protocolId: string) {
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(orgOf(ctx), clinicId, 'emergency'), { type: 'emergency.protocols.changed', data: { protocolId } }));
}

// ── Emergency Assist (the iPhone app and the web, offline-cached) ─────────────────────
export const listApprovedProtocols = defineAction({
  id: 'emergency.protocols.list',
  method: 'GET',
  path: '/clinics/{clinicId}/emergency-protocols',
  summary: S('Protocolos de emergência aprovados da unidade', 'The unit’s approved emergency protocols', 'Protocolos de emergencia aprobados de la unidad'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'emergency.assist.use',
  scope: pathClinicScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId() }),
  output: z.array(zAppProtocol),
  handler: async (ctx, input) => {
    await requireClinic(ctx, input.clinicId);
    const rows = await ctx.tx
      .select({ p: emergencyProtocols, v: emergencyProtocolVersions })
      .from(emergencyProtocols)
      .innerJoin(emergencyProtocolVersions, eq(emergencyProtocolVersions.id, emergencyProtocols.approvedVersionId))
      .where(and(eq(emergencyProtocols.clinicId, input.clinicId), eq(emergencyProtocols.organizationId, orgOf(ctx)), isNull(emergencyProtocols.deletedAt)))
      .orderBy(asc(emergencyProtocols.position), asc(emergencyProtocols.id));
    const names = await displayNames(ctx.tx, rows.map((r) => r.v.approvedBy));
    return rows.map(({ p, v }) => ({
      id: p.id,
      title: v.title,
      version: String(v.number),
      approvedBy: v.approvedBy ? (names.get(v.approvedBy) ?? null) : null,
      updatedAt: iso(v.approvedAt ?? v.createdAt),
      steps: stepsOut(v.steps),
      versionId: v.id,
      summary: v.summary,
      references: v.referencesText,
      templateKey: p.templateKey,
      contentHash: v.contentHash,
    }));
  },
});

// ── Management (medical lead, unit manager) ────────────────────────────────────────────
export const listProtocols = defineAction({
  id: 'emergency.protocols.manage_list',
  method: 'GET',
  path: '/emergency/protocols',
  summary: S('Protocolos de emergência (versões e rascunhos)', 'Emergency protocols (versions and drafts)', 'Protocolos de emergencia (versiones y borradores)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.read',
  scope: tenantClinicScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ archived: z.enum(['true', 'false']).optional() }),
  output: z.object({ items: z.array(zProtocolSummary) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(emergencyProtocols)
      .where(and(eq(emergencyProtocols.clinicId, ctx.tenant.clinicId!), eq(emergencyProtocols.organizationId, orgOf(ctx)), input.archived === 'true' ? sql`${emergencyProtocols.deletedAt} is not null` : isNull(emergencyProtocols.deletedAt)))
      .orderBy(asc(emergencyProtocols.position), asc(emergencyProtocols.id))
      .limit(200);
    return { items: await summariesOut(ctx, rows) };
  },
});

export const getProtocol = defineAction({
  id: 'emergency.protocols.get',
  method: 'GET',
  path: '/emergency/protocols/{protocolId}',
  summary: S('Protocolo de emergência', 'Emergency protocol', 'Protocolo de emergencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.read',
  scope: tenantClinicScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ protocolId: zId() }),
  output: zProtocolDetail,
  handler: async (ctx, input) => protocolDetail(ctx, await loadProtocol(ctx, input.protocolId, { includeArchived: true })),
});

export const listTemplates = defineAction({
  id: 'emergency.templates.list',
  method: 'GET',
  path: '/emergency/templates',
  summary: S('Protocolos de referência para instalar', 'Reference protocols to install', 'Protocolos de referencia para instalar'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.read',
  scope: tenantClinicScope,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ packVersion: z.number().int(), items: z.array(z.object({ key: z.string(), version: z.number().int(), title: z.string(), summary: z.string(), references: z.string(), stepCount: z.number().int(), installedProtocolId: zId().nullable() })) }),
  handler: async (ctx) => {
    const installed = await ctx.tx
      .select({ id: emergencyProtocols.id, key: emergencyProtocols.templateKey })
      .from(emergencyProtocols)
      .where(and(eq(emergencyProtocols.clinicId, ctx.tenant.clinicId!), isNull(emergencyProtocols.deletedAt)));
    return {
      packVersion: TEMPLATE_PACK_VERSION,
      items: PROTOCOL_TEMPLATES.map((t) => ({
        key: t.key,
        version: t.version,
        title: t.title[ctx.locale],
        summary: t.summary[ctx.locale],
        references: t.references,
        stepCount: t.steps.length,
        installedProtocolId: installed.find((i) => i.key === t.key)?.id ?? null,
      })),
    };
  },
});

export const installTemplates = defineAction({
  id: 'emergency.templates.install',
  method: 'POST',
  path: '/emergency/templates/install',
  summary: S('Instalar protocolos de referência (como rascunhos para aprovação)', 'Install reference protocols (as drafts for approval)', 'Instalar protocolos de referencia (como borradores para aprobación)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ templateKeys: z.array(z.string().max(60)).min(1).max(PROTOCOL_TEMPLATES.length), locale: zLocale().optional() }),
  output: z.object({ installed: z.array(zProtocolSummary), alreadyInstalled: z.array(z.string()) }),
  handler: async (ctx, input) => {
    const clinicId = ctx.tenant.clinicId!;
    await requireClinic(ctx, clinicId);
    const locale = input.locale ?? ctx.locale;
    const unknown = input.templateKeys.filter((k) => !templateByKey(k));
    if (unknown.length) throw new AppError('validation_failed', { details: { fields: { templateKeys: 'unknown' }, unknown } });
    const existing = await ctx.tx
      .select({ key: emergencyProtocols.templateKey })
      .from(emergencyProtocols)
      .where(and(eq(emergencyProtocols.clinicId, clinicId), isNull(emergencyProtocols.deletedAt), inArray(emergencyProtocols.templateKey, input.templateKeys)));
    const skip = new Set(existing.map((e) => e.key));
    const [{ maxPos } = { maxPos: -1 }] = await ctx.tx
      .select({ maxPos: sql<number>`coalesce(max(${emergencyProtocols.position}), -1)::int` })
      .from(emergencyProtocols)
      .where(eq(emergencyProtocols.clinicId, clinicId));
    let position = maxPos;
    const created: ProtocolRow[] = [];
    for (const key of [...new Set(input.templateKeys)]) {
      if (skip.has(key)) continue;
      const t = templateByKey(key)!;
      const id = newId();
      await ctx.tx.insert(emergencyProtocols).values({ id, organizationId: orgOf(ctx), clinicId, templateKey: t.key, position: ++position });
      const v = await insertVersion(ctx, { id, organizationId: orgOf(ctx) }, 1, {
        title: t.title[locale],
        summary: t.summary[locale],
        steps: materialiseSteps(t, locale),
        referencesText: t.references,
        locale,
        templateKey: t.key,
        templateVersion: t.version,
      });
      const [p] = await ctx.tx.update(emergencyProtocols).set({ latestVersionId: v.id }).where(eq(emergencyProtocols.id, id)).returning();
      created.push(p!);
      await askForApproval(ctx, p!, v);
    }
    await ctx.audit({ action: 'emergency.templates.install', targetType: 'clinic', targetId: clinicId, after: { installed: created.map((p) => p.templateKey), skipped: [...skip] } });
    if (created.length) publishProtocols(ctx, clinicId, created[0]!.id);
    return { installed: await summariesOut(ctx, created), alreadyInstalled: [...skip].filter((x): x is string => !!x) };
  },
});

const zContentInput = z.object({
  title: z.string().trim().min(2).max(160),
  summary: z.string().trim().max(1000).nullish(),
  steps: zStepsInput,
  references: z.string().trim().max(4000).nullish(),
  locale: zLocale().optional(),
});

export const createProtocol = defineAction({
  id: 'emergency.protocols.create',
  method: 'POST',
  path: '/emergency/protocols',
  summary: S('Escrever um protocolo de emergência da clínica', 'Write a clinic emergency protocol', 'Escribir un protocolo de emergencia de la clínica'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  input: zContentInput,
  output: zProtocolDetail,
  handler: async (ctx, input) => {
    const clinicId = ctx.tenant.clinicId!;
    await requireClinic(ctx, clinicId);
    const [{ maxPos } = { maxPos: -1 }] = await ctx.tx
      .select({ maxPos: sql<number>`coalesce(max(${emergencyProtocols.position}), -1)::int` })
      .from(emergencyProtocols)
      .where(eq(emergencyProtocols.clinicId, clinicId));
    const id = newId();
    await ctx.tx.insert(emergencyProtocols).values({ id, organizationId: orgOf(ctx), clinicId, position: maxPos + 1 });
    const v = await insertVersion(ctx, { id, organizationId: orgOf(ctx) }, 1, { title: input.title, summary: input.summary ?? null, steps: normaliseSteps(input.steps), referencesText: input.references ?? null, locale: input.locale ?? ctx.locale });
    const [p] = await ctx.tx.update(emergencyProtocols).set({ latestVersionId: v.id }).where(eq(emergencyProtocols.id, id)).returning();
    await ctx.audit({ action: 'emergency.protocols.create', targetType: 'emergency_protocol', targetId: id, after: { versionId: v.id, title: v.title, contentHash: v.contentHash } });
    await askForApproval(ctx, p!, v);
    publishProtocols(ctx, clinicId, id);
    return protocolDetail(ctx, p!);
  },
});

export const createVersion = defineAction({
  id: 'emergency.protocols.versions.create',
  method: 'POST',
  path: '/emergency/protocols/{protocolId}/versions',
  summary: S('Editar o protocolo (nova versão para aprovação)', 'Edit the protocol (a new version for approval)', 'Editar el protocolo (nueva versión para aprobación)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  input: zContentInput.extend({ protocolId: zId() }),
  output: zProtocolDetail,
  handler: async (ctx, input) => {
    const p = await loadProtocol(ctx, input.protocolId, { lock: true });
    const [latest] = await ctx.tx.select().from(emergencyProtocolVersions).where(eq(emergencyProtocolVersions.id, p.latestVersionId!));
    const steps = normaliseSteps(input.steps);
    const content = { title: input.title, summary: input.summary ?? null, steps, referencesText: input.references ?? null };
    if (latest && versionHash(content) === latest.contentHash && latest.status !== 'discarded') return protocolDetail(ctx, p);
    // A newer draft replaces the previous unapproved draft (kept, marked discarded).
    if (latest?.status === 'draft') await ctx.tx.update(emergencyProtocolVersions).set({ status: 'discarded' }).where(eq(emergencyProtocolVersions.id, latest.id));
    const [{ maxNumber } = { maxNumber: 0 }] = await ctx.tx
      .select({ maxNumber: sql<number>`coalesce(max(${emergencyProtocolVersions.number}), 0)::int` })
      .from(emergencyProtocolVersions)
      .where(eq(emergencyProtocolVersions.protocolId, p.id));
    const v = await insertVersion(ctx, p, maxNumber + 1, { ...content, locale: input.locale ?? latest?.locale ?? ctx.locale, templateKey: latest?.templateKey ?? null, templateVersion: latest?.templateVersion ?? null });
    const [row] = await ctx.tx.update(emergencyProtocols).set({ latestVersionId: v.id }).where(eq(emergencyProtocols.id, p.id)).returning();
    await ctx.audit({ action: 'emergency.protocols.versions.create', targetType: 'emergency_protocol', targetId: p.id, before: latest ? { versionId: latest.id, contentHash: latest.contentHash } : null, after: { versionId: v.id, number: v.number, contentHash: v.contentHash } });
    await askForApproval(ctx, row!, v);
    publishProtocols(ctx, p.clinicId, p.id);
    return protocolDetail(ctx, row!);
  },
});

export const approveVersion = defineAction({
  id: 'emergency.protocols.versions.approve',
  method: 'POST',
  path: '/emergency/protocols/{protocolId}/versions/{versionId}/approve',
  summary: S('Aprovar a versão do protocolo (responsável técnico)', 'Approve the protocol version (medical lead)', 'Aprobar la versión del protocolo (responsable técnico)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.approve',
  scope: tenantClinicScope,
  audit: 'mutation',
  // A clinical approval is a human act: never through the AI.
  ai: 'never',
  successStatus: 200,
  input: z.object({ protocolId: zId(), versionId: zId(), contentHash: z.string().regex(/^[0-9a-f]{64}$/), note: z.string().trim().max(1000).nullish() }),
  output: zProtocolDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadProtocol(ctx, input.protocolId, { lock: true });
    const [v] = await ctx.tx.select().from(emergencyProtocolVersions).where(and(eq(emergencyProtocolVersions.id, input.versionId), eq(emergencyProtocolVersions.protocolId, p.id))).for('update');
    if (!v) throw new AppError('not_found', { details: { resource: 'protocol_version' } });
    if (v.status === 'approved') return protocolDetail(ctx, p);
    if (v.status !== 'draft' || p.latestVersionId !== v.id) throw new AppError('invalid_state', { details: { status: v.status, latest: p.latestVersionId === v.id } });
    // The approver approves exactly the text they read.
    if (v.contentHash !== input.contentHash) throw new AppError('conflict', { details: { reason: 'content_changed' } });
    const now = ctx.services.now();
    if (p.approvedVersionId) await ctx.tx.update(emergencyProtocolVersions).set({ status: 'superseded' }).where(eq(emergencyProtocolVersions.id, p.approvedVersionId));
    await ctx.tx.update(emergencyProtocolVersions).set({ status: 'approved', approvedAt: now, approvedBy: actor.userId, approvalNote: input.note ?? null }).where(eq(emergencyProtocolVersions.id, v.id));
    const [row] = await ctx.tx.update(emergencyProtocols).set({ approvedVersionId: v.id }).where(eq(emergencyProtocols.id, p.id)).returning();
    await ctx.audit({ action: 'emergency.protocols.versions.approve', targetType: 'emergency_protocol', targetId: p.id, before: { approvedVersionId: p.approvedVersionId }, after: { approvedVersionId: v.id, number: v.number, contentHash: v.contentHash, note: input.note ?? null } });
    publishProtocols(ctx, p.clinicId, p.id);
    return protocolDetail(ctx, row!);
  },
});

export const archiveProtocol = defineAction({
  id: 'emergency.protocols.archive',
  method: 'POST',
  path: '/emergency/protocols/{protocolId}/archive',
  summary: S('Arquivar protocolo de emergência', 'Archive emergency protocol', 'Archivar protocolo de emergencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ protocolId: zId(), reason: zReason() }),
  output: zProtocolDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadProtocol(ctx, input.protocolId, { lock: true });
    const [row] = await ctx.tx.update(emergencyProtocols).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(emergencyProtocols.id, p.id)).returning();
    await ctx.audit({ action: 'emergency.protocols.archive', targetType: 'emergency_protocol', targetId: p.id, reason: input.reason });
    publishProtocols(ctx, p.clinicId, p.id);
    return protocolDetail(ctx, row!);
  },
});

export const restoreProtocol = defineAction({
  id: 'emergency.protocols.restore',
  method: 'POST',
  path: '/emergency/protocols/{protocolId}/restore',
  summary: S('Restaurar protocolo de emergência', 'Restore emergency protocol', 'Restaurar protocolo de emergencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.protocol.manage',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ protocolId: zId() }),
  output: zProtocolDetail,
  handler: async (ctx, input) => {
    const p = await loadProtocol(ctx, input.protocolId, { lock: true, includeArchived: true });
    if (!p.deletedAt) return protocolDetail(ctx, p);
    if (p.templateKey) {
      const [dup] = await ctx.tx.select({ id: emergencyProtocols.id }).from(emergencyProtocols).where(and(eq(emergencyProtocols.clinicId, p.clinicId), eq(emergencyProtocols.templateKey, p.templateKey), isNull(emergencyProtocols.deletedAt)));
      if (dup) throw new AppError('already_exists', { details: { resource: 'protocol', templateKey: p.templateKey } });
    }
    const [row] = await ctx.tx.update(emergencyProtocols).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(emergencyProtocols.id, p.id)).returning();
    publishProtocols(ctx, p.clinicId, p.id);
    return protocolDetail(ctx, row!);
  },
});

export const protocolActions = [listApprovedProtocols, listProtocols, getProtocol, listTemplates, installTemplates, createProtocol, createVersion, approveVersion, archiveProtocol, restoreProtocol];
