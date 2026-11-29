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

const METER_UNIT: Record<string, MessageKey> = {
  'whatsapp.message.marketing': 'founder.meter.unitMessage',
  'whatsapp.message.utility': 'founder.meter.unitMessage',
  'whatsapp.message.authentication': 'founder.meter.unitMessage',
  'whatsapp.message.service': 'founder.meter.unitMessage',
  'ai.credit': 'founder.meter.unitCredit',
  'face3d.reconstruction': 'founder.meter.unitReconstruction',
};

export function meterLabel(t: TFunction, key: string): string {
  const k = METER_LABEL[key];
  return k ? t(k) : key;
}

export function meterUnit(t: TFunction, key: string): string {
  const k = METER_UNIT[key];
  return k ? t(k) : '';
}
