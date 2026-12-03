import type { DocumentBlock, DocumentKind } from '@af/db';
import type { Locale } from '../../i18n/index';

/**
 * Built-in document templates offered to every organization (installed as the organization's own
 * versioned template, then editable). Texts exist in pt-BR, en and es; an installed copy is frozen
 * in the language chosen at install time. `{{variable}}` placeholders are filled from the patient,
 * clinic, professional and procedure data when a document is issued. The legal wording is a
 * starting point the clinic reviews with its own counsel before publishing a new version.
 */
type T = Readonly<Record<Locale, string>>;
const t = (pt: string, en: string, es: string): T => ({ 'pt-BR': pt, en, es });

interface BlockDef {
  readonly kind: DocumentBlock['kind'];
  readonly text?: T;
  readonly items?: readonly T[];
}

export interface DocumentTemplateDef {
  readonly key: string;
  readonly version: number;
  readonly kind: DocumentKind;
  readonly name: T;
  readonly description: T;
  readonly title: T;
  readonly consentPurposes: readonly string[];
  readonly requiresPatientSignature: boolean;
  readonly requiresProfessionalSignature: boolean;
  /** Procedure categories the template is linked to on install. */
  readonly procedureCategories: readonly string[];
  readonly blocks: readonly BlockDef[];
}

// ── Variables ─────────────────────────────────────────────────────────────────────────
export const VARIABLES = [
  'patient.name',
  'patient.document',
  'patient.birth_date',
  'clinic.name',
  'clinic.address',
  'clinic.tax_id',
  'clinic.city',
  'organization.name',
  'professional.name',
  'procedure.name',
  'date',
] as const;
export type Variable = (typeof VARIABLES)[number];
const VARIABLE_SET = new Set<string>(VARIABLES);
const PLACEHOLDER = /\{\{\s*([a-z_.]+)\s*\}\}/g;

/** Every placeholder used in the blocks (and the title). */
export function variablesIn(title: string, blocks: readonly DocumentBlock[]): string[] {
  const found = new Set<string>();
  const scan = (s: string | undefined) => {
    for (const m of (s ?? '').matchAll(PLACEHOLDER)) found.add(m[1]!);
  };
  scan(title);
  for (const b of blocks) {
    scan(b.text);
    b.items?.forEach(scan);
  }
  return [...found];
}

export const unknownVariables = (title: string, blocks: readonly DocumentBlock[]) => variablesIn(title, blocks).filter((v) => !VARIABLE_SET.has(v));

export function fill(text: string, values: Readonly<Partial<Record<Variable, string>>>): string {
  return text.replace(PLACEHOLDER, (_m, name: string) => values[name as Variable] ?? '');
}

export function fillBlocks(blocks: readonly DocumentBlock[], values: Readonly<Partial<Record<Variable, string>>>): DocumentBlock[] {
  return blocks.map((b) => ({ kind: b.kind, ...(b.text !== undefined ? { text: fill(b.text, values) } : {}), ...(b.items ? { items: b.items.map((i) => fill(i, values)) } : {}) }));
}

// ── Shared wording ────────────────────────────────────────────────────────────────────
const identification = (what: T): BlockDef => ({
  kind: 'paragraph',
  text: t(
    `Eu, {{patient.name}}, portador(a) do documento {{patient.document}}, nascido(a) em {{patient.birth_date}}, declaro que ${what['pt-BR']}`,
    `I, {{patient.name}}, holder of document {{patient.document}}, born on {{patient.birth_date}}, declare that ${what.en}`,
    `Yo, {{patient.name}}, titular del documento {{patient.document}}, nacido(a) el {{patient.birth_date}}, declaro que ${what.es}`,
  ),
});

