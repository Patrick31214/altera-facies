/**
 * The keys of every usage meter (law 15: everything that costs money is metered under one of these keys).
 * The single list both sides read: `@af/core` defines each meter's labels and units for these keys (and its
 * types refuse a key without a definition), and the Founder's Spend screen lists exactly these meters (its
 * types refuse a key without a label). Add a meter here first; the compilers then point at every missing piece.
 */
export const METER_KEYS = [
  'whatsapp.message.marketing',
  'whatsapp.message.utility',
  'whatsapp.message.authentication',
  'whatsapp.message.service',
  'marketing.email',
  'ai.credit',
  'face3d.reconstruction',
  'ai.tokens.input',
  'ai.tokens.output',
  'ai.tokens.cache_read',
  'ai.tokens.cache_write',
  'speech.transcription',
  'esign.patient_otp',
  'esign.icp_signature',
  'face_ai.analysis',
] as const;

export type MeterKey = (typeof METER_KEYS)[number];

export function isMeterKey(key: string): key is MeterKey {
  return (METER_KEYS as readonly string[]).includes(key);
}
