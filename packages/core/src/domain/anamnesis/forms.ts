import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { anamnesisForms, anamnesisFormVersions, newId, organizations, type AnamnesisSection } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { sha256Hex } from '../clinical/crypto';
import { orgOf, unitScope } from '../clinical/shared';
import { iso, isoOrNull, OK, okOutput, requireActor, S, zId, zIso, zLocale, zReason } from '../shared';
import { ANAMNESIS_PERMISSIONS as PERM } from './permissions';
import { ANAMNESIS_TEMPLATES, renderTemplate, templateByKey } from './templates';

/**
 * Anamnesis forms: built-in templates installed by the organization, or its own forms. Each form
 * has versions; a published version is frozen (database trigger) and every answer set points at the
 * exact version it answered, so an old anamnesis always reads with the questions it was asked.
 */
export const TAGS = ['anamnesis'];
type FormRow = typeof anamnesisForms.$inferSelect;
type VersionRow = typeof anamnesisFormVersions.$inferSelect;

const zKey = () => z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const zText = (max: number) => z.string().trim().min(1).max(max);
const zWhen = z.union([z.boolean(), zKey()]);
export const zQuestion = z.object({
  id: zKey(),
  kind: z.enum(['yes_no', 'text', 'long_text', 'single', 'multi', 'number', 'date']),
  label: zText(300),
  help: zText(500).optional(),
  required: z.boolean(),
  options: z.array(z.object({ id: zKey(), label: zText(160) })).min(2).max(30).optional(),
  details: z.object({ when: zWhen, label: zText(160) }).optional(),
  alert: z
    .object({
      when: zWhen,
      kind: z.enum(['allergy', 'contraindication', 'condition', 'medication']),
      severity: z.enum(['low', 'moderate', 'high', 'critical']),
      blocks: z.array(zKey()).max(20).optional(),
      flag: zKey().optional(),
    })
    .optional(),
  flag: zKey().optional(),
});
export const zSection = z.object({ id: zKey(), title: zText(160), questions: z.array(zQuestion).min(1).max(80) });
const zSections = z
  .array(zSection)
  .min(1)
  .max(20)
  .superRefine((sections, issue) => {
    const ids = new Set<string>();
    sections.forEach((s, si) =>
      s.questions.forEach((q, qi) => {
        if (ids.has(q.id)) issue.addIssue({ code: 'custom', path: [si, 'questions', qi, 'id'], message: 'validation.duplicate' });
        ids.add(q.id);
        const choice = q.kind === 'single' || q.kind === 'multi';
        if (choice !== !!q.options) issue.addIssue({ code: 'custom', path: [si, 'questions', qi, 'options'], message: 'validation.invalid' });
        for (const rule of [q.alert, q.details]) {
          if (!rule) continue;
          const ok = q.kind === 'yes_no' ? typeof rule.when === 'boolean' : choice && typeof rule.when === 'string' && !!q.options?.some((o) => o.id === rule.when);
          if (!ok) issue.addIssue({ code: 'custom', path: [si, 'questions', qi, rule === q.alert ? 'alert' : 'details'], message: 'validation.invalid' });
        }
      }),
    );
  });

const zVersion = z.object({
  id: zId(),
  number: z.number().int(),
  status: z.enum(['draft', 'published', 'superseded', 'discarded']),
  locale: zLocale(),
  sections: z.array(zSection),
  contentHash: z.string(),
  publishedAt: zIso().nullable(),
});
const zForm = z.object({
  id: zId(),
  name: z.string(),
  templateKey: z.string().nullable(),
  isDefault: z.boolean(),
  archived: z.boolean(),
  publishedVersionId: zId().nullable(),
  latestVersionId: zId().nullable(),
  publishedNumber: z.number().int().nullable(),
  hasDraft: z.boolean(),
  questionCount: z.number().int(),
  updatedAt: zIso(),
});
const zFormDetail = zForm.extend({ published: zVersion.nullable(), draft: zVersion.nullable() });

export const versionOut = (v: VersionRow) => ({
  id: v.id,
  number: v.number,
  status: v.status,
  locale: v.locale,
  sections: v.sections,
  contentHash: v.contentHash,
  publishedAt: isoOrNull(v.publishedAt),
});

const hashOf = (sections: readonly AnamnesisSection[]) => sha256Hex(JSON.stringify(sections));
const countQuestions = (sections: readonly AnamnesisSection[] | undefined) => (sections ?? []).reduce((n, s) => n + s.questions.length, 0);