const dataProtection: BlockDef = {
  kind: 'paragraph',
  text: t(
    'Meus dados pessoais e de saúde são tratados por {{organization.name}} apenas para a prestação do cuidado, o registro em prontuário e o cumprimento de obrigações legais, com sigilo profissional e segurança, nos termos da Lei Geral de Proteção de Dados (Lei 13.709/2018). Posso solicitar acesso, correção e informações sobre o tratamento a qualquer momento.',
    'My personal and health data are processed by {{organization.name}} only to provide care, keep the clinical record and meet legal obligations, under professional secrecy and with security, as required by data protection law. I may request access, correction and information about the processing at any time.',
    'Mis datos personales y de salud son tratados por {{organization.name}} solo para la prestación de la atención, el registro en la historia clínica y el cumplimiento de obligaciones legales, con secreto profesional y seguridad, según la ley de protección de datos. Puedo solicitar acceso, corrección e información sobre el tratamiento en cualquier momento.',
  ),
};

const revocation: BlockDef = {
  kind: 'paragraph',
  text: t(
    'Posso revogar este consentimento a qualquer momento, sem prejuízo do atendimento já realizado; a revogação não afeta a validade do que foi feito antes dela.',
    'I may revoke this consent at any time, without prejudice to the care already provided; revocation does not affect the validity of what was done before it.',
    'Puedo revocar este consentimiento en cualquier momento, sin perjuicio de la atención ya realizada; la revocación no afecta la validez de lo realizado antes.',
  ),
};

function procedureConsent(key: string, category: string, name: T, procedure: T, benefits: T, risks: readonly T[], contraindications: readonly T[], care: readonly T[]): DocumentTemplateDef {
  return {
    key,
    version: 1,
    kind: 'consent',
    name,
    description: t(
      `Consentimento livre e esclarecido para ${procedure['pt-BR']}: informações, riscos, cuidados e consentimento.`,
      `Informed consent for ${procedure.en}: information, risks, care and consent.`,
      `Consentimiento informado para ${procedure.es}: información, riesgos, cuidados y consentimiento.`,
    ),
    title: t(`Termo de consentimento livre e esclarecido — ${procedure['pt-BR']}`, `Informed consent — ${procedure.en}`, `Consentimiento informado — ${procedure.es}`),
    consentPurposes: ['treatment'],
    requiresPatientSignature: true,
    requiresProfessionalSignature: true,
    procedureCategories: [category],
    blocks: [
      identification(
        t(
          'recebi de {{professional.name}}, em {{clinic.name}}, informações claras sobre o procedimento {{procedure.name}}, tive a oportunidade de fazer perguntas e todas foram respondidas.',
          'I received from {{professional.name}}, at {{clinic.name}}, clear information about the procedure {{procedure.name}}, had the opportunity to ask questions and all of them were answered.',
          'recibí de {{professional.name}}, en {{clinic.name}}, información clara sobre el procedimiento {{procedure.name}}, tuve la oportunidad de hacer preguntas y todas fueron respondidas.',
        ),
      ),
      { kind: 'heading', text: t('1. O procedimento', '1. The procedure', '1. El procedimiento') },
      { kind: 'paragraph', text: benefits },
      { kind: 'heading', text: t('2. Riscos e efeitos possíveis', '2. Possible risks and effects', '2. Riesgos y efectos posibles') },
      { kind: 'bullets', text: t('Fui informado(a) de que podem ocorrer, entre outros:', 'I was told that the following, among others, may occur:', 'Fui informado(a) de que pueden ocurrir, entre otros:'), items: risks },
      { kind: 'heading', text: t('3. Contraindicações', '3. Contraindications', '3. Contraindicaciones') },
      { kind: 'bullets', text: t('Declarei com verdade minha saúde na anamnese e informei se tenho:', 'I truthfully declared my health in the anamnesis and reported whether I have:', 'Declaré con verdad mi salud en la anamnesis e informé si tengo:'), items: contraindications },
      { kind: 'heading', text: t('4. Cuidados após o procedimento', '4. Aftercare', '4. Cuidados posteriores') },
      { kind: 'bullets', items: care },
      { kind: 'heading', text: t('5. Resultados', '5. Results', '5. Resultados') },
      {
        kind: 'paragraph',
        text: t(
          'Compreendo que os resultados variam de pessoa para pessoa, não são garantidos e podem exigir retoques ou sessões adicionais. Simulações e projeções mostradas são ilustrativas.',
          'I understand that results vary from person to person, are not guaranteed and may require touch-ups or additional sessions. Simulations and projections shown are illustrative.',
          'Comprendo que los resultados varían de una persona a otra, no están garantizados y pueden requerir retoques o sesiones adicionales. Las simulaciones y proyecciones mostradas son ilustrativas.',
        ),
      },
      { kind: 'heading', text: t('6. Consentimento', '6. Consent', '6. Consentimiento') },
      {
        kind: 'paragraph',
        text: t(
          'Autorizo, de forma livre e esclarecida, a realização do procedimento {{procedure.name}} por {{professional.name}} e a aplicação das medidas necessárias em caso de intercorrência.',
          'I freely and knowingly authorize {{professional.name}} to perform the procedure {{procedure.name}} and to take the necessary measures if a complication occurs.',
          'Autorizo, de forma libre e informada, la realización del procedimiento {{procedure.name}} por {{professional.name}} y la aplicación de las medidas necesarias en caso de complicación.',
        ),
      },
      revocation,
      dataProtection,
    ],
  };
}

