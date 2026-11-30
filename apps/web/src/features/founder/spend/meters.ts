import type { MessageKey, TFunction } from '@/i18n';

/** Usage meters (mirrors packages/core spend/meters.ts); '*' is "all meters". */
export const METER_KEYS = [
  'whatsapp.message.marketing',
  'whatsapp.message.utility',
  'whatsapp.message.authentication',
  'whatsapp.message.service',
  'ai.credit',
  'face3d.reconstruction',
] as const;

const METER_LABEL: Record<string, MessageKey> = {
  '*': 'founder.meter.all',
  'whatsapp.message.marketing': 'founder.meter.waMarketing',
  'whatsapp.message.utility': 'founder.meter.waUtility',
  'whatsapp.message.authentication': 'founder.meter.waAuthentication',
  'whatsapp.message.service': 'founder.meter.waService',
  'ai.credit': 'founder.meter.aiCredit',
  'face3d.reconstruction': 'founder.meter.reconstruction',
};

const METER_UNIT: Record<string, [MessageKey, MessageKey]> = {
  'whatsapp.message.marketing': ['founder.meter.unitMessage', 'founder.meter.unitMessages'],
  'whatsapp.message.utility': ['founder.meter.unitMessage', 'founder.meter.unitMessages'],
  'whatsapp.message.authentication': ['founder.meter.unitMessage', 'founder.meter.unitMessages'],
  'whatsapp.message.service': ['founder.meter.unitMessage', 'founder.meter.unitMessages'],
  'ai.credit': ['founder.meter.unitCredit', 'founder.meter.unitCredits'],
  'face3d.reconstruction': ['founder.meter.unitReconstruction', 'founder.meter.unitReconstructions'],
};

export function meterLabel(t: TFunction, key: string): string {
  const k = METER_LABEL[key];
  return k ? t(k) : key;
}

/** The meter's unit, singular for a quantity of 1 ("mensagem") and plural otherwise ("mensagens"). */
export function meterUnit(t: TFunction, key: string, quantity = 1): string {
  const k = METER_UNIT[key];
  return k ? t(quantity === 1 ? k[0] : k[1]) : '';
}

/** "R$ 0,06 por mensagem" or "R$ 4,00 por 1.000 mensagens". */
export function pricePer(t: TFunction, key: string, price: string, perQuantity: number, qty: string): string {
  return perQuantity === 1 ? t('founder.spend.perUnit', { price, unit: meterUnit(t, key) }) : t('founder.spend.perQty', { price, qty, unit: meterUnit(t, key, perQuantity) });
}
