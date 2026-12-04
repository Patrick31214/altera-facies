import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { marketingSettings, newId, type Tx } from '@af/db';
import { defineAction } from '../../actions/define';
import { orgOf } from '../clinical/shared';
import { iso, S, zId, zIso } from '../shared';
import { MARKETING_PERMISSIONS as PERM } from './permissions';

/**
 * The organization's marketing settings: when a patient is due for a maintenance session (days
 * per procedure category, with overrides per procedure), the hours campaigns may be sent in (quiet
 * hours outside them, in each unit's time zone), the sending rate, the frequency cap per patient
 * and the attribution window for bookings. Defaults apply until someone saves them.
 */
export const TAGS = ['marketing'];
export const PROCEDURE_CATEGORIES = ['toxin', 'filler', 'biostimulator', 'skin', 'thread', 'peel', 'laser', 'consultation', 'follow_up', 'other'] as const;
export type ProcedureCategory = (typeof PROCEDURE_CATEGORIES)[number];

export interface MarketingSettingsView {
  readonly categoryIntervals: Partial<Record<ProcedureCategory, number>>;
  readonly procedureIntervals: Record<string, number>;
  /** 0 = Sunday … 6 = Saturday. */
  readonly sendDays: number[];
  readonly sendFrom: string;
  readonly sendUntil: string;
  readonly ratePerMinute: number;
  readonly frequencyCapDays: number;
  readonly attributionDays: number;
  readonly updatedAt: string | null;
}

/** Common maintenance rhythms (toxin about every 4 months; fillers and biostimulators yearly). */
export const DEFAULT_CATEGORY_INTERVALS: Partial<Record<ProcedureCategory, number>> = { toxin: 120, filler: 365, biostimulator: 365 };

export const DEFAULT_SETTINGS: MarketingSettingsView = {
  categoryIntervals: DEFAULT_CATEGORY_INTERVALS,
  procedureIntervals: {},
  sendDays: [1, 2, 3, 4, 5, 6],
  sendFrom: '09:00',
  sendUntil: '20:00',
  ratePerMinute: 30,
  frequencyCapDays: 7,
  attributionDays: 14,
  updatedAt: null,
};

const hhmm = (t: string) => t.slice(0, 5);

export async function loadMarketingSettings(tx: Tx, orgId: string): Promise<MarketingSettingsView> {
  const [s] = await tx.select().from(marketingSettings).where(and(eq(marketingSettings.organizationId, orgId), isNull(marketingSettings.deletedAt)));
  if (!s) return DEFAULT_SETTINGS;
  return {
    categoryIntervals: s.categoryIntervals,
    procedureIntervals: s.procedureIntervals,
    sendDays: [...s.sendDays].sort(),
    sendFrom: hhmm(s.sendFrom),
    sendUntil: hhmm(s.sendUntil),
    ratePerMinute: s.ratePerMinute,
    frequencyCapDays: s.frequencyCapDays,
    attributionDays: s.attributionDays,
    updatedAt: iso(s.updatedAt),
  };
}

const zDays = z.number().int().min(7).max(1095);
const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const zSettings = z.object({
  categoryIntervals: z.partialRecord(z.enum(PROCEDURE_CATEGORIES), zDays),
  procedureIntervals: z.record(zId(), zDays),
  sendDays: z.array(z.number().int().min(0).max(6)),
  sendFrom: zTime,
  sendUntil: zTime,
  ratePerMinute: z.number().int(),
  frequencyCapDays: z.number().int(),
  attributionDays: z.number().int(),
  updatedAt: zIso().nullable(),
});

const base = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const };

export const getSettings = defineAction({
  ...base,
  id: 'marketing.settings.get',
  method: 'GET',
  path: '/marketing/settings',
  summary: S('Configurações de marketing', 'Marketing settings', 'Configuración de marketing'),
  permission: PERM.INSIGHT_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zSettings,
  handler: async (ctx) => loadMarketingSettings(ctx.tx, orgOf(ctx)),
});

export const updateSettings = defineAction({
  ...base,
  id: 'marketing.settings.update',
  method: 'PUT',
  path: '/marketing/settings',
  summary: S('Salvar configurações de marketing', 'Save marketing settings', 'Guardar configuración de marketing'),
  permission: PERM.SETTINGS_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z
    .object({
      categoryIntervals: z.partialRecord(z.enum(PROCEDURE_CATEGORIES), zDays),
      procedureIntervals: z.record(zId(), zDays).refine((r) => Object.keys(r).length <= 200, 'validation.too_many'),
      sendDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      sendFrom: zTime,
      sendUntil: zTime,
      ratePerMinute: z.number().int().min(1).max(600),
      frequencyCapDays: z.number().int().min(0).max(90),
      attributionDays: z.number().int().min(1).max(90),
    })
    .refine((v) => v.sendUntil > v.sendFrom, { path: ['sendUntil'], message: 'validation.after_start' }),
  output: zSettings,
  handler: async (ctx, input) => {
    const orgId = orgOf(ctx);
    const before = await loadMarketingSettings(ctx.tx, orgId);
    const values = { ...input, sendDays: [...new Set(input.sendDays)].sort() };
    const [existing] = await ctx.tx.select({ id: marketingSettings.id }).from(marketingSettings).where(and(eq(marketingSettings.organizationId, orgId), isNull(marketingSettings.deletedAt))).for('update');
    if (existing) await ctx.tx.update(marketingSettings).set(values).where(eq(marketingSettings.id, existing.id));
    else await ctx.tx.insert(marketingSettings).values({ id: newId(), organizationId: orgId, ...values });
    const after = await loadMarketingSettings(ctx.tx, orgId);
    await ctx.audit({ action: 'marketing.settings.update', targetType: 'marketing_settings', targetId: existing?.id ?? null, before: { ...before, updatedAt: undefined }, after: { ...after, updatedAt: undefined } });
    return after;
  },
});

export const settingsActions = [getSettings, updateSettings];
