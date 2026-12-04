import { METER_KEYS as KEYS, type MeterKey } from '@af/config/meters';
import type { MessageKey, TFunction } from '@/i18n';

/** Usage meters: the platform's single list (`@af/config/meters`, also read by packages/core); '*' is "all meters". */
export const METER_KEYS: readonly MeterKey[] = KEYS;

/** Every meter has a label (the type refuses a missing one). */
export const METER_LABEL: Readonly<Record<MeterKey | '*', MessageKey>> = {
  '*': 'founder.meter.all',
  'whatsapp.message.marketing': 'founder.meter.waMarketing',
  'whatsapp.message.utility': 'founder.meter.waUtility',
  'whatsapp.message.authentication': 'founder.meter.waAuthentication',
  'whatsapp.message.service': 'founder.meter.waService',
  'marketing.email': 'founder.meter.marketingEmail',
  'ai.credit': 'founder.meter.aiCredit',
  'face3d.reconstruction': 'founder.meter.reconstruction',
  'ai.tokens.input': 'founder.meter.aiTokensInput',
  'ai.tokens.output': 'founder.meter.aiTokensOutput',
  'ai.tokens.cache_read': 'founder.meter.aiTokensCacheRead',
  'ai.tokens.cache_write': 'founder.meter.aiTokensCacheWrite',
  'speech.transcription': 'founder.meter.speechTranscription',
  'esign.patient_otp': 'founder.meter.esignPatientOtp',
  'esign.icp_signature': 'founder.meter.esignIcp',
  'face_ai.analysis': 'founder.meter.faceAiAnalysis',
};

const MESSAGE: readonly [MessageKey, MessageKey] = ['founder.meter.unitMessage', 'founder.meter.unitMessages'];
const TOKEN: readonly [MessageKey, MessageKey] = ['founder.meter.unitToken', 'founder.meter.unitTokens'];

/** Every meter has a unit, singular and plural (the type refuses a missing one). */
export const METER_UNIT: Readonly<Record<MeterKey, readonly [MessageKey, MessageKey]>> = {
  'whatsapp.message.marketing': MESSAGE,
  'whatsapp.message.utility': MESSAGE,
  'whatsapp.message.authentication': MESSAGE,
  'whatsapp.message.service': MESSAGE,
  'marketing.email': ['founder.meter.unitEmail', 'founder.meter.unitEmails'],
  'ai.credit': ['founder.meter.unitCredit', 'founder.meter.unitCredits'],
  'face3d.reconstruction': ['founder.meter.unitReconstruction', 'founder.meter.unitReconstructions'],
  'ai.tokens.input': TOKEN,
  'ai.tokens.output': TOKEN,
  'ai.tokens.cache_read': TOKEN,
  'ai.tokens.cache_write': TOKEN,
  'speech.transcription': ['founder.meter.unitAudioSecond', 'founder.meter.unitAudioSeconds'],
  'esign.patient_otp': ['founder.meter.unitCode', 'founder.meter.unitCodes'],
  'esign.icp_signature': ['founder.meter.unitSignature', 'founder.meter.unitSignatures'],
  'face_ai.analysis': ['founder.meter.unitAnalysis', 'founder.meter.unitAnalyses'],
};

const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

export function meterLabel(t: TFunction, key: string): string {
  return own(METER_LABEL, key) ? t(METER_LABEL[key as MeterKey]) : key;
}

/** The meter's unit, singular for a quantity of 1 ("mensagem") and plural otherwise ("mensagens"). */
export function meterUnit(t: TFunction, key: string, quantity = 1): string {
  if (!own(METER_UNIT, key)) return '';
  const k = METER_UNIT[key as MeterKey];
  return t(quantity === 1 ? k[0] : k[1]);
}

/** "R$ 0,06 por mensagem" or "R$ 4,00 por 1.000 mensagens". */
export function pricePer(t: TFunction, key: string, price: string, perQuantity: number, qty: string): string {
  return perQuantity === 1 ? t('founder.spend.perUnit', { price, unit: meterUnit(t, key) }) : t('founder.spend.perQty', { price, qty, unit: meterUnit(t, key, perQuantity) });
}
