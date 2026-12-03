import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { documentTemplateProcedures, documentTemplates, documentTemplateVersions, newId, organizations, procedures, type DocumentBlock, type DocumentKind } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import type { Locale } from '../../i18n/index';
import { consentPurposes } from '../clinical/patients';
import { sha256Hex } from '../clinical/crypto';
import { orgOf, unitScope } from '../clinical/shared';
import { iso, isoOrNull, OK, okOutput, requireActor, S, zId, zIso, zLocale, zReason } from '../shared';
import { DOCUMENTS_PERMISSIONS as PERM } from './permissions';
import { DOCUMENT_TEMPLATES, documentTemplateByKey, renderDocumentTemplate, unknownVariables, variablesIn } from './templates';

/**
 * Document templates: built-in ones installed by the organization, or its own. Each has versions;
 * a published version is frozen (database trigger) and every issued document points at the exact
 * version it was issued from. A template is linked to the procedures it is offered for.
 */
export const TAGS = ['documents'];
/**
 * Templates are the clinic's configuration, not something to propose from a patient conversation:
 * their own tag keeps them out of the secretary's proposable actions (which pick by tag).
 */
const TEMPLATE_TAGS = ['document-templates'];
type TemplateRow = typeof documentTemplates.$inferSelect;
type VersionRow = typeof documentTemplateVersions.$inferSelect;

export const KINDS = ['consent', 'image_use', 'treatment', 'post_care', 'contract', 'other'] as const;
const zKey = () => z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const zText = (max: number) => z.string().trim().min(1).max(max);
export const zBlock = z
  .object({ kind: z.enum(['heading', 'paragraph', 'bullets']), text: zText(4000).optional(), items: z.array(zText(1000)).min(1).max(50).optional() })
  .superRefine((b, issue) => {
    if (b.kind === 'bullets' ? !b.items : !b.text || b.items) issue.addIssue({ code: 'custom', path: [b.kind === 'bullets' ? 'items' : 'text'], message: 'validation.required' });
  });
const zBlocks = z.array(zBlock).min(1).max(200);
const zPurposes = z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20);

const zVersion = z.object({
  id: zId(),
  number: z.number().int(),
  status: z.enum(['draft', 'published', 'superseded', 'discarded']),
  locale: zLocale(),
  title: z.string(),
  blocks: z.array(z.object({ kind: z.enum(['heading', 'paragraph', 'bullets']), text: z.string().optional(), items: z.array(z.string()).optional() })),
  variables: z.array(z.string()),
  contentHash: z.string(),
  publishedAt: zIso().nullable(),
});
export const zTemplate = z.object({
  id: zId(),
  name: z.string(),
  kind: z.enum(KINDS),
  description: z.string().nullable(),
  templateKey: z.string().nullable(),
  consentPurposes: z.array(z.string()),
  requiresPatientSignature: z.boolean(),
  requiresProfessionalSignature: z.boolean(),
  archived: z.boolean(),
  publishedVersionId: zId().nullable(),
  publishedNumber: z.number().int().nullable(),
  hasDraft: z.boolean(),
  procedureIds: z.array(zId()),
  updatedAt: zIso(),
});
const zTemplateDetail = zTemplate.extend({
  published: zVersion.nullable(),
  draft: zVersion.nullable(),
  procedures: z.array(z.object({ id: zId(), name: z.string(), category: z.string() })),
});

export const versionOut = (v: VersionRow) => ({
  id: v.id,
  number: v.number,
  status: v.status,
  locale: v.locale,
  title: v.title,
  blocks: v.blocks,
  variables: variablesIn(v.title, v.blocks),
  contentHash: v.contentHash,
  publishedAt: isoOrNull(v.publishedAt),
});

const hashOf = (title: string, blocks: readonly DocumentBlock[]) => sha256Hex(JSON.stringify({ title, blocks }));

function assertContent(title: string, blocks: readonly DocumentBlock[]) {
  const unknown = unknownVariables(title, blocks);
  if (unknown.length) throw new AppError('validation_failed', { details: { fields: { blocks: 'unknown_variable' }, variables: unknown } });
}