const CONTRA_COMMON = [
  t('gestação ou amamentação', 'pregnancy or breastfeeding', 'embarazo o lactancia'),
  t('infecção ou inflamação ativa na área', 'active infection or inflammation in the area', 'infección o inflamación activa en la zona'),
  t('alergia a algum componente do produto', 'allergy to any component of the product', 'alergia a algún componente del producto'),
  t('doenças autoimunes ou uso de anticoagulantes', 'autoimmune diseases or use of anticoagulants', 'enfermedades autoinmunes o uso de anticoagulantes'),
];

const TOXIN = procedureConsent(
  'consent_toxin',
  'toxin',
  t('Consentimento — toxina botulínica', 'Consent — botulinum toxin', 'Consentimiento — toxina botulínica'),
  t('aplicação de toxina botulínica', 'botulinum toxin injection', 'aplicación de toxina botulínica'),
  t(
    'A toxina botulínica relaxa temporariamente músculos da expressão facial, suavizando rugas dinâmicas. O efeito começa entre 3 e 14 dias e dura, em geral, de 3 a 6 meses.',
    'Botulinum toxin temporarily relaxes facial expression muscles, softening dynamic wrinkles. The effect starts within 3 to 14 days and usually lasts 3 to 6 months.',
    'La toxina botulínica relaja temporalmente músculos de la expresión facial y suaviza las arrugas dinámicas. El efecto comienza entre 3 y 14 días y suele durar de 3 a 6 meses.',
  ),
  [
    t('dor, vermelhidão, inchaço ou hematoma no local', 'pain, redness, swelling or bruising at the site', 'dolor, enrojecimiento, hinchazón o hematoma en la zona'),
    t('dor de cabeça transitória', 'transient headache', 'dolor de cabeza transitorio'),
    t('assimetria ou queda temporária da pálpebra ou da sobrancelha', 'asymmetry or temporary drooping of the eyelid or eyebrow', 'asimetría o caída temporal del párpado o de la ceja'),
    t('resposta menor que a esperada', 'a weaker response than expected', 'una respuesta menor a la esperada'),
  ],
  [...CONTRA_COMMON, t('doenças neuromusculares (ex.: miastenia gravis)', 'neuromuscular diseases (e.g. myasthenia gravis)', 'enfermedades neuromusculares (p. ej., miastenia gravis)')],
  [
    t('não deitar nem massagear a área por 4 horas', 'do not lie down or massage the area for 4 hours', 'no acostarse ni masajear la zona durante 4 horas'),
    t('evitar exercícios intensos e calor excessivo por 24 horas', 'avoid intense exercise and excessive heat for 24 hours', 'evitar ejercicio intenso y calor excesivo durante 24 horas'),
    t('comparecer ao retorno combinado', 'attend the scheduled follow-up', 'asistir al control acordado'),
  ],
);

