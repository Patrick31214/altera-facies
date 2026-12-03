import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { clinicalChecklistTemplates, newId, type ChecklistTemplateItem } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { S, isoOrNull, requireActor, zId, zIso } from '../shared';
import { clinicOf, orgOf, ownScope, unitScope } from './shared';

/**
 * The Clinical Checklist template: the items a session goes through before, during and after the
 * procedure. A unit may have its own template; otherwise the organization's applies; otherwise the
 * built-in one (the screen-4 checklist: anamnesis and allergies, medications, consent, standardized
 * photos, lots recorded, aftercare sent). Built-in items are translated by the interface from their key;
 * the clinic's own items carry the text the clinic wrote.
 */
const TAGS = ['sessions', 'clinical'];
export const CHECKLIST_PHASES = ['before', 'during', 'after'] as const;
export type ChecklistPhase = (typeof CHECKLIST_PHASES)[number];

/** The built-in items, in order (keys are stable: sessions store them). */
export const BUILTIN_CHECKLIST: readonly Omit<ChecklistTemplateItem, 'position' | 'label'>[] = [
  { key: 'anamnesis_reviewed', phase: 'before', required: true },
  { key: 'medications_checked', phase: 'before', required: true },
  { key: 'consent_signed', phase: 'before', required: true },
  { key: 'photos_before', phase: 'before', required: true },
  { key: 'hyaluronidase_checked', phase: 'before', required: false },
  { key: 'asepsis_done', phase: 'during', required: true },
  { key: 'lots_recorded', phase: 'during', required: true },
  { key: 'alert_signs_monitored', phase: 'during', required: true },
  { key: 'aftercare_given', phase: 'after', required: true },
  { key: 'care_followup_active', phase: 'after', required: false },
  { key: 'photos_after', phase: 'after', required: false },
  { key: 'return_scheduled', phase: 'after', required: false },
];
const BUILTIN_KEYS = new Set(BUILTIN_CHECKLIST.map((i) => i.key));

export function builtinTemplateItems(): ChecklistTemplateItem[] {
  return BUILTIN_CHECKLIST.map((i, position) => ({ ...i, label: null, position }));
}

const zKey = () => z.string().regex(/^[a-z][a-z0-9_]*$/).max(60);
const zItemIn = z.object({
  key: zKey(),
  phase: z.enum(CHECKLIST_PHASES),
  label: z.string().trim().min(2).max(160).nullish(),
  required: z.boolean().default(false),
});

export const zChecklistTemplate = z.object({
  /** Where the effective template comes from. */
  source: z.enum(['clinic', 'organization', 'builtin']),
  id: zId().nullable(),
  version: z.number().int(),
  items: z.array(z.object({ key: z.string(), phase: z.enum(CHECKLIST_PHASES), label: z.string().nullable(), required: z.boolean(), position: z.number().int(), builtin: z.boolean() })),
  updatedAt: zIso().nullable(),
  updatedBy: zId().nullable(),
});

type TemplateRow = typeof clinicalChecklistTemplates.$inferSelect;

function templateOut(source: 'clinic' | 'organization' | 'builtin', row: TemplateRow | null) {
  const items = row ? [...row.items].sort((a, b) => a.position - b.position) : builtinTemplateItems();
  return {
    source,
    id: row?.id ?? null,
    version: row?.version ?? 0,
    items: items.map((i) => ({ key: i.key, phase: i.phase, label: i.label, required: i.required, position: i.position, builtin: i.label === null && BUILTIN_KEYS.has(i.key) })),
    updatedAt: isoOrNull(row?.updatedAt),
    updatedBy: row?.updatedBy ?? null,
  };
}