function assertPurposes(list: readonly string[]) {
  const known = new Set(consentPurposes().map((p) => p.key));
  const bad = list.filter((p) => !known.has(p));
  if (bad.length) throw new AppError('validation_failed', { details: { fields: { consentPurposes: 'unknown_purpose' }, purposes: bad } });
}

function assertSigners(kind: DocumentKind, patient: boolean, professional: boolean) {
  if (!patient && !professional && kind !== 'other') throw new AppError('validation_failed', { details: { fields: { requiresPatientSignature: 'signer_required' } } });
}

async function versionsOf(ctx: ActionContext, ids: (string | null)[]): Promise<Map<string, VersionRow>> {
  const want = ids.filter((x): x is string => !!x);
  if (!want.length) return new Map();
  const rows = await ctx.tx.select().from(documentTemplateVersions).where(and(inArray(documentTemplateVersions.id, want), eq(documentTemplateVersions.organizationId, orgOf(ctx))));
  return new Map(rows.map((r) => [r.id, r]));
}

async function linksOf(ctx: ActionContext, templateIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!templateIds.length) return out;
  const rows = await ctx.tx
    .select({ templateId: documentTemplateProcedures.templateId, procedureId: documentTemplateProcedures.procedureId })
    .from(documentTemplateProcedures)
    .where(and(inArray(documentTemplateProcedures.templateId, templateIds), isNull(documentTemplateProcedures.deletedAt)));
  for (const r of rows) out.set(r.templateId, [...(out.get(r.templateId) ?? []), r.procedureId]);
  return out;
}

function templateOut(f: TemplateRow, versions: Map<string, VersionRow>, links: Map<string, string[]>) {
  const published = f.publishedVersionId ? versions.get(f.publishedVersionId) : undefined;
  const latest = f.latestVersionId ? versions.get(f.latestVersionId) : undefined;
  return {
    id: f.id,
    name: f.name,
    kind: f.kind,
    description: f.description,
    templateKey: f.templateKey,
    consentPurposes: f.consentPurposes,
    requiresPatientSignature: f.requiresPatientSignature,
    requiresProfessionalSignature: f.requiresProfessionalSignature,
    archived: f.deletedAt !== null,
    publishedVersionId: f.publishedVersionId,
    publishedNumber: published?.number ?? null,
    hasDraft: latest?.status === 'draft',
    procedureIds: links.get(f.id) ?? [],
    updatedAt: iso(f.updatedAt),
  };
}

async function detailOf(ctx: ActionContext, f: TemplateRow) {
  const [versions, links] = await Promise.all([versionsOf(ctx, [f.publishedVersionId, f.latestVersionId]), linksOf(ctx, [f.id])]);
  const published = f.publishedVersionId ? versions.get(f.publishedVersionId) : undefined;
  const latest = f.latestVersionId ? versions.get(f.latestVersionId) : undefined;
  const ids = links.get(f.id) ?? [];
  const procs = ids.length
    ? await ctx.tx.select({ id: procedures.id, name: procedures.name, category: procedures.category }).from(procedures).where(and(inArray(procedures.id, ids), isNull(procedures.deletedAt))).orderBy(asc(procedures.name))
    : [];
  return { ...templateOut(f, versions, links), published: published ? versionOut(published) : null, draft: latest?.status === 'draft' ? versionOut(latest) : null, procedures: procs };
}

export async function loadTemplate(ctx: ActionContext, templateId: string, opts: { includeArchived?: boolean; lock?: boolean } = {}): Promise<TemplateRow> {
  const q = ctx.tx
    .select()
    .from(documentTemplates)
    .where(and(eq(documentTemplates.id, templateId), eq(documentTemplates.organizationId, orgOf(ctx)), opts.includeArchived ? undefined : isNull(documentTemplates.deletedAt)));
  const [f] = opts.lock ? await q.for('update') : await q;
  if (!f) throw new AppError('not_found', { details: { resource: 'document_template' } });
  return f;
}

