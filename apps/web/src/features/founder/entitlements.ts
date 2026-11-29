import type { MessageKey } from '@/i18n';

/**
 * The entitlement catalog as the plan editor shows it (mirrors packages/core entitlements/catalog.ts:
 * keys are the API's; labels live in this area's message catalog).
 */
export const MODULE_KEYS = [
  'module.studio_3d',
  'module.ar_live',
  'module.face_ai',
  'module.photo_ai',
  'module.beauty_plan',
  'module.passport',
  'module.secretary_ai',
  'module.care_ai',
  'module.voice_clinic',
  'module.emergency',
  'module.stock',
  'module.finance_ai',
  'module.marketing_ai',
  'module.copilot',
  'module.multi_units',
  'module.api',
] as const;

export const LIMIT_KEYS = [
  'limit.seats',
  'limit.units',
  'limit.active_patients',
  'limit.storage_gb',
  'limit.voice_minutes_month',
  'limit.reconstructions_3d_month',
  'limit.whatsapp_messages_month',
  'limit.ai_credits_month',
] as const;

export const WHATSAPP_PLATFORM = 'whatsapp.platform_number';
export const WHATSAPP_OWN = 'whatsapp.own_number';

export type ModuleKey = (typeof MODULE_KEYS)[number];
export type LimitKey = (typeof LIMIT_KEYS)[number];

export const MODULE_LABEL: Record<ModuleKey, MessageKey> = {
  'module.studio_3d': 'founder.ent.studio3d',
  'module.ar_live': 'founder.ent.arLive',
  'module.face_ai': 'founder.ent.faceAi',
  'module.photo_ai': 'founder.ent.photoAi',
  'module.beauty_plan': 'founder.ent.beautyPlan',
  'module.passport': 'founder.ent.passport',
  'module.secretary_ai': 'founder.ent.secretaryAi',
  'module.care_ai': 'founder.ent.careAi',
  'module.voice_clinic': 'founder.ent.voiceClinic',
  'module.emergency': 'founder.ent.emergency',
  'module.stock': 'founder.ent.stock',
  'module.finance_ai': 'founder.ent.financeAi',
  'module.marketing_ai': 'founder.ent.marketingAi',
  'module.copilot': 'founder.ent.copilot',
  'module.multi_units': 'founder.ent.multiUnits',
  'module.api': 'founder.ent.api',
};

export const LIMIT_LABEL: Record<LimitKey, { label: MessageKey; unit: MessageKey }> = {
  'limit.seats': { label: 'founder.ent.seats', unit: 'founder.ent.seatsUnit' },
  'limit.units': { label: 'founder.ent.units', unit: 'founder.ent.unitsUnit' },
  'limit.active_patients': { label: 'founder.ent.activePatients', unit: 'founder.ent.activePatientsUnit' },
  'limit.storage_gb': { label: 'founder.ent.storage', unit: 'founder.ent.storageUnit' },
  'limit.voice_minutes_month': { label: 'founder.ent.voice', unit: 'founder.ent.voiceUnit' },
  'limit.reconstructions_3d_month': { label: 'founder.ent.reconstructions', unit: 'founder.ent.reconstructionsUnit' },
  'limit.whatsapp_messages_month': { label: 'founder.ent.whatsappMessages', unit: 'founder.ent.whatsappMessagesUnit' },
  'limit.ai_credits_month': { label: 'founder.ent.aiCredits', unit: 'founder.ent.aiCreditsUnit' },
};

export function entitlementLabel(key: string): MessageKey | null {
  if (key in MODULE_LABEL) return MODULE_LABEL[key as ModuleKey];
  if (key in LIMIT_LABEL) return LIMIT_LABEL[key as LimitKey].label;
  if (key === WHATSAPP_PLATFORM) return 'founder.ent.whatsappPlatform';
  if (key === WHATSAPP_OWN) return 'founder.ent.whatsappOwn';
  return null;
}

/** The editable shape of a plan's entitlements. `null` limit = unlimited. */
export interface EntitlementDraft {
  modules: Record<ModuleKey, boolean>;
  limits: Record<LimitKey, number | null>;
  whatsapp: 'platform' | 'own';
}

export function draftFromEntitlements(list: readonly { key: string; enabled: boolean; limitValue: number | null }[]): EntitlementDraft {
  const by = new Map(list.map((e) => [e.key, e]));
  const modules = Object.fromEntries(MODULE_KEYS.map((k) => [k, by.get(k)?.enabled ?? false])) as Record<ModuleKey, boolean>;
  const limits = Object.fromEntries(
    LIMIT_KEYS.map((k) => {
      const e = by.get(k);
      // Absent or disabled = nothing included (0); enabled without a value = unlimited.
      return [k, !e || !e.enabled ? 0 : e.limitValue];
    }),
  ) as Record<LimitKey, number | null>;
  return { modules, limits, whatsapp: by.get(WHATSAPP_PLATFORM)?.enabled ? 'platform' : 'own' };
}

export function emptyDraft(): EntitlementDraft {
  return {
    modules: Object.fromEntries(MODULE_KEYS.map((k) => [k, false])) as Record<ModuleKey, boolean>,
    limits: Object.fromEntries(LIMIT_KEYS.map((k) => [k, 0])) as Record<LimitKey, number | null>,
    whatsapp: 'own',
  };
}

/** The API payload: every catalog key, so the plan always states each one explicitly. */
export function entitlementsFromDraft(d: EntitlementDraft): { key: string; enabled: boolean; limitValue: number | null }[] {
  return [
    ...MODULE_KEYS.map((k) => ({ key: k, enabled: d.modules[k], limitValue: null })),
    ...LIMIT_KEYS.map((k) => ({ key: k, enabled: true, limitValue: d.limits[k] })),
    // The clinic may always connect its own number; the platform number is the plan's choice.
    { key: WHATSAPP_OWN, enabled: true, limitValue: null },
    { key: WHATSAPP_PLATFORM, enabled: d.whatsapp === 'platform', limitValue: null },
  ];
}