async function versionsOf(ctx: ActionContext, ids: (string | null)[]): Promise<Map<string, VersionRow>> {
  const want = ids.filter((x): x is string => !!x);
  if (!want.length) return new Map();
  const rows = await ctx.tx.select().from(anamnesisFormVersions).where(and(inArray(anamnesisFormVersions.id, want), eq(anamnesisFormVersions.organizationId, orgOf(ctx))));
  return new Map(rows.map((r) => [r.id, r]));
}

function formOut(f: FormRow, versions: Map<string, VersionRow>) {
  const published = f.publishedVersionId ? versions.get(f.publishedVersionId) : undefined;
  const latest = f.latestVersionId ? versions.get(f.latestVersionId) : undefined;
  return {
    id: f.id,
    name: f.name,
    templateKey: f.templateKey,
    isDefault: f.isDefault,
    archived: f.deletedAt !== null,
    publishedVersionId: f.publishedVersionId,
    latestVersionId: f.latestVersionId,
    publishedNumber: published?.number ?? null,
    hasDraft: latest?.status === 'draft',
    questionCount: countQuestions((published ?? latest)?.sections),
    updatedAt: iso(f.updatedAt),
  };
}

async function detailOf(ctx: ActionContext, f: FormRow) {
  const versions = await versionsOf(ctx, [f.publishedVersionId, f.latestVersionId]);
  const published = f.publishedVersionId ? versions.get(f.publishedVersionId) : undefined;
  const latest = f.latestVersionId ? versions.get(f.latestVersionId) : undefined;
  return { ...formOut(f, versions), published: published ? versionOut(published) : null, draft: latest?.status === 'draft' ? versionOut(latest) : null };
}

export async function loadForm(ctx: ActionContext, formId: string, opts: { includeArchived?: boolean; lock?: boolean } = {}): Promise<FormRow> {
  const q = ctx.tx
    .select()
    .from(anamnesisForms)
    .where(and(eq(anamnesisForms.id, formId), eq(anamnesisForms.organizationId, orgOf(ctx)), opts.includeArchived ? undefined : isNull(anamnesisForms.deletedAt)));
  const [f] = opts.lock ? await q.for('update') : await q;
  if (!f) throw new AppError('not_found', { details: { resource: 'anamnesis_form' } });
  return f;
}

/** The organization's default form (its published version), installing the built-in one on first use. */
export async function defaultForm(ctx: ActionContext): Promise<{ form: FormRow; version: VersionRow }> {
  const orgId = orgOf(ctx);
  const [f] = await ctx.tx
    .select()
    .from(anamnesisForms)
    .where(and(eq(anamnesisForms.organizationId, orgId), isNull(anamnesisForms.deletedAt), sql`${anamnesisForms.publishedVersionId} is not null`))
    .orderBy(desc(anamnesisForms.isDefault), asc(anamnesisForms.createdAt))
    .limit(1);
  if (f) return { form: f, version: (await versionsOf(ctx, [f.publishedVersionId])).get(f.publishedVersionId!)! };
  return installTemplate(ctx, ANAMNESIS_TEMPLATES[0]!.key, await orgLocale(ctx));
}

async function orgLocale(ctx: ActionContext) {
  const [o] = await ctx.tx.select({ locale: organizations.locale }).from(organizations).where(eq(organizations.id, orgOf(ctx)));
  return (o?.locale ?? ctx.locale);
}

async function installTemplate(ctx: ActionContext, key: string, locale: 'pt-BR' | 'en' | 'es'): Promise<{ form: FormRow; version: VersionRow }> {
  const def = templateByKey(key);
  if (!def) throw new AppError('not_found', { details: { resource: 'anamnesis_template' } });
  const orgId = orgOf(ctx);
  const [existing] = await ctx.tx.select().from(anamnesisForms).where(and(eq(anamnesisForms.organizationId, orgId), eq(anamnesisForms.templateKey, key), isNull(anamnesisForms.deletedAt)));
  if (existing) throw new AppError('already_exists', { details: { resource: 'anamnesis_form', formId: existing.id } });
  const [anyDefault] = await ctx.tx.select({ id: anamnesisForms.id }).from(anamnesisForms).where(and(eq(anamnesisForms.organizationId, orgId), eq(anamnesisForms.isDefault, true), isNull(anamnesisForms.deletedAt)));
  const formId = newId();
  const versionId = newId();
  const sections = renderTemplate(def, locale);
  const now = ctx.services.now();
  const userId = ctx.actor?.userId ?? null;
  await ctx.tx.insert(anamnesisForms).values({ id: formId, organizationId: orgId, templateKey: key, name: def.name[locale], isDefault: !anyDefault });
  const [version] = await ctx.tx
    .insert(anamnesisFormVersions)
    .values({ id: versionId, formId, organizationId: orgId, number: 1, status: 'published', locale, sections, contentHash: hashOf(sections), publishedAt: now, publishedBy: userId })
    .returning();
  const [updated] = await ctx.tx.update(anamnesisForms).set({ publishedVersionId: versionId, latestVersionId: versionId }).where(eq(anamnesisForms.id, formId)).returning();
  await ctx.audit({ action: 'anamnesis.forms.install', targetType: 'anamnesis_form', targetId: formId, after: { templateKey: key, templateVersion: def.version, locale } });
  return { form: updated!, version: version! };
}