export async function publishedVersion(ctx: ActionContext, f: TemplateRow): Promise<VersionRow> {
  if (!f.publishedVersionId) throw new AppError('conflict', { details: { reason: 'never_published' } });
  return (await versionsOf(ctx, [f.publishedVersionId])).get(f.publishedVersionId)!;
}

async function orgLocale(ctx: ActionContext): Promise<Locale> {
  const [o] = await ctx.tx.select({ locale: organizations.locale }).from(organizations).where(eq(organizations.id, orgOf(ctx)));
  return o?.locale ?? ctx.locale;
}

async function assertProcedures(ctx: ActionContext, ids: readonly string[]) {
  if (!ids.length) return;
  const rows = await ctx.tx.select({ id: procedures.id }).from(procedures).where(and(inArray(procedures.id, [...ids]), eq(procedures.organizationId, orgOf(ctx)), isNull(procedures.deletedAt)));
  if (rows.length !== new Set(ids).size) throw new AppError('not_found', { details: { resource: 'procedure' } });
}

/** Makes the template's procedure links exactly `procedureIds` (removed links are soft-deleted). */
async function setLinks(ctx: ActionContext, template: TemplateRow, procedureIds: readonly string[], reason: string | null) {
  const want = new Set(procedureIds);
  const current = await ctx.tx.select().from(documentTemplateProcedures).where(and(eq(documentTemplateProcedures.templateId, template.id), isNull(documentTemplateProcedures.deletedAt)));
  const have = new Set(current.map((c) => c.procedureId));
  const removed = current.filter((c) => !want.has(c.procedureId));
  if (removed.length) {
    await ctx.tx
      .update(documentTemplateProcedures)
      .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: reason ?? 'unlinked' })
      .where(inArray(documentTemplateProcedures.id, removed.map((r) => r.id)));
  }
  const added = [...want].filter((p) => !have.has(p));
  if (added.length) await ctx.tx.insert(documentTemplateProcedures).values(added.map((procedureId) => ({ id: newId(), organizationId: template.organizationId, templateId: template.id, procedureId })));
  return { added, removed: removed.map((r) => r.procedureId) };
}

export async function installTemplate(ctx: ActionContext, key: string, locale: Locale): Promise<TemplateRow> {
  const def = documentTemplateByKey(key);
  if (!def) throw new AppError('not_found', { details: { resource: 'document_template_builtin' } });
  const orgId = orgOf(ctx);
  const [existing] = await ctx.tx.select().from(documentTemplates).where(and(eq(documentTemplates.organizationId, orgId), eq(documentTemplates.templateKey, key), isNull(documentTemplates.deletedAt)));
  if (existing) throw new AppError('already_exists', { details: { resource: 'document_template', templateId: existing.id } });
  const templateId = newId();
  const versionId = newId();
  const { title, blocks } = renderDocumentTemplate(def, locale);
  await ctx.tx.insert(documentTemplates).values({
    id: templateId,
    organizationId: orgId,
    templateKey: key,
    name: def.name[locale],
    kind: def.kind,
    description: def.description[locale],
    consentPurposes: [...def.consentPurposes],
    requiresPatientSignature: def.requiresPatientSignature,
    requiresProfessionalSignature: def.requiresProfessionalSignature,
  });
  await ctx.tx.insert(documentTemplateVersions).values({
    id: versionId,
    templateId,
    organizationId: orgId,
    number: 1,
    status: 'published',
    locale,
    title,
    blocks,
    contentHash: hashOf(title, blocks),
    publishedAt: ctx.services.now(),
    publishedBy: ctx.actor?.userId ?? null,
  });
  const [row] = await ctx.tx.update(documentTemplates).set({ publishedVersionId: versionId, latestVersionId: versionId }).where(eq(documentTemplates.id, templateId)).returning();
  // Offered for the organization's procedures of the template's categories.
  const linked = def.procedureCategories.length
    ? await ctx.tx
        .select({ id: procedures.id })
        .from(procedures)
        .where(and(eq(procedures.organizationId, orgId), inArray(procedures.category, [...def.procedureCategories]), isNull(procedures.deletedAt)))
    : [];
  await setLinks(ctx, row!, linked.map((p) => p.id), null);
  await ctx.audit({ action: 'documents.templates.install', targetType: 'document_template', targetId: templateId, after: { templateKey: key, templateVersion: def.version, locale, procedures: linked.length } });
  return row!;
}

