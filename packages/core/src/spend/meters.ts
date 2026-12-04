import { METER_KEYS as KEYS, type MeterKey } from '@af/config/meters';
import { L, registerMessages, type LocalizedText } from '../i18n/index';

/**
 * Usage meters: everything that costs money is metered under one of these keys (law 15).
 * Prices are configured by the Founder per meter (usage_prices); later builds record usage.
 * The keys live in `@af/config/meters` (shared with the Founder's Spend screen); every key needs its labels here.
 */
export interface MeterDefinition {
  readonly key: MeterKey;
  readonly unit: LocalizedText;
  readonly label: LocalizedText;
}

const DEFINITIONS: Record<MeterKey, Omit<MeterDefinition, 'key'>> = {
  'whatsapp.message.marketing': { label: L('WhatsApp · marketing', 'WhatsApp · marketing', 'WhatsApp · marketing'), unit: L('mensagem', 'message', 'mensaje') },
  'whatsapp.message.utility': { label: L('WhatsApp · utilidade', 'WhatsApp · utility', 'WhatsApp · utilidad'), unit: L('mensagem', 'message', 'mensaje') },
  'whatsapp.message.authentication': { label: L('WhatsApp · autenticação', 'WhatsApp · authentication', 'WhatsApp · autenticación'), unit: L('mensagem', 'message', 'mensaje') },
  'whatsapp.message.service': { label: L('WhatsApp · atendimento', 'WhatsApp · service', 'WhatsApp · atención'), unit: L('mensagem', 'message', 'mensaje') },
  'marketing.email': { label: L('Marketing · e-mail', 'Marketing · e-mail', 'Marketing · correo'), unit: L('e-mail', 'e-mail', 'correo') },
  'ai.credit': { label: L('IA · créditos', 'AI · credits', 'IA · créditos'), unit: L('crédito', 'credit', 'crédito') },
  'face3d.reconstruction': { label: L('Reconstrução 3D', '3D reconstruction', 'Reconstrucción 3D'), unit: L('reconstrução', 'reconstruction', 'reconstrucción') },
  // Build 2: the AI engine meters every model call by tokens (prices per quantity set by the Founder).
  'ai.tokens.input': { label: L('IA · tokens de entrada', 'AI · input tokens', 'IA · tokens de entrada'), unit: L('token', 'token', 'token') },
  'ai.tokens.output': { label: L('IA · tokens de saída', 'AI · output tokens', 'IA · tokens de salida'), unit: L('token', 'token', 'token') },
  'ai.tokens.cache_read': { label: L('IA · tokens lidos do cache', 'AI · cache-read tokens', 'IA · tokens leídos de caché'), unit: L('token', 'token', 'token') },
  'ai.tokens.cache_write': { label: L('IA · tokens gravados no cache', 'AI · cache-write tokens', 'IA · tokens escritos en caché'), unit: L('token', 'token', 'token') },
  'speech.transcription': { label: L('Transcrição de voz', 'Speech transcription', 'Transcripción de voz'), unit: L('segundo de áudio', 'audio second', 'segundo de audio') },
  'esign.patient_otp': { label: L('Assinatura · código ao paciente', 'Signature · patient code', 'Firma · código al paciente'), unit: L('código', 'code', 'código') },
  'esign.icp_signature': { label: L('Assinatura ICP-Brasil', 'ICP-Brasil signature', 'Firma ICP-Brasil'), unit: L('assinatura', 'signature', 'firma') },
  // Build 3B · Face AI and Photo AI analyses on the face engine (CPU on our servers).
  'face_ai.analysis': { label: L('Face AI · análise', 'Face AI · analysis', 'Face AI · análisis'), unit: L('análise', 'analysis', 'análisis') },
};

export const METERS: readonly MeterDefinition[] = KEYS.map((key) => ({ key, ...DEFINITIONS[key] }));

export const METER_KEYS = [...KEYS] as [MeterKey, ...MeterKey[]];

export function isMeter(key: string): boolean {
  return METERS.some((m) => m.key === key);
}

registerMessages(Object.fromEntries(METERS.map((m) => [`meters.${m.key}`, m.label])));