const base = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: unitScope };

export const listForms = defineAction({
  ...base,
  id: 'anamnesis.forms.list',
  method: 'GET',
  path: '/anamnesis/forms',
  summary: S('Formulários de anamnese', 'Anamnesis forms', 'Formularios de anamnesis'),
  permission: PERM.FORM_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ archived: z.enum(['true', 'false']).optional() }),
  output: z.object({
    items: z.array(zForm),
    templates: z.array(z.object({ key: z.string(), name: z.string(), description: z.string(), installed: z.boolean() })),
  }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(anamnesisForms)
      .where(and(eq(anamnesisForms.organizationId, orgOf(ctx)), input.archived === 'true' ? sql`${anamnesisForms.deletedAt} is not null` : isNull(anamnesisForms.deletedAt)))
      .orderBy(desc(anamnesisForms.isDefault), asc(anamnesisForms.name), asc(anamnesisForms.id))
      .limit(200);
    const versions = await versionsOf(ctx, rows.flatMap((r) => [r.publishedVersionId, r.latestVersionId]));
    const installed = new Set(rows.filter((r) => !r.deletedAt).map((r) => r.templateKey));
    return {
      items: rows.map((r) => formOut(r, versions)),
      templates: ANAMNESIS_TEMPLATES.map((d) => ({ key: d.key, name: d.name[ctx.locale], description: d.description[ctx.locale], installed: installed.has(d.key) })),
    };
  },
});

export const getForm = defineAction({
  ...base,
  id: 'anamnesis.forms.get',
  method: 'GET',
  path: '/anamnesis/forms/{formId}',
  summary: S('Formulário de anamnese', 'Anamnesis form', 'Formulario de anamnesis'),
  permission: PERM.FORM_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ formId: zId() }),
  output: zFormDetail,
  handler: async (ctx, input) => detailOf(ctx, await loadForm(ctx, input.formId, { includeArchived: true })),
});

