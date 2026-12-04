import type { TFunction } from '@/i18n';
import type { Answer, AnamnesisQuestion } from './types';

/** An answer as text, in the form's own words (option labels, "Sim"/"Não"), or null when empty. */
export function answerText(t: TFunction, q: AnamnesisQuestion, a: Answer | undefined, formatDate: (d: string) => string): string | null {
  if (!a || a.value === null || a.value === undefined || a.value === '') return null;
  const v = a.value;
  let main: string;
  if (typeof v === 'boolean') main = v ? t('patients.anamnesis.yes') : t('patients.anamnesis.no');
  else if (Array.isArray(v)) {
    if (v.length === 0) return null;
    main = v.map((id) => q.options?.find((o) => o.id === id)?.label ?? id).join(', ');
  } else if (q.kind === 'single') main = q.options?.find((o) => o.id === v)?.label ?? String(v);
  else if (q.kind === 'date' && typeof v === 'string') main = formatDate(`${v}T12:00:00Z`);
  else main = String(v);
  return a.details ? `${main} — ${a.details}` : main;
}