const base = { tags: TEMPLATE_TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: unitScope };

export const listTemplates = defineAction({
  ...base,
  id: 'documents.templates.list',
  method: 'GET',
  path: '/documents/templates',
  summary: S('Modelos de documentos', 'Document templates', 'Plantillas de documentos'),
  permission: PERM.TEMPLATE_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ archived: z.enum(['true', 'false']).optional() }),
  output: z.object({
    items: z.array(zTemplate),
    builtins: z.array(z.object({ key: z.string(), name: z.string(), description: z.string(), kind: z.enum(KINDS), installed: z.boolean() })),
    /** Consent purposes a template can record when signed (keys and names in the request's language). */
    purposes: z.array(z.object({ key: z.string(), label: z.string() })),
  }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(documentTemplates)
      .where(and(eq(documentTemplates.organizationId, orgOf(ctx)), input.archived === 'true' ? sql`${documentTemplates.deletedAt} is not null` : isNull(documentTemplates.deletedAt)))
      .orderBy(asc(documentTemplates.name), asc(documentTemplates.id))
      .limit(500);
    const [versions, links] = await Promise.all([versionsOf(ctx, rows.flatMap((r) => [r.publishedVersionId, r.latestVersionId])), linksOf(ctx, rows.map((r) => r.id))]);
    const installed = new Set(
      input.archived === 'true'
        ? (await ctx.tx.select({ key: documentTemplates.templateKey }).from(documentTemplates).where(and(eq(documentTemplates.organizationId, orgOf(ctx)), isNull(documentTemplates.deletedAt)))).map((r) => r.key)
        : rows.map((r) => r.templateKey),
    );
    return {
      items: rows.map((r) => templateOut(r, versions, links)),
      builtins: DOCUMENT_TEMPLATES.map((d) => ({ key: d.key, name: d.name[ctx.locale], description: d.description[ctx.locale], kind: d.kind, installed: installed.has(d.key) })),
      purposes: consentPurposes().map((p) => ({ key: p.key, label: p.label[ctx.locale] })),
    };
  },
});

export const getTemplate = defineAction({
  ...base,
  id: 'documents.templates.get',
  method: 'GET',
  path: '/documents/templates/{templateId}',
  summary: S('Modelo de documento', 'Document template', 'Plantilla de documento'),
  permission: PERM.TEMPLATE_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ templateId: zId() }),
  output: zTemplateDetail,
  handler: async (ctx, input) => detailOf(ctx, await loadTemplate(ctx, input.templateId, { includeArchived: true })),
});

const managed = { ...base, permission: PERM.TEMPLATE_MANAGE, audit: 'mutation' as const, ai: 'propose' as const };

export const installTemplateAction = defineAction({
  ...managed,
  id: 'documents.templates.install',
  method: 'POST',
  path: '/documents/templates/install',
  summary: S('Instalar modelo de documento', 'Install a document template', 'Instalar plantilla de documento'),
  successStatus: 201,
  input: z.object({ templateKey: zKey(), locale: zLocale().optional() }),
  output: zTemplateDetail,
  handler: async (ctx, input) => detailOf(ctx, await installTemplate(ctx, input.templateKey, input.locale ?? (await orgLocale(ctx)))),
});

const zSettings = {
  name: zText(160).pipe(z.string().min(2)),
  kind: z.enum(KINDS),
  description: zText(500).nullish(),
  consentPurposes: zPurposes.default([]),
  requiresPatientSignature: z.boolean().default(true),
  requiresProfessionalSignature: z.boolean().default(false),
};