export const installForm = defineAction({
  ...base,
  id: 'anamnesis.forms.install',
  method: 'POST',
  path: '/anamnesis/forms/install',
  summary: S('Instalar modelo de anamnese', 'Install an anamnesis template', 'Instalar plantilla de anamnesis'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({ templateKey: zKey(), locale: zLocale().optional() }),
  output: zFormDetail,
  handler: async (ctx, input) => {
    const { form } = await installTemplate(ctx, input.templateKey, input.locale ?? (await orgLocale(ctx)));
    return detailOf(ctx, form);
  },
});

export const createForm = defineAction({
  ...base,
  id: 'anamnesis.forms.create',
  method: 'POST',
  path: '/anamnesis/forms',
  summary: S('Criar formulário de anamnese', 'Create an anamnesis form', 'Crear formulario de anamnesis'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({ name: zText(160).pipe(z.string().min(2)), locale: zLocale().optional(), sections: zSections.optional(), copyFromFormId: zId().optional() }),
  output: zFormDetail,
  handler: async (ctx, input) => {
    requireActor(ctx);
    const orgId = orgOf(ctx);
    let sections = input.sections;
    let locale = input.locale ?? (await orgLocale(ctx));
    if (!sections && input.copyFromFormId) {
      const src = await loadForm(ctx, input.copyFromFormId, { includeArchived: true });
      const v = (await versionsOf(ctx, [src.publishedVersionId ?? src.latestVersionId])).get((src.publishedVersionId ?? src.latestVersionId)!);
      if (!v) throw new AppError('not_found', { details: { resource: 'anamnesis_version' } });
      sections = v.sections;
      locale = v.locale;
    }
    if (!sections) throw new AppError('validation_failed', { details: { fields: { sections: 'validation.required' } } });
    const formId = newId();
    const versionId = newId();
    await ctx.tx.insert(anamnesisForms).values({ id: formId, organizationId: orgId, name: input.name });
    await ctx.tx.insert(anamnesisFormVersions).values({ id: versionId, formId, organizationId: orgId, number: 1, status: 'draft', locale, sections, contentHash: hashOf(sections) });
    const [form] = await ctx.tx.update(anamnesisForms).set({ latestVersionId: versionId }).where(eq(anamnesisForms.id, formId)).returning();
    await ctx.audit({ action: 'anamnesis.forms.create', targetType: 'anamnesis_form', targetId: formId, after: { name: input.name, copiedFrom: input.copyFromFormId ?? null, questions: countQuestions(sections) } });
    return detailOf(ctx, form!);
  },
});

export const saveFormDraft = defineAction({
  ...base,
  id: 'anamnesis.forms.save_draft',
  method: 'PUT',
  path: '/anamnesis/forms/{formId}/draft',
  summary: S('Salvar rascunho do formulário', 'Save the form draft', 'Guardar borrador del formulario'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ formId: zId(), name: zText(160).pipe(z.string().min(2)).optional(), sections: zSections }),
  output: zFormDetail,
  handler: async (ctx, input) => {
    const f = await loadForm(ctx, input.formId, { lock: true });
    const latest = f.latestVersionId ? (await versionsOf(ctx, [f.latestVersionId])).get(f.latestVersionId) : undefined;
    const sections = input.sections as AnamnesisSection[];
    const contentHash = hashOf(sections);
    if (latest?.status === 'draft') {
      await ctx.tx.update(anamnesisFormVersions).set({ sections, contentHash }).where(eq(anamnesisFormVersions.id, latest.id));
    } else {
      const id = newId();
      await ctx.tx.insert(anamnesisFormVersions).values({ id, formId: f.id, organizationId: f.organizationId, number: (latest?.number ?? 0) + 1, status: 'draft', locale: latest?.locale ?? (await orgLocale(ctx)), sections, contentHash });
      await ctx.tx.update(anamnesisForms).set({ latestVersionId: id }).where(eq(anamnesisForms.id, f.id));
    }
    if (input.name && input.name !== f.name) await ctx.tx.update(anamnesisForms).set({ name: input.name }).where(eq(anamnesisForms.id, f.id));
    await ctx.audit({ action: 'anamnesis.forms.save_draft', targetType: 'anamnesis_form', targetId: f.id, before: { name: f.name }, after: { name: input.name ?? f.name, contentHash, questions: countQuestions(sections) } });
    return detailOf(ctx, await loadForm(ctx, f.id));
  },
});

export const publishForm = defineAction({
  ...base,
  id: 'anamnesis.forms.publish',
  method: 'POST',
  path: '/anamnesis/forms/{formId}/publish',
  summary: S('Publicar nova versão do formulário', 'Publish the form’s new version', 'Publicar nueva versión del formulario'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ formId: zId(), contentHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  output: zFormDetail,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const f = await loadForm(ctx, input.formId, { lock: true });
    const draft = f.latestVersionId ? (await versionsOf(ctx, [f.latestVersionId])).get(f.latestVersionId) : undefined;
    if (!draft || draft.status !== 'draft') throw new AppError('conflict', { details: { reason: 'no_draft' } });
    // Publishes exactly what the person reviewed.
    if (draft.contentHash !== input.contentHash) throw new AppError('conflict', { details: { reason: 'content_changed' } });
    const now = ctx.services.now();
    if (f.publishedVersionId) await ctx.tx.update(anamnesisFormVersions).set({ status: 'superseded' }).where(eq(anamnesisFormVersions.id, f.publishedVersionId));
    await ctx.tx.update(anamnesisFormVersions).set({ status: 'published', publishedAt: now, publishedBy: actor.userId }).where(eq(anamnesisFormVersions.id, draft.id));
    await ctx.tx.update(anamnesisForms).set({ publishedVersionId: draft.id }).where(eq(anamnesisForms.id, f.id));
    await ctx.audit({ action: 'anamnesis.forms.publish', targetType: 'anamnesis_form', targetId: f.id, before: { publishedVersionId: f.publishedVersionId }, after: { publishedVersionId: draft.id, number: draft.number, contentHash: draft.contentHash } });
    return detailOf(ctx, await loadForm(ctx, f.id));
  },
});

export const discardFormDraft = defineAction({
  ...base,
  id: 'anamnesis.forms.discard_draft',
  method: 'POST',
  path: '/anamnesis/forms/{formId}/draft/discard',
  summary: S('Descartar rascunho do formulário', 'Discard the form draft', 'Descartar borrador del formulario'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ formId: zId() }),
  output: zFormDetail,
  handler: async (ctx, input) => {
    const f = await loadForm(ctx, input.formId, { lock: true });
    const draft = f.latestVersionId ? (await versionsOf(ctx, [f.latestVersionId])).get(f.latestVersionId) : undefined;
    if (!draft || draft.status !== 'draft') throw new AppError('conflict', { details: { reason: 'no_draft' } });
    if (!f.publishedVersionId) throw new AppError('conflict', { details: { reason: 'never_published' } });
    await ctx.tx.update(anamnesisFormVersions).set({ status: 'discarded' }).where(eq(anamnesisFormVersions.id, draft.id));
    await ctx.tx.update(anamnesisForms).set({ latestVersionId: f.publishedVersionId }).where(eq(anamnesisForms.id, f.id));
    await ctx.audit({ action: 'anamnesis.forms.discard_draft', targetType: 'anamnesis_form', targetId: f.id, before: { draftVersionId: draft.id } });
    return detailOf(ctx, await loadForm(ctx, f.id));
  },
});

