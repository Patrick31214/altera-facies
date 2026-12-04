import type { AnamnesisAlertRule, AnamnesisQuestion, AnamnesisSection } from '@af/db';

/**
 * Answer values by question kind, their validation against a form version, and what a completed
 * answer set derives: the patient's alerts and the header flags (screen 4).
 */
export type AnswerValue = boolean | string | number | string[] | null;
export interface Answer {
  value: AnswerValue;
  details?: string | null;
}
export type Answers = Record<string, Answer>;

export const questionsOf = (sections: readonly AnamnesisSection[]): AnamnesisQuestion[] => sections.flatMap((s) => s.questions);

const isAnswered = (q: AnamnesisQuestion, a: Answer | undefined): boolean => {
  if (!a || a.value === null || a.value === undefined) return false;
  if (q.kind === 'multi') return Array.isArray(a.value) && a.value.length > 0;
  if (typeof a.value === 'string') return a.value.trim().length > 0;
  return true;
};

/** Field errors (question id → message key) for values of the wrong shape; unknown ids are refused. */
export function shapeErrors(sections: readonly AnamnesisSection[], answers: Answers): Record<string, string> {
  const errors: Record<string, string> = {};
  const byId = new Map(questionsOf(sections).map((q) => [q.id, q]));
  for (const [id, a] of Object.entries(answers)) {
    const q = byId.get(id);
    if (!q) {
      errors[id] = 'validation.unknown_question';
      continue;
    }
    const v = a.value;
    if (v === null) continue;
    const ok =
      q.kind === 'yes_no'
        ? typeof v === 'boolean'
        : q.kind === 'number'
          ? typeof v === 'number' && Number.isFinite(v)
          : q.kind === 'date'
            ? typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
            : q.kind === 'single'
              ? typeof v === 'string' && !!q.options?.some((o) => o.id === v)
              : q.kind === 'multi'
                ? Array.isArray(v) && v.every((x) => q.options?.some((o) => o.id === x)) && new Set(v).size === v.length
                : typeof v === 'string' && v.length <= (q.kind === 'long_text' ? 4000 : 500);
    if (!ok) errors[id] = 'validation.invalid';
    if (a.details !== undefined && a.details !== null && (typeof a.details !== 'string' || a.details.length > 1000)) errors[id] = 'validation.invalid';
  }
  return errors;
}

/** Required questions without an answer (question id → "validation.required"). */
export function missingRequired(sections: readonly AnamnesisSection[], answers: Answers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of questionsOf(sections)) if (q.required && !isAnswered(q, answers[q.id])) out[q.id] = 'validation.required';
  return out;
}

export const answeredCount = (sections: readonly AnamnesisSection[], answers: Answers) => questionsOf(sections).filter((q) => isAnswered(q, answers[q.id])).length;

const matches = (rule: { when: boolean | string }, a: Answer | undefined): boolean => {
  if (!a || a.value === null) return false;
  if (Array.isArray(a.value)) return typeof rule.when === 'string' && a.value.includes(rule.when);
  return a.value === rule.when;
};

export interface DerivedAlert {
  readonly questionId: string;
  readonly rule: AnamnesisAlertRule;
  /** "Tem alguma alergia…? — Dipirona" */
  readonly description: string;
}

/** The alerts a completed answer set raises. */
export function derivedAlerts(sections: readonly AnamnesisSection[], answers: Answers): DerivedAlert[] {
  const out: DerivedAlert[] = [];
  for (const q of questionsOf(sections)) {
    if (!q.alert || !matches(q.alert, answers[q.id])) continue;
    const extra = answers[q.id]?.details?.trim();
    out.push({ questionId: q.id, rule: q.alert, description: extra ? `${q.label} — ${extra}` : q.label });
  }
  return out;
}

/** Header flags: for every question carrying a flag, whether its answer raised it (answered questions only). */
export function derivedFlags(sections: readonly AnamnesisSection[], answers: Answers): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const q of questionsOf(sections)) {
    const flag = q.alert?.flag ?? q.flag;
    if (!flag || !isAnswered(q, answers[q.id])) continue;
    flags[flag] = q.alert ? matches(q.alert, answers[q.id]) : true;
  }
  return flags;
}

/** Drops details that do not apply (the main answer no longer matches) and empty answers. */
export function normalizeAnswers(sections: readonly AnamnesisSection[], answers: Answers): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const q of questionsOf(sections)) {
    const a = answers[q.id];
    if (!a || a.value === null || a.value === undefined) continue;
    const value = typeof a.value === 'string' ? a.value.trim() : a.value;
    if (value === '') continue;
    const keepDetails = q.details && matches(q.details, { value }) && a.details?.trim();
    out[q.id] = keepDetails ? { value, details: a.details!.trim() } : { value };
  }
  return out;
}