const FILLER = procedureConsent(
  'consent_filler',
  'filler',
  t('Consentimento — preenchimento com ácido hialurônico', 'Consent — hyaluronic acid filler', 'Consentimiento — relleno con ácido hialurónico'),
  t('preenchimento com ácido hialurônico', 'hyaluronic acid filler', 'relleno con ácido hialurónico'),
  t(
    'O ácido hialurônico repõe volume e contorno. O resultado é imediato, com acomodação em até 30 dias, e dura em geral de 6 a 18 meses. A hialuronidase pode ser usada para reverter o produto quando indicado.',
    'Hyaluronic acid restores volume and contour. The result is immediate, settles within 30 days and usually lasts 6 to 18 months. Hyaluronidase may be used to reverse the product when indicated.',
    'El ácido hialurónico repone volumen y contorno. El resultado es inmediato, se asienta en hasta 30 días y suele durar de 6 a 18 meses. La hialuronidasa puede usarse para revertir el producto cuando esté indicado.',
  ),
  [
    t('dor, inchaço, vermelhidão ou hematoma', 'pain, swelling, redness or bruising', 'dolor, hinchazón, enrojecimiento o hematoma'),
    t('nódulos ou irregularidades', 'nodules or irregularities', 'nódulos o irregularidades'),
    t('infecção', 'infection', 'infección'),
    t('raramente, oclusão vascular, que exige atendimento imediato', 'rarely, vascular occlusion, which requires immediate care', 'raramente, oclusión vascular, que requiere atención inmediata'),
  ],
  [...CONTRA_COMMON, t('herpes labial ativo', 'active cold sores', 'herpes labial activo')],
  [
    t('não massagear a área, salvo orientação', 'do not massage the area unless instructed', 'no masajear la zona salvo indicación'),
    t('evitar calor intenso, sauna e exercícios por 48 horas', 'avoid intense heat, sauna and exercise for 48 hours', 'evitar calor intenso, sauna y ejercicio durante 48 horas'),
    t('procurar a clínica imediatamente em caso de dor intensa, palidez ou escurecimento da pele', 'contact the clinic immediately in case of severe pain, paleness or darkening of the skin', 'contactar la clínica de inmediato ante dolor intenso, palidez u oscurecimiento de la piel'),
  ],
);

const BIOSTIMULATOR = procedureConsent(
  'consent_biostimulator',
  'biostimulator',
  t('Consentimento — bioestimulador de colágeno', 'Consent — collagen biostimulator', 'Consentimiento — bioestimulador de colágeno'),
  t('bioestimulador de colágeno', 'collagen biostimulator', 'bioestimulador de colágeno'),
  t(
    'O bioestimulador estimula a produção de colágeno, melhorando firmeza e qualidade da pele de forma progressiva ao longo de semanas, podendo exigir mais de uma sessão.',
    'The biostimulator stimulates collagen production, progressively improving firmness and skin quality over weeks, and may require more than one session.',
    'El bioestimulador estimula la producción de colágeno y mejora progresivamente la firmeza y la calidad de la piel a lo largo de semanas; puede requerir más de una sesión.',
  ),
  [
    t('dor, inchaço ou hematoma', 'pain, swelling or bruising', 'dolor, hinchazón o hematoma'),
    t('nódulos palpáveis', 'palpable nodules', 'nódulos palpables'),
    t('infecção', 'infection', 'infección'),
  ],
  CONTRA_COMMON,
  [
    t('massagear a área conforme orientado (regra 5-5-5, quando indicada)', 'massage the area as instructed (5-5-5 rule, when indicated)', 'masajear la zona según lo indicado (regla 5-5-5, cuando corresponda)'),
    t('evitar exposição solar intensa por 7 dias', 'avoid strong sun exposure for 7 days', 'evitar la exposición solar intensa durante 7 días'),
  ],
);