export const createTemplate = defineAction({
  ...managed,
  id: 'documents.templates.create',
  method: 'POST',
  path: '/documents/templates',
  summary: S('Criar modelo de documento', 'Create a document template', 'Crear plantilla de documento'),
  successStatus: 201,
  input: z.object({ ...zSettings, locale: zLocale().optional(), title: zText(200).pipe(z.string().min(2)).optional(), blocks: zBlocks.optional(), copyFromTemplateId: zId().optional() }),
  output: zTemplateDetail,
  handler: async (ctx, input) => {
    requireActor(ctx);
    assertPurposes(input.consentPurposes);
    assertSigners(input.kind, input.requiresPatientSignature, input.requiresProfessionalSignature);
    let title = input.title;
    let blocks = input.blocks;
    let locale = input.locale ?? (await orgLocale(ctx));
    if ((!title || !blocks) && input.copyFromTemplateId) {
      const src = await loadTemplate(ctx, input.copyFromTemplateId, { includeArchived: true });
      const v = (await versionsOf(ctx, [src.publishedVersionId ?? src.latestVersionId])).get((src.publishedVersionId ?? src.latestVersionId)!);
      if (!v) throw new AppError('not_found', { details: { resource: 'document_template_version' } });
      title ??= v.title;
      blocks ??= v.blocks;
      locale = v.locale;
    }
    if (!title || !blocks) throw new AppError('validation_failed', { details: { fields: { [title ? 'blocks' : 'title']: 'validation.required' } } });
    assertContent(title, blocks);
    const orgId = orgOf(ctx);
    const templateId = newId();
    const versionId = newId();
    await ctx.tx.insert(documentTemplates).values({
      id: templateId,
      organizationId: orgId,
      name: input.name,
      kind: input.kind,
      description: input.description ?? null,
      consentPurposes: input.consentPurposes,
      requiresPatientSignature: input.requiresPatientSignature,
      requiresProfessionalSignature: input.requiresProfessionalSignature,
    });
    await ctx.tx.insert(documentTemplateVersions).values({ id: versionId, templateId, organizationId: orgId, number: 1, status: 'draft', locale, title, blocks, contentHash: hashOf(title, blocks) });
    const [row] = await ctx.tx.update(documentTemplates).set({ latestVersionId: versionId }).where(eq(documentTemplates.id, templateId)).returning();
    await ctx.audit({ action: 'documents.templates.create', targetType: 'document_template', targetId: templateId, after: { name: input.name, kind: input.kind, copiedFrom: input.copyFromTemplateId ?? null, consentPurposes: input.consentPurposes } });
    return detailOf(ctx, row!);
  },
});

export const updateTemplate = defineAction({
  ...managed,
  id: 'documents.templates.update',
  method: 'PATCH',
  path: '/documents/templates/{templateId}',
  summary: S('Alterar dados do modelo de documento', 'Change the document template’s settings', 'Cambiar los datos de la plantilla de documento'),
  input: z.object({
    templateId: zId(),
    name: zSettings.name.optional(),
    kind: zSettings.kind.optional(),
    description: zText(500).nullish(),
    consentPurposes: zPurposes.optional(),
    requiresPatientSignature: z.boolean().optional(),
    requiresProfessionalSignature: z.boolean().optional(),
  }),
  output: zTemplateDetail,
  handler: async (ctx, input) => {
    const f = await loadTemplate(ctx, input.templateId, { lock: true });
    const next = {
      name: input.name ?? f.name,
      kind: input.kind ?? f.kind,
      description: input.description === undefined ? f.description : input.description,
      consentPurposes: input.consentPurposes ?? f.consentPurposes,
      requiresPatientSignature: input.requiresPatientSignature ?? f.requiresPatientSignature,
      requiresProfessionalSignature: input.requiresProfessionalSignature ?? f.requiresProfessionalSignature,
    };
    assertPurposes(next.consentPurposes);
    assertSigners(next.kind, next.requiresPatientSignature, next.requiresProfessionalSignature);
    const [row] = await ctx.tx.update(documentTemplates).set(next).where(eq(documentTemplates.id, f.id)).returning();
    await ctx.audit({
      action: 'documents.templates.update',
      targetType: 'document_template',
      targetId: f.id,
      before: { name: f.name, kind: f.kind, description: f.description, consentPurposes: f.consentPurposes, requiresPatientSignature: f.requiresPatientSignature, requiresProfessionalSignature: f.requiresProfessionalSignature },
      after: next,
    });
    return detailOf(ctx, row!);
  },
});

