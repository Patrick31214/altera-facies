import type { MessageKey, TFunction } from '@/i18n';

/** Built-in checklist items (the server's BUILTIN_CHECKLIST keys) and their catalog texts. */
export const BUILTIN_LABELS: Readonly<Record<string, MessageKey>> = {
  anamnesis_reviewed: 'sessions.checklist.item.anamnesis_reviewed',
  medications_checked: 'sessions.checklist.item.medications_checked',
  consent_signed: 'sessions.checklist.item.consent_signed',
  photos_before: 'sessions.checklist.item.photos_before',
  hyaluronidase_checked: 'sessions.checklist.item.hyaluronidase_checked',
  asepsis_done: 'sessions.checklist.item.asepsis_done',
  lots_recorded: 'sessions.checklist.item.lots_recorded',
  alert_signs_monitored: 'sessions.checklist.item.alert_signs_monitored',
  aftercare_given: 'sessions.checklist.item.aftercare_given',
  care_followup_active: 'sessions.checklist.item.care_followup_active',
  photos_after: 'sessions.checklist.item.photos_after',
  return_scheduled: 'sessions.checklist.item.return_scheduled',
};

/** The text of an item: the clinic's own, the catalog's for built-in keys, or the key made readable. */
export function checklistLabel(t: TFunction, item: { key: string; label: string | null }): string {
  if (item.label) return item.label;
  const key = BUILTIN_LABELS[item.key];
  if (key) return t(key);
  const words = item.key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