const IMAGE_USE: DocumentTemplateDef = {
  key: 'image_use',
  version: 1,
  kind: 'image_use',
  name: t('Autorização de uso de imagem', 'Image use authorization', 'Autorización de uso de imagen'),
  description: t(
    'Fotografias clínicas padronizadas e captura 3D do rosto para o prontuário e o acompanhamento.',
    'Standardized clinical photographs and 3D face capture for the record and follow-up.',
    'Fotografías clínicas estandarizadas y captura 3D del rostro para la historia clínica y el seguimiento.',
  ),
  title: t('Autorização de uso de imagem', 'Image use authorization', 'Autorización de uso de imagen'),
  consentPurposes: ['photo_capture', 'face_capture'],
  requiresPatientSignature: true,
  requiresProfessionalSignature: false,
  procedureCategories: [],
  blocks: [
    identification(
      t(
        'autorizo {{clinic.name}} a registrar fotografias clínicas padronizadas e a captura 3D do meu rosto (por fotos ou sensor de profundidade).',
        'I authorize {{clinic.name}} to take standardized clinical photographs and a 3D capture of my face (from photos or a depth sensor).',
        'autorizo a {{clinic.name}} a registrar fotografías clínicas estandarizadas y la captura 3D de mi rostro (por fotos o sensor de profundidad).',
      ),
    ),
    { kind: 'heading', text: t('Finalidade', 'Purpose', 'Finalidad') },
    {
      kind: 'bullets',
      items: [
        t('documentar o estado antes, durante e depois dos tratamentos, no prontuário', 'document the condition before, during and after treatments, in the clinical record', 'documentar el estado antes, durante y después de los tratamientos, en la historia clínica'),
        t('planejar procedimentos e explicar o tratamento a mim', 'plan procedures and explain the treatment to me', 'planificar procedimientos y explicarme el tratamiento'),
        t('acompanhar a evolução e a segurança dos resultados', 'follow the evolution and safety of the results', 'seguir la evolución y la seguridad de los resultados'),
      ],
    },
    {
      kind: 'paragraph',
      text: t(
        'As imagens são dados de saúde, guardadas com criptografia e acesso restrito. Não serão usadas em divulgação, redes sociais ou publicidade sem uma autorização específica e separada.',
        'The images are health data, stored encrypted with restricted access. They will not be used for publicity, social media or advertising without a specific, separate authorization.',
        'Las imágenes son datos de salud, guardadas con cifrado y acceso restringido. No se usarán en divulgación, redes sociales ni publicidad sin una autorización específica y separada.',
      ),
    },
    revocation,
    dataProtection,
  ],
};

const TREATMENT_TERMS: DocumentTemplateDef = {
  key: 'treatment_terms',
  version: 1,
  kind: 'treatment',
  name: t('Termo de tratamento e de dados de saúde', 'Treatment and health data terms', 'Términos de tratamiento y datos de salud'),
  description: t(
    'Condições do atendimento, registro em prontuário e tratamento de dados pessoais de saúde (LGPD).',
    'Conditions of care, the clinical record and the processing of personal health data.',
    'Condiciones de la atención, registro en la historia clínica y tratamiento de datos personales de salud.',
  ),
  title: t('Termo de tratamento e de proteção de dados de saúde', 'Treatment and health data protection terms', 'Términos de tratamiento y protección de datos de salud'),
  consentPurposes: ['treatment', 'data_processing'],
  requiresPatientSignature: true,
  requiresProfessionalSignature: false,
  procedureCategories: [],
  blocks: [
    identification(
      t(
        'li e concordo com as condições de atendimento de {{clinic.name}} ({{clinic.tax_id}}), situada em {{clinic.address}}.',
        'I have read and agree with the conditions of care of {{clinic.name}} ({{clinic.tax_id}}), located at {{clinic.address}}.',
        'leí y acepto las condiciones de atención de {{clinic.name}} ({{clinic.tax_id}}), ubicada en {{clinic.address}}.',
      ),
    ),
    { kind: 'heading', text: t('Atendimento e prontuário', 'Care and clinical record', 'Atención e historia clínica') },
    {
      kind: 'bullets',
      items: [
        t('as informações que prestei na anamnese são verdadeiras e informarei qualquer mudança', 'the information I gave in the anamnesis is true and I will report any change', 'la información que di en la anamnesis es verdadera e informaré cualquier cambio'),
        t('os atendimentos, produtos, lotes e quantidades aplicadas ficam registrados no prontuário', 'appointments, products, lots and applied quantities are recorded in the clinical record', 'las atenciones, productos, lotes y cantidades aplicadas quedan registrados en la historia clínica'),
        t('posso receber cópia do meu prontuário e das minhas imagens', 'I may receive a copy of my record and my images', 'puedo recibir copia de mi historia clínica y de mis imágenes'),
      ],
    },
    { kind: 'heading', text: t('Dados pessoais de saúde', 'Personal health data', 'Datos personales de salud') },
    dataProtection,
    {
      kind: 'paragraph',
      text: t(
        'Consinto o tratamento dos meus dados pessoais de saúde para essas finalidades, incluindo o uso de ferramentas de inteligência artificial que apenas auxiliam os profissionais, sem tomar decisões.',
        'I consent to the processing of my personal health data for these purposes, including the use of artificial intelligence tools that only assist the professionals, without making decisions.',
        'Consiento el tratamiento de mis datos personales de salud para estas finalidades, incluido el uso de herramientas de inteligencia artificial que solo asisten a los profesionales, sin tomar decisiones.',
      ),
    },
    revocation,
  ],
};

