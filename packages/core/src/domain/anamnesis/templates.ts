import type { AnamnesisQuestion, AnamnesisSection } from '@af/db';
import type { Locale } from '../../i18n/index';

/**
 * Built-in anamnesis templates the organization installs (and may then copy and edit as its own
 * version). Texts exist in every supported language; an installed copy is frozen in the language
 * chosen at install time. The alert rules feed the patient's alerts (allergies, contraindications)
 * shown before any procedure, and the header flags (screen 4: "sem alergias", "não gestante"…).
 */
type T = Readonly<Record<Locale, string>>;
const t = (pt: string, en: string, es: string): T => ({ 'pt-BR': pt, en, es });

interface QuestionDef extends Omit<AnamnesisQuestion, 'label' | 'help' | 'options' | 'details'> {
  readonly label: T;
  readonly help?: T;
  readonly options?: readonly { readonly id: string; readonly label: T }[];
  readonly details?: { readonly when: boolean | string; readonly label: T };
}
interface SectionDef {
  readonly id: string;
  readonly title: T;
  readonly questions: readonly QuestionDef[];
}
export interface TemplateDef {
  readonly key: string;
  readonly name: T;
  readonly description: T;
  readonly version: number;
  readonly sections: readonly SectionDef[];
}

const which = t('Quais?', 'Which ones?', '¿Cuáles?');
const details = t('Detalhes', 'Details', 'Detalles');

