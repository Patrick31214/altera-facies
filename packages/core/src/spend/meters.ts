import { L, registerMessages, type LocalizedText } from '../i18n/index';

/**
 * Usage meters: everything that costs money is metered under one of these keys (law 15).
 * Prices are configured by the Founder per meter (usage_prices); later builds record usage.
 */
export interface MeterDefinition {
  readonly key: string;
  readonly unit: LocalizedText;
  readonly label: LocalizedText;
}

export const METERS: readonly MeterDefinition[] = [
  { key: 'whatsapp.message.marketing', label: L('WhatsApp · marketing', 'WhatsApp · marketing', 'WhatsApp · marketing'), unit: L('mensagem', 'message', 'mensaje') },
  { key: 'whatsapp.message.utility', label: L('WhatsApp · utilidade', 'WhatsApp · utility', 'WhatsApp · utilidad'), unit: L('mensagem', 'message', 'mensaje') },
  { key: 'whatsapp.message.authentication', label: L('WhatsApp · autenticação', 'WhatsApp · authentication', 'WhatsApp · autenticación'), unit: L('mensagem', 'message', 'mensaje') },
  { key: 'whatsapp.message.service', label: L('WhatsApp · atendimento', 'WhatsApp · service', 'WhatsApp · atención'), unit: L('mensagem', 'message', 'mensaje') },
  { key: 'ai.credit', label: L('IA · créditos', 'AI · credits', 'IA · créditos'), unit: L('crédito', 'credit', 'crédito') },
  { key: 'face3d.reconstruction', label: L('Reconstrução 3D', '3D reconstruction', 'Reconstrucción 3D'), unit: L('reconstrução', 'reconstruction', 'reconstrucción') },
];

export const METER_KEYS = METERS.map((m) => m.key) as [string, ...string[]];

export function isMeter(key: string): boolean {
  return METERS.some((m) => m.key === key);
}

registerMessages(Object.fromEntries(METERS.map((m) => [`meters.${m.key}`, m.label])));