const POST_CARE: DocumentTemplateDef = {
  key: 'post_care',
  version: 1,
  kind: 'post_care',
  name: t('Ciência das orientações pós-procedimento', 'Aftercare instructions acknowledgement', 'Constancia de indicaciones posprocedimiento'),
  description: t('Confirma que o paciente recebeu e entendeu os cuidados após o procedimento.', 'Confirms the patient received and understood the aftercare.', 'Confirma que el paciente recibió y entendió los cuidados posteriores.'),
  title: t('Orientações pós-procedimento — {{procedure.name}}', 'Aftercare instructions — {{procedure.name}}', 'Indicaciones posprocedimiento — {{procedure.name}}'),
  consentPurposes: [],
  requiresPatientSignature: true,
  requiresProfessionalSignature: false,
  procedureCategories: [],
  blocks: [
    identification(
      t(
        'recebi de {{professional.name}} as orientações de cuidados após o procedimento {{procedure.name}} realizado em {{date}}, que compreendi.',
        'I received from {{professional.name}} the aftercare instructions for the procedure {{procedure.name}} performed on {{date}}, which I understood.',
        'recibí de {{professional.name}} las indicaciones de cuidados posteriores al procedimiento {{procedure.name}} realizado el {{date}}, que comprendí.',
      ),
    ),
    {
      kind: 'bullets',
      items: [
        t('seguirei as orientações recebidas e comparecerei ao retorno', 'I will follow the instructions and attend the follow-up', 'seguiré las indicaciones y asistiré al control'),
        t('em caso de dor intensa, alteração de cor da pele, febre ou qualquer sinal de alerta, entrarei em contato imediatamente com a clínica', 'in case of severe pain, change of skin colour, fever or any warning sign, I will contact the clinic immediately', 'ante dolor intenso, cambio de color de la piel, fiebre o cualquier señal de alerta, contactaré a la clínica de inmediato'),
      ],
    },
  ],
};

export const DOCUMENT_TEMPLATES: readonly DocumentTemplateDef[] = [TREATMENT_TERMS, IMAGE_USE, TOXIN, FILLER, BIOSTIMULATOR, POST_CARE];

export const documentTemplateByKey = (key: string) => DOCUMENT_TEMPLATES.find((x) => x.key === key) ?? null;

/** The template's title and blocks in one language (what an installed version stores). */
export function renderDocumentTemplate(def: DocumentTemplateDef, locale: Locale): { title: string; blocks: DocumentBlock[] } {
  return {
    title: def.title[locale],
    blocks: def.blocks.map((b) => ({ kind: b.kind, ...(b.text ? { text: b.text[locale] } : {}), ...(b.items ? { items: b.items.map((i) => i[locale]) } : {}) })),
  };
}