export const saveTemplateDraft = defineAction({
  ...managed,
  id: 'documents.templates.save_draft',
  method: 'PUT',
  path: '/documents/templates/{templateId}/draft',
  summary: S('Salvar rascunho do modelo', 'Save the template draft', 'Guardar borrador de la plantilla'),
  input: z.object({ templateId: zId(), title: zText(200).pipe(z.string().min(2)), blocks: zBlocks }),
  output: zTemplateDetail,
  handler: async (ctx, input) => {
    const f = await loadTemplate(ctx, input.templateId, { lock: true });
    const blocks = input.blocks as DocumentBlock[];
    assertContent(input.title, blocks);
    const latest = f.latestVersionId ? (await versionsOf(ctx, [f.latestVersionId])).get(f.latestVersionId) : undefined;
    const contentHash = hashOf(input.title, blocks);
    if (latest?.status === 'draft') {
      await ctx.tx.update(documentTemplateVersions).set({ title: input.title, blocks, contentHash }).where(eq(documentTemplateVersions.id, latest.id));
    } else {
      const id = newId();
      await ctx.tx.insert(documentTemplateVersions).values({ id, templateId: f.id, organizationId: f.organizationId, number: (latest?.number ?? 0) + 1, status: 'draft', locale: latest?.locale ?? (await orgLocale(ctx)), title: input.title, blocks, contentHash });
      await ctx.tx.update(documentTemplates).set({ latestVersionId: id }).where(eq(documentTemplates.id, f.id));
    }
    await ctx.audit({ action: 'documents.templates.save_draft', targetType: 'document_template', targetId: f.id, after: { contentHash, blocks: blocks.length } });
    return detailOf(ctx, await loadTemplate(ctx, f.id));
  },
});

