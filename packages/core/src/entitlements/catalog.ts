import { L, registerMessages, type LocalizedText } from '../i18n/index';

/**
 * What a plan includes. Modules are switches; limits are numbers (null = unlimited).
 * Every module checks its entitlement through `resolveEntitlements` (default deny:
 * an organization without a live subscription has nothing enabled).
 */
export interface EntitlementDefinition {
  readonly key: string;
  readonly kind: 'module' | 'limit' | 'option';
  readonly label: LocalizedText;
  readonly unit?: LocalizedText;
}

export const ENTITLEMENTS: readonly EntitlementDefinition[] = [
  { key: 'module.studio_3d', kind: 'module', label: L('Anatomia 3D', '3D anatomy', 'Anatomía 3D') },
  { key: 'module.ar_live', kind: 'module', label: L('AR ao vivo', 'Live AR', 'AR en vivo') },
  { key: 'module.face_ai', kind: 'module', label: L('Face AI', 'Face AI', 'Face AI') },
  { key: 'module.photo_ai', kind: 'module', label: L('Photo AI', 'Photo AI', 'Photo AI') },
  { key: 'module.beauty_plan', kind: 'module', label: L('Beauty Plan', 'Beauty Plan', 'Beauty Plan') },
  { key: 'module.passport', kind: 'module', label: L('Passaporte', 'Passport', 'Pasaporte') },
  { key: 'module.secretary_ai', kind: 'module', label: L('Secretary AI', 'Secretary AI', 'Secretary AI') },
  { key: 'module.care_ai', kind: 'module', label: L('Care AI', 'Care AI', 'Care AI') },
  { key: 'module.voice_clinic', kind: 'module', label: L('Voice Clinic', 'Voice Clinic', 'Voice Clinic') },
  { key: 'module.emergency', kind: 'module', label: L('Emergência', 'Emergency', 'Emergencia') },
  { key: 'module.stock', kind: 'module', label: L('Estoque e compras', 'Stock and purchasing', 'Inventario y compras') },
  { key: 'module.finance_ai', kind: 'module', label: L('Finance AI', 'Finance AI', 'Finance AI') },
  { key: 'module.marketing_ai', kind: 'module', label: L('Marketing AI', 'Marketing AI', 'Marketing AI') },
  { key: 'module.copilot', kind: 'module', label: L('Copilot', 'Copilot', 'Copilot') },
  { key: 'module.multi_units', kind: 'module', label: L('Multiunidades', 'Multiple units', 'Multiunidades') },
  { key: 'module.api', kind: 'module', label: L('API', 'API', 'API') },
  { key: 'limit.seats', kind: 'limit', label: L('Profissionais', 'Professionals', 'Profesionales'), unit: L('profissionais', 'professionals', 'profesionales') },
  { key: 'limit.units', kind: 'limit', label: L('Unidades', 'Units', 'Unidades'), unit: L('unidades', 'units', 'unidades') },
  { key: 'limit.active_patients', kind: 'limit', label: L('Pacientes ativos', 'Active patients', 'Pacientes activos'), unit: L('pacientes', 'patients', 'pacientes') },
  { key: 'limit.storage_gb', kind: 'limit', label: L('Armazenamento', 'Storage', 'Almacenamiento'), unit: L('GB', 'GB', 'GB') },
  { key: 'limit.voice_minutes_month', kind: 'limit', label: L('IA por voz', 'Voice AI', 'IA por voz'), unit: L('min/mês', 'min/month', 'min/mes') },
  { key: 'limit.reconstructions_3d_month', kind: 'limit', label: L('Reconstruções 3D', '3D reconstructions', 'Reconstrucciones 3D'), unit: L('por mês', 'per month', 'por mes') },
  { key: 'limit.whatsapp_messages_month', kind: 'limit', label: L('Mensagens de WhatsApp incluídas', 'Included WhatsApp messages', 'Mensajes de WhatsApp incluidos'), unit: L('mensagens/mês', 'messages/month', 'mensajes/mes') },
  { key: 'limit.ai_credits_month', kind: 'limit', label: L('Créditos de IA incluídos', 'Included AI credits', 'Créditos de IA incluidos'), unit: L('créditos/mês', 'credits/month', 'créditos/mes') },
  { key: 'whatsapp.platform_number', kind: 'option', label: L('WhatsApp incluído pela plataforma', 'WhatsApp provided by the platform', 'WhatsApp incluido por la plataforma') },
  { key: 'whatsapp.own_number', kind: 'option', label: L('Clínica conecta o próprio número', 'Clinic connects its own number', 'La clínica conecta su propio número') },
];

export const ENTITLEMENT_KEYS = ENTITLEMENTS.map((e) => e.key) as [string, ...string[]];
const BY_KEY = new Map(ENTITLEMENTS.map((e) => [e.key, e]));

export function entitlementDefinition(key: string): EntitlementDefinition | undefined {
  return BY_KEY.get(key);
}

registerMessages(Object.fromEntries(ENTITLEMENTS.map((e) => [`entitlements.${e.key}`, e.label])));