export const setDefaultForm = defineAction({
  ...base,
  id: 'anamnesis.forms.set_default',
  method: 'POST',
  path: '/anamnesis/forms/{formId}/default',
  summary: S('Usar como anamnese padrão', 'Use as the default anamnesis', 'Usar como anamnesis predeterminada'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ formId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const f = await loadForm(ctx, input.formId, { lock: true });
    if (!f.publishedVersionId) throw new AppError('conflict', { details: { reason: 'never_published' } });
    await ctx.tx.update(anamnesisForms).set({ isDefault: false }).where(and(eq(anamnesisForms.organizationId, f.organizationId), eq(anamnesisForms.isDefault, true)));
    await ctx.tx.update(anamnesisForms).set({ isDefault: true }).where(eq(anamnesisForms.id, f.id));
    await ctx.audit({ action: 'anamnesis.forms.set_default', targetType: 'anamnesis_form', targetId: f.id, after: { isDefault: true } });
    return OK;
  },
});

export const archiveForm = defineAction({
  ...base,
  id: 'anamnesis.forms.archive',
  method: 'POST',
  path: '/anamnesis/forms/{formId}/archive',
  summary: S('Arquivar formulário de anamnese', 'Archive an anamnesis form', 'Archivar formulario de anamnesis'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ formId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const f = await loadForm(ctx, input.formId, { lock: true });
    await ctx.tx.update(anamnesisForms).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason, isDefault: false }).where(eq(anamnesisForms.id, f.id));
    await ctx.audit({ action: 'anamnesis.forms.archive', targetType: 'anamnesis_form', targetId: f.id, reason: input.reason, before: { isDefault: f.isDefault } });
    return OK;
  },
});

export const restoreForm = defineAction({
  ...base,
  id: 'anamnesis.forms.restore',
  method: 'POST',
  path: '/anamnesis/forms/{formId}/restore',
  summary: S('Restaurar formulário de anamnese', 'Restore an anamnesis form', 'Restaurar formulario de anamnesis'),
  permission: PERM.FORM_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ formId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const f = await loadForm(ctx, input.formId, { includeArchived: true, lock: true });
    if (!f.deletedAt) return OK;
    if (f.templateKey) {
      const [dup] = await ctx.tx.select({ id: anamnesisForms.id }).from(anamnesisForms).where(and(eq(anamnesisForms.organizationId, f.organizationId), eq(anamnesisForms.templateKey, f.templateKey), isNull(anamnesisForms.deletedAt)));
      if (dup) throw new AppError('already_exists', { details: { resource: 'anamnesis_form', formId: dup.id } });
    }
    await ctx.tx.update(anamnesisForms).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(anamnesisForms.id, f.id));
    await ctx.audit({ action: 'anamnesis.forms.restore', targetType: 'anamnesis_form', targetId: f.id });
    return OK;
  },
});

export const formActions = [listForms, getForm, installForm, createForm, saveFormDraft, publishForm, discardFormDraft, setDefaultForm, archiveForm, restoreForm];