export const publishTemplate = defineAction({
  ...managed,
  id: 'documents.templates.publish',
  method: 'POST',
  path: '/documents/templates/{templateId}/publish',
  summary: S('Publicar nova versão do modelo', 'Publish the template’s new version', 'Publicar nueva versión de la plantilla'),
  input: z.object({ templateId: zId(), contentHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  output: zTemplateDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const f = await loadTemplate(ctx, input.templateId, { lock: true });
    const draft = f.latestVersionId ? (await versionsOf(ctx, [f.latestVersionId])).get(f.latestVersionId) : undefined;
    if (!draft || draft.status !== 'draft') throw new AppError('conflict', { details: { reason: 'no_draft' } });
    // Publishes exactly what the person reviewed.
    if (draft.contentHash !== input.contentHash) throw new AppError('conflict', { details: { reason: 'content_changed' } });
    if (f.publishedVersionId) await ctx.tx.update(documentTemplateVersions).set({ status: 'superseded' }).where(eq(documentTemplateVersions.id, f.publishedVersionId));
    await ctx.tx.update(documentTemplateVersions).set({ status: 'published', publishedAt: ctx.services.now(), publishedBy: actor.userId }).where(eq(documentTemplateVersions.id, draft.id));
    await ctx.tx.update(documentTemplates).set({ publishedVersionId: draft.id }).where(eq(documentTemplates.id, f.id));
    await ctx.audit({ action: 'documents.templates.publish', targetType: 'document_template', targetId: f.id, before: { publishedVersionId: f.publishedVersionId }, after: { publishedVersionId: draft.id, number: draft.number, contentHash: draft.contentHash } });
    return detailOf(ctx, await loadTemplate(ctx, f.id));
  },
});

export const discardTemplateDraft = defineAction({
  ...managed,
  id: 'documents.templates.discard_draft',
  method: 'POST',
  path: '/documents/templates/{templateId}/draft/discard',
  summary: S('Descartar rascunho do modelo', 'Discard the template draft', 'Descartar borrador de la plantilla'),
  input: z.object({ templateId: zId() }),
  output: zTemplateDetail,
  handler: async (ctx, input) => {
    const f = await loadTemplate(ctx, input.templateId, { lock: true });
    const draft = f.latestVersionId ? (await versionsOf(ctx, [f.latestVersionId])).get(f.latestVersionId) : undefined;
    if (!draft || draft.status !== 'draft') throw new AppError('conflict', { details: { reason: 'no_draft' } });
    if (!f.publishedVersionId) throw new AppError('conflict', { details: { reason: 'never_published' } });
    await ctx.tx.update(documentTemplateVersions).set({ status: 'discarded' }).where(eq(documentTemplateVersions.id, draft.id));
    await ctx.tx.update(documentTemplates).set({ latestVersionId: f.publishedVersionId }).where(eq(documentTemplates.id, f.id));
    await ctx.audit({ action: 'documents.templates.discard_draft', targetType: 'document_template', targetId: f.id, before: { draftVersionId: draft.id } });
    return detailOf(ctx, await loadTemplate(ctx, f.id));
  },
});

export const linkTemplateProcedures = defineAction({
  ...managed,
  id: 'documents.templates.link_procedures',
  method: 'PUT',
  path: '/documents/templates/{templateId}/procedures',
  summary: S('Vincular modelo aos procedimentos', 'Link the template to procedures', 'Vincular la plantilla a procedimientos'),
  input: z.object({ templateId: zId(), procedureIds: z.array(zId()).max(500) }),
  output: zTemplateDetail,
  handler: async (ctx, input) => {
    const f = await loadTemplate(ctx, input.templateId, { lock: true });
    await assertProcedures(ctx, input.procedureIds);
    const change = await setLinks(ctx, f, input.procedureIds, 'unlinked');
    await ctx.audit({ action: 'documents.templates.link_procedures', targetType: 'document_template', targetId: f.id, after: change });
    return detailOf(ctx, f);
  },
});

export const archiveTemplate = defineAction({
  ...managed,
  id: 'documents.templates.archive',
  method: 'POST',
  path: '/documents/templates/{templateId}/archive',
  summary: S('Arquivar modelo de documento', 'Archive a document template', 'Archivar plantilla de documento'),
  input: z.object({ templateId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const f = await loadTemplate(ctx, input.templateId, { lock: true });
    await ctx.tx.update(documentTemplates).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(documentTemplates.id, f.id));
    await ctx.audit({ action: 'documents.templates.archive', targetType: 'document_template', targetId: f.id, reason: input.reason });
    return OK;
  },
});

export const restoreTemplate = defineAction({
  ...managed,
  id: 'documents.templates.restore',
  method: 'POST',
  path: '/documents/templates/{templateId}/restore',
  summary: S('Restaurar modelo de documento', 'Restore a document template', 'Restaurar plantilla de documento'),
  input: z.object({ templateId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const f = await loadTemplate(ctx, input.templateId, { includeArchived: true, lock: true });
    if (!f.deletedAt) return OK;
    if (f.templateKey) {
      const [dup] = await ctx.tx.select({ id: documentTemplates.id }).from(documentTemplates).where(and(eq(documentTemplates.organizationId, f.organizationId), eq(documentTemplates.templateKey, f.templateKey), isNull(documentTemplates.deletedAt)));
      if (dup) throw new AppError('already_exists', { details: { resource: 'document_template', templateId: dup.id } });
    }
    await ctx.tx.update(documentTemplates).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(documentTemplates.id, f.id));
    await ctx.audit({ action: 'documents.templates.restore', targetType: 'document_template', targetId: f.id, before: { deletionReason: f.deletionReason } });
    return OK;
  },
});

export const templateActions = [
  listTemplates,
  getTemplate,
  installTemplateAction,
  createTemplate,
  updateTemplate,
  saveTemplateDraft,
  publishTemplate,
  discardTemplateDraft,
  linkTemplateProcedures,
  archiveTemplate,
  restoreTemplate,
];