async function templateAt(ctx: ActionContext, orgId: string, clinicId: string | null, lock = false): Promise<TemplateRow | null> {
  const q = ctx.tx
    .select()
    .from(clinicalChecklistTemplates)
    .where(and(eq(clinicalChecklistTemplates.organizationId, orgId), clinicId ? eq(clinicalChecklistTemplates.clinicId, clinicId) : isNull(clinicalChecklistTemplates.clinicId), isNull(clinicalChecklistTemplates.deletedAt)));
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

/** The template that applies to a unit (unit → organization → built-in). */
export async function effectiveChecklistTemplate(ctx: ActionContext, clinicId: string) {
  const orgId = orgOf(ctx);
  const unit = await templateAt(ctx, orgId, clinicId);
  if (unit) return templateOut('clinic', unit);
  const org = await templateAt(ctx, orgId, null);
  if (org) return templateOut('organization', org);
  return templateOut('builtin', null);
}

export const getChecklistTemplate = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'sessions.checklist_template.get',
  method: 'GET',
  path: '/checklist-template',
  summary: S('Modelo do Checklist Clínico da unidade', 'The unit’s Clinical Checklist template', 'Plantilla del Checklist Clínico de la unidad'),
  tags: TAGS,
  permission: 'clinical.session.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ level: z.enum(['effective', 'clinic', 'organization']).default('effective') }),
  output: zChecklistTemplate,
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    if (input.level === 'effective') return effectiveChecklistTemplate(ctx, clinicId);
    const row = await templateAt(ctx, orgOf(ctx), input.level === 'clinic' ? clinicId : null);
    return row ? templateOut(input.level, row) : templateOut('builtin', null);
  },
});

/** Validates a template: unique keys, the clinic's own items have a text, at most 30 items per phase. */
export function normalizeTemplateItems(items: readonly z.infer<typeof zItemIn>[]): ChecklistTemplateItem[] {
  const seen = new Set<string>();
  const perPhase: Record<string, number> = {};
  const out: ChecklistTemplateItem[] = [];
  items.forEach((i, position) => {
    if (seen.has(i.key)) throw new AppError('validation_failed', { details: { fields: { [`items.${position}.key`]: 'duplicate' } } });
    seen.add(i.key);
    perPhase[i.phase] = (perPhase[i.phase] ?? 0) + 1;
    if (perPhase[i.phase]! > 30) throw new AppError('validation_failed', { details: { fields: { [`items.${position}`]: 'too_many_in_phase' } } });
    const label = i.label?.trim() || null;
    if (!label && !BUILTIN_KEYS.has(i.key)) throw new AppError('validation_failed', { details: { fields: { [`items.${position}.label`]: 'validation.required' } } });
    out.push({ key: i.key, phase: i.phase, label, required: i.required, position });
  });
  if (out.length === 0) throw new AppError('validation_failed', { details: { fields: { items: 'validation.required' } } });
  return out;
}

export const updateChecklistTemplate = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'sessions.checklist_template.update',
  method: 'PUT',
  path: '/checklist-template',
  summary: S('Salvar o modelo do Checklist Clínico', 'Save the Clinical Checklist template', 'Guardar la plantilla del Checklist Clínico'),
  tags: TAGS,
  permission: 'clinical.checklist.manage',
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    /** `clinic`: this unit only; `organization`: the default of every unit without its own. */
    level: z.enum(['clinic', 'organization']),
    items: z.array(zItemIn).min(1).max(90),
    /** The version the person edited (optimistic concurrency); 0 when there was none yet. */
    version: z.number().int().min(0),
  }),
  output: zChecklistTemplate,
  handler: async (ctx, input) => {
    requireActor(ctx);
    const orgId = orgOf(ctx);
    const clinicId = input.level === 'clinic' ? clinicOf(ctx) : null;
    if (input.level === 'organization' && !ctx.perms!.can('clinical.checklist.manage', { kind: 'organization', orgId })) {
      throw new AppError('permission_denied', { details: { permission: 'clinical.checklist.manage', scope: 'organization' } });
    }
    const items = normalizeTemplateItems(input.items);
    const current = await templateAt(ctx, orgId, clinicId, true);
    if ((current?.version ?? 0) !== input.version) throw new AppError('conflict', { details: { version: current?.version ?? 0 } });
    const [row] = current
      ? await ctx.tx.update(clinicalChecklistTemplates).set({ items, version: current.version + 1 }).where(eq(clinicalChecklistTemplates.id, current.id)).returning()
      : await ctx.tx.insert(clinicalChecklistTemplates).values({ id: newId(), organizationId: orgId, clinicId, items }).returning();
    await ctx.audit({
      action: 'sessions.checklist_template.update',
      targetType: 'clinical_checklist_template',
      targetId: row!.id,
      before: current ? { version: current.version, items: current.items } : null,
      after: { version: row!.version, items, level: input.level },
    });
    return templateOut(input.level, row!);
  },
});

export const checklistActions = [getChecklistTemplate, updateChecklistTemplate];