const HOF: TemplateDef = {
  key: 'hof_facial',
  version: 1,
  name: t('Anamnese HOF (harmonização facial)', 'Facial aesthetics anamnesis', 'Anamnesis de estética facial'),
  description: t(
    'Saúde geral, alergias, medicamentos, gestação, histórico estético, hábitos e objetivos.',
    'General health, allergies, medications, pregnancy, aesthetic history, habits and goals.',
    'Salud general, alergias, medicamentos, embarazo, historial estético, hábitos y objetivos.',
  ),
  sections: [
    {
      id: 'health',
      title: t('Saúde geral', 'General health', 'Salud general'),
      questions: [
        { id: 'allergies', kind: 'yes_no', required: true, label: t('Tem alguma alergia (medicamentos, alimentos, látex, cosméticos)?', 'Do you have any allergies (medicines, food, latex, cosmetics)?', '¿Tiene alguna alergia (medicamentos, alimentos, látex, cosméticos)?'), details: { when: true, label: which }, alert: { when: true, kind: 'allergy', severity: 'moderate', flag: 'allergies' } },
        { id: 'anesthetic_allergy', kind: 'yes_no', required: true, label: t('Já teve reação a anestésicos locais (lidocaína)?', 'Have you ever reacted to local anaesthetics (lidocaine)?', '¿Alguna vez reaccionó a anestésicos locales (lidocaína)?'), alert: { when: true, kind: 'allergy', severity: 'high', blocks: ['lidocaine'], flag: 'anesthetic_allergy' } },
        { id: 'product_reaction', kind: 'yes_no', required: true, label: t('Já teve reação a toxina botulínica, preenchedores ou bioestimuladores?', 'Have you ever reacted to botulinum toxin, fillers or biostimulators?', '¿Alguna vez reaccionó a toxina botulínica, rellenos o bioestimuladores?'), details: { when: true, label: details }, alert: { when: true, kind: 'contraindication', severity: 'high', flag: 'product_reaction' } },
        { id: 'anticoagulants', kind: 'yes_no', required: true, label: t('Usa anticoagulantes, antiagregantes ou ácido acetilsalicílico?', 'Do you take anticoagulants, antiplatelets or aspirin?', '¿Usa anticoagulantes, antiagregantes o ácido acetilsalicílico?'), details: { when: true, label: which }, alert: { when: true, kind: 'medication', severity: 'high', flag: 'anticoagulants' } },
        { id: 'medications', kind: 'long_text', required: false, label: t('Medicamentos e suplementos em uso', 'Medicines and supplements you take', 'Medicamentos y suplementos en uso') },
        { id: 'pregnant', kind: 'yes_no', required: true, label: t('Está gestante, amamentando ou planejando engravidar?', 'Are you pregnant, breastfeeding or planning a pregnancy?', '¿Está embarazada, amamantando o planea un embarazo?'), alert: { when: true, kind: 'contraindication', severity: 'critical', blocks: ['botulinum_toxin', 'hyaluronic_acid', 'biostimulator'], flag: 'pregnant' } },
        { id: 'neuromuscular', kind: 'yes_no', required: true, label: t('Tem doença neuromuscular (ex.: miastenia gravis)?', 'Do you have a neuromuscular disease (e.g. myasthenia gravis)?', '¿Tiene una enfermedad neuromuscular (p. ej., miastenia gravis)?'), alert: { when: true, kind: 'contraindication', severity: 'critical', blocks: ['botulinum_toxin'], flag: 'neuromuscular' } },
        { id: 'autoimmune', kind: 'yes_no', required: true, label: t('Tem doença autoimune ou faz tratamento imunossupressor?', 'Do you have an autoimmune disease or take immunosuppressants?', '¿Tiene una enfermedad autoinmune o recibe inmunosupresores?'), details: { when: true, label: which }, alert: { when: true, kind: 'condition', severity: 'moderate' } },
        { id: 'diabetes', kind: 'yes_no', required: true, label: t('Tem diabetes?', 'Do you have diabetes?', '¿Tiene diabetes?'), alert: { when: true, kind: 'condition', severity: 'low' } },
        { id: 'herpes', kind: 'yes_no', required: true, label: t('Tem herpes labial recorrente?', 'Do you get recurrent cold sores?', '¿Tiene herpes labial recurrente?'), alert: { when: true, kind: 'condition', severity: 'moderate' } },
        { id: 'keloid', kind: 'yes_no', required: true, label: t('Tem tendência a queloide ou cicatrização difícil?', 'Do you tend to form keloids or heal poorly?', '¿Tiene tendencia a queloides o mala cicatrización?'), alert: { when: true, kind: 'condition', severity: 'moderate' } },
        { id: 'conditions', kind: 'long_text', required: false, label: t('Outras doenças, cirurgias ou internações', 'Other illnesses, surgeries or hospital stays', 'Otras enfermedades, cirugías u hospitalizaciones') },
      ],
    },
    {
      id: 'aesthetic',
      title: t('Histórico estético', 'Aesthetic history', 'Historial estético'),
      questions: [
        {
          id: 'previous',
          kind: 'multi',
          required: true,
          label: t('Procedimentos já realizados', 'Procedures you have had', 'Procedimientos realizados'),
          options: [
            { id: 'none', label: t('Nenhum', 'None', 'Ninguno') },
            { id: 'toxin', label: t('Toxina botulínica', 'Botulinum toxin', 'Toxina botulínica') },
            { id: 'ha', label: t('Ácido hialurônico', 'Hyaluronic acid', 'Ácido hialurónico') },
            { id: 'biostimulator', label: t('Bioestimulador', 'Biostimulator', 'Bioestimulador') },
            { id: 'threads', label: t('Fios', 'Threads', 'Hilos') },
            { id: 'laser', label: t('Laser ou tecnologias', 'Laser or devices', 'Láser o tecnologías') },
            { id: 'peel', label: t('Peeling', 'Peel', 'Peeling') },
            { id: 'surgery', label: t('Cirurgia facial', 'Facial surgery', 'Cirugía facial') },
          ],
        },
        { id: 'last_procedure', kind: 'date', required: false, label: t('Data do último procedimento', 'Date of the last procedure', 'Fecha del último procedimiento') },
        { id: 'permanent_filler', kind: 'yes_no', required: true, label: t('Tem preenchimento permanente (PMMA, silicone)?', 'Do you have a permanent filler (PMMA, silicone)?', '¿Tiene relleno permanente (PMMA, silicona)?'), details: { when: true, label: t('Onde?', 'Where?', '¿Dónde?') }, alert: { when: true, kind: 'contraindication', severity: 'high', flag: 'permanent_filler' } },
        { id: 'complications', kind: 'yes_no', required: true, label: t('Já teve intercorrência em algum procedimento?', 'Have you ever had a complication after a procedure?', '¿Ha tenido alguna complicación tras un procedimiento?'), details: { when: true, label: details }, alert: { when: true, kind: 'condition', severity: 'moderate' } },
      ],
    },
    {
      id: 'habits',
      title: t('Hábitos e objetivos', 'Habits and goals', 'Hábitos y objetivos'),
      questions: [
        { id: 'smoking', kind: 'single', required: true, label: t('Fuma?', 'Do you smoke?', '¿Fuma?'), options: [{ id: 'never', label: t('Nunca', 'Never', 'Nunca') }, { id: 'former', label: t('Ex-fumante', 'Former smoker', 'Exfumador') }, { id: 'yes', label: t('Sim', 'Yes', 'Sí') }] },
        { id: 'sun', kind: 'single', required: false, label: t('Exposição ao sol', 'Sun exposure', 'Exposición al sol'), options: [{ id: 'low', label: t('Baixa', 'Low', 'Baja') }, { id: 'moderate', label: t('Moderada', 'Moderate', 'Moderada') }, { id: 'high', label: t('Alta', 'High', 'Alta') }] },
        { id: 'skincare', kind: 'long_text', required: false, label: t('Rotina de cuidados com a pele', 'Skincare routine', 'Rutina de cuidado de la piel') },
        { id: 'goals', kind: 'long_text', required: true, label: t('O que gostaria de melhorar?', 'What would you like to improve?', '¿Qué le gustaría mejorar?') },
      ],
    },
  ],
};

export const ANAMNESIS_TEMPLATES: readonly TemplateDef[] = [HOF];

export const templateByKey = (key: string) => ANAMNESIS_TEMPLATES.find((x) => x.key === key) ?? null;

/** The template's sections in one language (what an installed form version stores). */
export function renderTemplate(def: TemplateDef, locale: Locale): AnamnesisSection[] {
  return def.sections.map((s) => ({
    id: s.id,
    title: s.title[locale],
    questions: s.questions.map((q) => ({
      id: q.id,
      kind: q.kind,
      label: q.label[locale],
      required: q.required,
      ...(q.help ? { help: q.help[locale] } : {}),
      ...(q.options ? { options: q.options.map((o) => ({ id: o.id, label: o.label[locale] })) } : {}),
      ...(q.details ? { details: { when: q.details.when, label: q.details.label[locale] } } : {}),
      ...(q.alert ? { alert: q.alert } : {}),
      ...(q.flag ? { flag: q.flag } : {}),
    })),
  }));
}
