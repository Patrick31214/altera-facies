import type { EmergencyStep, EmergencyStepKind } from '@af/db';
import { L, type Locale, type LocalizedText } from '../../i18n/index';

/**
 * The default HOF emergency pack: reference protocols a clinic can install as DRAFTS. They are
 * educational reference content written from published guidance (cited per protocol); a clinic can use
 * them only after its medical lead reviewed, adapted and approved them (`emergency.protocol.approve`).
 * Emergency Assist guides and records: it does not diagnose or prescribe.
 */
export const TEMPLATE_PACK_VERSION = 1;

interface TemplateStep {
  readonly id: string;
  readonly kind: EmergencyStepKind;
  readonly title: LocalizedText;
  readonly detail: LocalizedText | null;
  readonly instructions?: readonly LocalizedText[];
  readonly records?: { kind: 'dose'; productKind: string };
  readonly critical?: boolean;
  readonly repeatEverySeconds?: number;
}

export interface ProtocolTemplate {
  readonly key: string;
  readonly version: number;
  readonly title: LocalizedText;
  readonly summary: LocalizedText;
  readonly references: string;
  readonly steps: readonly TemplateStep[];
}

const EDUCATIONAL = L(
  'Conteúdo educativo de referência. A clínica revisa, adapta e aprova com o seu responsável técnico antes de usar. Apoio à decisão profissional — não diagnostica nem prescreve.',
  'Educational reference content. The clinic reviews, adapts and approves it with its medical lead before use. Supports the professional’s decision — it does not diagnose or prescribe.',
  'Contenido educativo de referencia. La clínica lo revisa, adapta y aprueba con su responsable técnico antes de usarlo. Apoyo a la decisión profesional: no diagnostica ni prescribe.',
);

const REFERRAL = (detail: LocalizedText): TemplateStep => ({
  id: 'referral',
  kind: 'referral_call',
  title: L('Contato de referência', 'Referral contact', 'Contacto de referencia'),
  detail,
});

export const PROTOCOL_TEMPLATES: readonly ProtocolTemplate[] = [
  {
    key: 'vascular_occlusion',
    version: 1,
    title: L('Suspeita de oclusão vascular (ácido hialurônico)', 'Suspected vascular occlusion (hyaluronic acid)', 'Sospecha de oclusión vascular (ácido hialurónico)'),
    summary: EDUCATIONAL,
    references:
      'DeLorenzi C. New High Dose Pulsed Hyaluronidase Protocol for Hyaluronic Acid Filler Vascular Adverse Events. Aesthet Surg J. 2017;37(7):814-825. · Murray G, et al. Guideline for the Safe Use of Hyaluronidase in Aesthetic Medicine (ACE Group). J Clin Aesthet Dermatol. 2021;14(8):E69-E75. · King M, et al. Management of a Vascular Occlusion Associated with Cosmetic Injections (ACE Group). J Clin Aesthet Dermatol. 2020;13(1):E53-E58.',
    steps: [
      {
        id: 'stop',
        kind: 'action',
        title: L('Interromper a aplicação', 'Stop injecting', 'Interrumpir la aplicación'),
        detail: L('Pare imediatamente; registre o horário.', 'Stop at once; record the time.', 'Detenga de inmediato; registre la hora.'),
        instructions: [L('Retire a agulha ou cânula e não injete mais produto na região.', 'Withdraw the needle or cannula and inject no more product in the area.', 'Retire la aguja o cánula y no inyecte más producto en la zona.')],
        critical: true,
      },
      {
        id: 'signs',
        kind: 'assessment',
        title: L('Sinais de alerta avaliados', 'Warning signs assessed', 'Signos de alarma evaluados'),
        detail: L('palidez · livedo · dor — fotos anexadas', 'blanching · livedo · pain — photos attached', 'palidez · livedo · dolor — fotos adjuntas'),
        instructions: [
          L('Palidez ou branqueamento imediato do território da artéria.', 'Immediate blanching of the artery’s territory.', 'Palidez o blanqueamiento inmediato del territorio de la arteria.'),
          L('Livedo reticular, cor violácea ou escurecida.', 'Livedo reticularis, violaceous or dusky colour.', 'Livedo reticular, color violáceo u oscuro.'),
          L('Dor desproporcional ao procedimento.', 'Pain out of proportion to the procedure.', 'Dolor desproporcionado al procedimiento.'),
          L('Enchimento capilar lento (mais de 3 segundos) comparado ao lado oposto.', 'Slow capillary refill (over 3 seconds) compared with the other side.', 'Relleno capilar lento (más de 3 segundos) comparado con el lado opuesto.'),
          L('ALERTA MÁXIMO: alteração visual, dor ocular, ptose, oftalmoplegia ou sinais neurológicos — emergência oftalmológica/neurológica: acione o serviço de emergência imediatamente.', 'TOP ALERT: visual change, eye pain, ptosis, ophthalmoplegia or neurological signs — ophthalmic/neurological emergency: call the emergency service at once.', 'ALERTA MÁXIMA: alteración visual, dolor ocular, ptosis, oftalmoplejía o signos neurológicos — emergencia oftalmológica/neurológica: llame al servicio de emergencia de inmediato.'),
          L('Fotografe a área agora e a cada reavaliação.', 'Photograph the area now and at every reassessment.', 'Fotografíe la zona ahora y en cada reevaluación.'),
        ],
        critical: true,
      },
      {
        id: 'protocol',
        kind: 'protocol_review',
        title: L('Protocolo revisado da clínica', 'The clinic’s reviewed protocol', 'Protocolo revisado de la clínica'),
        detail: L('abrir passo a passo', 'open step by step', 'abrir paso a paso'),
        instructions: [
          L('Hialuronidase em alta dose, em pulsos, infiltrada em toda a área isquêmica (não apenas no ponto de aplicação): referência de 500 U por território afetado (≈ 3 × 3 cm), podendo chegar a 1.500 U por sessão conforme a extensão — dose definida pelo profissional.', 'High-dose pulsed hyaluronidase infiltrated over the whole ischaemic area (not only the injection point): reference of 500 U per affected territory (≈ 3 × 3 cm), up to 1,500 U per session depending on the extent — the dose is the professional’s decision.', 'Hialuronidasa en dosis alta, en pulsos, infiltrada en toda el área isquémica (no solo en el punto de aplicación): referencia de 500 U por territorio afectado (≈ 3 × 3 cm), hasta 1.500 U por sesión según la extensión — la dosis la define el profesional.'),
          L('Confira a concentração do produto em uso (U/ml) na bula e prepare a diluição antes de aspirar.', 'Check the strength of the product in use (U/ml) on its label and prepare the dilution before drawing up.', 'Verifique la concentración del producto en uso (U/ml) en el prospecto y prepare la dilución antes de cargar.'),
          L('Reavalie a cada 60 minutos; repita a dose enquanto houver sinais de isquemia (enchimento capilar lento, palidez, livedo).', 'Reassess every 60 minutes; repeat the dose while ischaemic signs remain (slow capillary refill, blanching, livedo).', 'Reevalúe cada 60 minutos; repita la dosis mientras persistan signos de isquemia (relleno capilar lento, palidez, livedo).'),
          L('Compressas mornas e massagem suave entre os pulsos; não aplique gelo.', 'Warm compresses and gentle massage between pulses; do not apply ice.', 'Compresas tibias y masaje suave entre los pulsos; no aplique hielo.'),
          L('Ácido acetilsalicílico e outras medidas adjuvantes somente por decisão médica, conforme o protocolo aprovado pela clínica.', 'Aspirin and other adjunctive measures only by a doctor’s decision, as in the clinic’s approved protocol.', 'Ácido acetilsalicílico y otras medidas adyuvantes solo por decisión médica, según el protocolo aprobado por la clínica.'),
          L('Hialuronidase pode causar reação alérgica: tenha o protocolo de anafilaxia à mão.', 'Hyaluronidase can cause an allergic reaction: keep the anaphylaxis protocol at hand.', 'La hialuronidasa puede causar reacción alérgica: tenga a mano el protocolo de anafilaxia.'),
        ],
        critical: true,
      },
      {
        id: 'hyaluronidase',
        kind: 'stock_check',
        title: L('Hialuronidase em estoque', 'Hyaluronidase in stock', 'Hialuronidasa en stock'),
        detail: L('registrar cada dose com produto e lote', 'record every dose with product and lot', 'registrar cada dosis con producto y lote'),
        records: { kind: 'dose', productKind: 'hyaluronidase' },
        critical: true,
        repeatEverySeconds: 3600,
      },
      REFERRAL(L('cirurgião ou hospital de referência; visão alterada = imediato', 'referral surgeon or hospital; any visual change = immediately', 'cirujano u hospital de referencia; alteración visual = inmediato')),
      {
        id: 'reassess',
        kind: 'assessment',
        title: L('Reavaliar a perfusão', 'Reassess perfusion', 'Reevaluar la perfusión'),
        detail: L('enchimento capilar, cor, dor — a cada 60 min', 'capillary refill, colour, pain — every 60 min', 'relleno capilar, color, dolor — cada 60 min'),
        instructions: [L('Compare com o lado oposto e com a foto inicial.', 'Compare with the other side and the first photo.', 'Compare con el lado opuesto y la foto inicial.')],
        repeatEverySeconds: 3600,
      },
      {
        id: 'follow_up',
        kind: 'action',
        title: L('Orientar e acompanhar', 'Advise and follow up', 'Orientar y acompañar'),
        detail: L('retorno em 24 h e contato direto com a clínica', 'review in 24 h and a direct line to the clinic', 'control en 24 h y contacto directo con la clínica'),
        instructions: [L('Explique os sinais que exigem retorno imediato e registre o plano de acompanhamento.', 'Explain the signs that require coming back at once and record the follow-up plan.', 'Explique los signos que exigen volver de inmediato y registre el plan de seguimiento.')],
      },
    ],
  },
  {
    key: 'anaphylaxis',
    version: 1,
    title: L('Anafilaxia', 'Anaphylaxis', 'Anafilaxia'),
    summary: EDUCATIONAL,
    references:
      'World Allergy Organization Anaphylaxis Guidance 2020 (Cardona V, et al. World Allergy Organ J. 2020;13:100472). · Resuscitation Council UK. Emergency treatment of anaphylaxis (2021). · ASBAI — Guia de anafilaxia.',
    steps: [
      {
        id: 'stop_call',
        kind: 'action',
        title: L('Interromper e chamar ajuda', 'Stop and call for help', 'Interrumpir y pedir ayuda'),
        detail: L('pare o procedimento; acione o serviço de emergência', 'stop the procedure; call the emergency service', 'detenga el procedimiento; llame al servicio de emergencia'),
        critical: true,
      },
      {
        id: 'signs',
        kind: 'assessment',
        title: L('Reconhecer a anafilaxia', 'Recognise anaphylaxis', 'Reconocer la anafilaxia'),
        detail: L('pele, respiração, circulação', 'skin, breathing, circulation', 'piel, respiración, circulación'),
        instructions: [
          L('Início súbito de urticária, prurido, rubor ou angioedema (lábios, língua, úvula).', 'Sudden urticaria, itching, flushing or angioedema (lips, tongue, uvula).', 'Inicio súbito de urticaria, prurito, rubor o angioedema (labios, lengua, úvula).'),
          L('Dispneia, sibilos, estridor, rouquidão, tosse.', 'Shortness of breath, wheeze, stridor, hoarseness, cough.', 'Disnea, sibilancias, estridor, ronquera, tos.'),
          L('Hipotensão, taquicardia, síncope, confusão.', 'Hypotension, tachycardia, collapse, confusion.', 'Hipotensión, taquicardia, síncope, confusión.'),
        ],
        critical: true,
      },
      {
        id: 'epinephrine',
        kind: 'action',
        title: L('Adrenalina intramuscular', 'Intramuscular adrenaline (epinephrine)', 'Adrenalina intramuscular'),
        detail: L('adulto: 0,5 mg (0,5 ml de 1 mg/ml) no vasto lateral da coxa', 'adult: 0.5 mg (0.5 ml of 1 mg/ml) into the anterolateral thigh', 'adulto: 0,5 mg (0,5 ml de 1 mg/ml) en el vasto lateral del muslo'),
        instructions: [
          L('Criança: 0,01 mg/kg (máximo 0,3 mg). Repita a cada 5 minutos se não houver melhora.', 'Child: 0.01 mg/kg (maximum 0.3 mg). Repeat every 5 minutes if there is no improvement.', 'Niño: 0,01 mg/kg (máximo 0,3 mg). Repita cada 5 minutos si no hay mejoría.'),
          L('A adrenalina IM é o tratamento de primeira linha; não atrase por anti-histamínicos ou corticoides.', 'IM adrenaline is first-line treatment; do not delay it for antihistamines or steroids.', 'La adrenalina IM es el tratamiento de primera línea; no la retrase por antihistamínicos o corticoides.'),
        ],
        records: { kind: 'dose', productKind: 'other' },
        critical: true,
        repeatEverySeconds: 300,
      },
      {
        id: 'position',
        kind: 'action',
        title: L('Posicionar e oxigenar', 'Position and give oxygen', 'Posicionar y oxigenar'),
        detail: L('deitado com pernas elevadas (sentado se falta de ar); O₂ se disponível', 'lying with legs raised (sitting if short of breath); O₂ if available', 'acostado con piernas elevadas (sentado si falta el aire); O₂ si está disponible'),
        instructions: [L('Nunca coloque em pé de repente. Oxigênio em alto fluxo; acesso venoso por profissional habilitado.', 'Never stand the patient up suddenly. High-flow oxygen; IV access by a qualified professional.', 'Nunca ponga al paciente de pie de repente. Oxígeno de alto flujo; acceso venoso por profesional habilitado.')],
      },
      REFERRAL(L('serviço de emergência (SAMU 192)', 'emergency service', 'servicio de emergencia')),
      {
        id: 'monitor',
        kind: 'assessment',
        title: L('Monitorar', 'Monitor', 'Monitorizar'),
        detail: L('pulso, pressão, respiração, saturação — a cada 5 min', 'pulse, blood pressure, breathing, saturation — every 5 min', 'pulso, presión, respiración, saturación — cada 5 min'),
        repeatEverySeconds: 300,
      },
    ],
  },
  {
    key: 'vasovagal_syncope',
    version: 1,
    title: L('Síncope vasovagal', 'Vasovagal syncope', 'Síncope vasovagal'),
    summary: EDUCATIONAL,
    references: '2018 ESC Guidelines for the diagnosis and management of syncope (Brignole M, et al. Eur Heart J. 2018;39:1883-1948). · Sociedade Brasileira de Cardiologia — Diretrizes de síncope.',
    steps: [
      { id: 'stop', kind: 'action', title: L('Interromper o procedimento', 'Stop the procedure', 'Interrumpir el procedimiento'), detail: L('proteja o paciente de quedas', 'protect the patient from falling', 'proteja al paciente de caídas'), critical: true },
      {
        id: 'position',
        kind: 'action',
        title: L('Deitar e elevar as pernas', 'Lay flat and raise the legs', 'Acostar y elevar las piernas'),
        detail: L('afrouxe roupas; ambiente ventilado', 'loosen clothing; fresh air', 'afloje la ropa; ambiente ventilado'),
        critical: true,
      },
      {
        id: 'assess',
        kind: 'assessment',
        title: L('Avaliar consciência, respiração e pulso', 'Check consciousness, breathing and pulse', 'Evaluar conciencia, respiración y pulso'),
        detail: L('diferenciar de anafilaxia e de causa cardíaca', 'tell it apart from anaphylaxis and cardiac causes', 'diferenciar de anafilaxia y de causa cardíaca'),
        instructions: [
          L('Recuperação espontânea em até 1 minuto é esperada.', 'Spontaneous recovery within 1 minute is expected.', 'Se espera recuperación espontánea en hasta 1 minuto.'),
          L('Urticária, angioedema, sibilos ou hipotensão persistente: siga o protocolo de anafilaxia.', 'Urticaria, angioedema, wheeze or persistent hypotension: follow the anaphylaxis protocol.', 'Urticaria, angioedema, sibilancias o hipotensión persistente: siga el protocolo de anafilaxia.'),
          L('Sem respiração normal ou sem pulso: inicie a reanimação e acione o serviço de emergência.', 'No normal breathing or no pulse: start CPR and call the emergency service.', 'Sin respiración normal o sin pulso: inicie la reanimación y llame al servicio de emergencia.'),
          L('Verifique glicemia capilar se houver suspeita de hipoglicemia.', 'Check capillary glucose if hypoglycaemia is suspected.', 'Verifique la glucemia capilar si hay sospecha de hipoglucemia.'),
        ],
      },
      {
        id: 'observe',
        kind: 'assessment',
        title: L('Observar até a recuperação completa', 'Observe until full recovery', 'Observar hasta la recuperación completa'),
        detail: L('15 a 30 min; levantar devagar', '15 to 30 min; stand up slowly', '15 a 30 min; levantarse despacio'),
        repeatEverySeconds: 300,
      },
      REFERRAL(L('se não recuperar em 1 min, dor no peito ou recorrência', 'if no recovery within 1 min, chest pain or recurrence', 'si no se recupera en 1 min, dolor torácico o recurrencia')),
    ],
  },
  {
    key: 'local_anaesthetic_toxicity',
    version: 1,
    title: L('Toxicidade sistêmica por anestésico local', 'Local anaesthetic systemic toxicity', 'Toxicidad sistémica por anestésico local'),
    summary: EDUCATIONAL,
    references: 'ASRA Checklist for Treatment of Local Anesthetic Systemic Toxicity (2020). · Neal JM, et al. ASRA Practice Advisory on LAST: 2020 Version. Reg Anesth Pain Med. 2021;46:81-82. · AAGBI Safety Guideline: Management of Severe Local Anaesthetic Toxicity (2010).',
    steps: [
      { id: 'stop', kind: 'action', title: L('Parar a injeção do anestésico', 'Stop injecting the anaesthetic', 'Detener la inyección del anestésico'), detail: L('chamar ajuda; registrar dose total usada', 'call for help; record the total dose used', 'pedir ayuda; registrar la dosis total usada'), critical: true },
      {
        id: 'signs',
        kind: 'assessment',
        title: L('Sinais de toxicidade', 'Signs of toxicity', 'Signos de toxicidad'),
        detail: L('neurológicos e cardiovasculares', 'neurological and cardiovascular', 'neurológicos y cardiovasculares'),
        instructions: [
          L('Dormência perioral, gosto metálico, zumbido, tontura, agitação, fala arrastada.', 'Perioral numbness, metallic taste, tinnitus, dizziness, agitation, slurred speech.', 'Adormecimiento perioral, sabor metálico, acúfenos, mareo, agitación, habla arrastrada.'),
          L('Convulsões, rebaixamento da consciência.', 'Seizures, reduced consciousness.', 'Convulsiones, disminución de la conciencia.'),
          L('Bradicardia, arritmias, hipotensão, parada cardíaca.', 'Bradycardia, arrhythmias, hypotension, cardiac arrest.', 'Bradicardia, arritmias, hipotensión, paro cardíaco.'),
        ],
        critical: true,
      },
      {
        id: 'airway',
        kind: 'action',
        title: L('Vias aéreas e oxigênio', 'Airway and oxygen', 'Vía aérea y oxígeno'),
        detail: L('O₂ a 100%; prevenir hipóxia e acidose', '100% O₂; prevent hypoxia and acidosis', 'O₂ al 100 %; prevenir hipoxia y acidosis'),
        instructions: [L('Convulsões: benzodiazepínico por profissional habilitado, conforme o protocolo aprovado.', 'Seizures: a benzodiazepine given by a qualified professional, as in the approved protocol.', 'Convulsiones: benzodiacepina por profesional habilitado, según el protocolo aprobado.')],
        critical: true,
      },
      REFERRAL(L('serviço de emergência imediatamente', 'emergency service at once', 'servicio de emergencia de inmediato')),
      {
        id: 'protocol',
        kind: 'protocol_review',
        title: L('Emulsão lipídica e reanimação', 'Lipid emulsion and resuscitation', 'Emulsión lipídica y reanimación'),
        detail: L('se disponível na clínica e por profissional habilitado', 'if available in the clinic and given by a qualified professional', 'si está disponible en la clínica y por profesional habilitado'),
        instructions: [
          L('Emulsão lipídica a 20% (referência ASRA): > 70 kg: 100 ml em 2–3 min, depois 200–250 ml em 15–20 min; ≤ 70 kg: 1,5 ml/kg em 2–3 min, depois 0,25 ml/kg/min.', '20% lipid emulsion (ASRA reference): > 70 kg: 100 ml over 2–3 min, then 200–250 ml over 15–20 min; ≤ 70 kg: 1.5 ml/kg over 2–3 min, then 0.25 ml/kg/min.', 'Emulsión lipídica al 20 % (referencia ASRA): > 70 kg: 100 ml en 2–3 min, luego 200–250 ml en 15–20 min; ≤ 70 kg: 1,5 ml/kg en 2–3 min, luego 0,25 ml/kg/min.'),
          L('Parada cardíaca: reanimação cardiopulmonar; doses menores de adrenalina (≤ 1 mcg/kg) segundo a ASRA.', 'Cardiac arrest: CPR; smaller adrenaline doses (≤ 1 mcg/kg) per ASRA.', 'Paro cardíaco: reanimación cardiopulmonar; dosis menores de adrenalina (≤ 1 mcg/kg) según ASRA.'),
        ],
      },
      { id: 'monitor', kind: 'assessment', title: L('Monitorar', 'Monitor', 'Monitorizar'), detail: L('ECG, pressão, saturação — a cada 5 min', 'ECG, blood pressure, saturation — every 5 min', 'ECG, presión, saturación — cada 5 min'), repeatEverySeconds: 300 },
    ],
  },
  {
    key: 'cardiac_arrest',
    version: 1,
    title: L('Parada cardiorrespiratória (suporte básico de vida)', 'Cardiac arrest (basic life support)', 'Paro cardiorrespiratorio (soporte vital básico)'),
    summary: EDUCATIONAL,
    references: 'American Heart Association Guidelines for CPR and ECC (2020, focused update 2023). · European Resuscitation Council Guidelines 2021 — Basic Life Support.',
    steps: [
      { id: 'check', kind: 'assessment', title: L('Sem resposta e sem respiração normal', 'Unresponsive, not breathing normally', 'Sin respuesta y sin respiración normal'), detail: L('verifique em até 10 segundos', 'check within 10 seconds', 'verifique en hasta 10 segundos'), critical: true },
      REFERRAL(L('serviço de emergência e peça um DEA', 'emergency service and ask for an AED', 'servicio de emergencia y pida un DEA')),
      {
        id: 'cpr',
        kind: 'action',
        title: L('Compressões torácicas', 'Chest compressions', 'Compresiones torácicas'),
        detail: L('100–120/min, 5–6 cm, retorno completo do tórax', '100–120/min, 5–6 cm, full chest recoil', '100–120/min, 5–6 cm, retorno completo del tórax'),
        instructions: [L('30 compressões : 2 ventilações se treinado; minimize interrupções; troque quem comprime a cada 2 minutos.', '30 compressions : 2 breaths if trained; minimise pauses; swap compressors every 2 minutes.', '30 compresiones : 2 ventilaciones si está entrenado; minimice interrupciones; cambie quien comprime cada 2 minutos.')],
        critical: true,
        repeatEverySeconds: 120,
      },
      { id: 'aed', kind: 'action', title: L('DEA assim que chegar', 'AED as soon as it arrives', 'DEA en cuanto llegue'), detail: L('siga as instruções de voz do aparelho', 'follow the device’s voice prompts', 'siga las instrucciones de voz del equipo'), critical: true },
    ],
  },
  {
    key: 'hypoglycaemia',
    version: 1,
    title: L('Hipoglicemia', 'Hypoglycaemia', 'Hipoglucemia'),
    summary: EDUCATIONAL,
    references: 'American Diabetes Association. Standards of Care in Diabetes — Hypoglycemia (2024). · Sociedade Brasileira de Diabetes — Diretriz 2023.',
    steps: [
      { id: 'stop', kind: 'action', title: L('Interromper o procedimento', 'Stop the procedure', 'Interrumpir el procedimiento'), detail: L('sudorese, tremor, palidez, confusão', 'sweating, tremor, pallor, confusion', 'sudoración, temblor, palidez, confusión'), critical: true },
      { id: 'glucose_check', kind: 'assessment', title: L('Glicemia capilar', 'Capillary glucose', 'Glucemia capilar'), detail: L('abaixo de 70 mg/dl confirma', 'below 70 mg/dl confirms', 'por debajo de 70 mg/dl confirma') },
      {
        id: 'sugar',
        kind: 'action',
        title: L('15 g de carboidrato de ação rápida', '15 g of fast-acting carbohydrate', '15 g de carbohidrato de acción rápida'),
        detail: L('somente se consciente e capaz de engolir', 'only if conscious and able to swallow', 'solo si está consciente y puede tragar'),
        instructions: [L('Reavalie em 15 minutos e repita se ainda abaixo de 70 mg/dl. Inconsciente: nada pela boca, acione o serviço de emergência.', 'Recheck in 15 minutes and repeat if still below 70 mg/dl. Unconscious: nothing by mouth, call the emergency service.', 'Reevalúe en 15 minutos y repita si sigue por debajo de 70 mg/dl. Inconsciente: nada por boca, llame al servicio de emergencia.')],
        repeatEverySeconds: 900,
      },
      REFERRAL(L('se inconsciente ou sem melhora', 'if unconscious or not improving', 'si está inconsciente o no mejora')),
    ],
  },
];

export function templateByKey(key: string): ProtocolTemplate | undefined {
  return PROTOCOL_TEMPLATES.find((t) => t.key === key);
}

/** The template's steps in one language (the clinic edits and approves this text). */
export function materialiseSteps(t: ProtocolTemplate, locale: Locale): EmergencyStep[] {
  return t.steps.map((s) => ({
    id: s.id,
    kind: s.kind,
    title: s.title[locale],
    detail: s.detail ? s.detail[locale] : null,
    instructions: (s.instructions ?? []).map((i) => i[locale]),
    records: s.records ?? null,
    critical: s.critical ?? false,
    repeatEverySeconds: s.repeatEverySeconds ?? null,
  }));
}

/** Public emergency numbers by country (ambulance first); elsewhere 112, which GSM networks route worldwide. */
const EMERGENCY_NUMBERS: Record<string, readonly { name: string; phone: string; role: LocalizedText }[]> = {
  BR: [
    { name: 'SAMU', phone: '192', role: L('Serviço de Atendimento Móvel de Urgência', 'Mobile emergency medical service', 'Servicio móvil de urgencias') },
    { name: 'Corpo de Bombeiros', phone: '193', role: L('Resgate', 'Fire and rescue', 'Bomberos y rescate') },
  ],
  US: [{ name: 'Emergency', phone: '911', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  CA: [{ name: 'Emergency', phone: '911', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  MX: [{ name: 'Emergencias', phone: '911', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  UY: [{ name: 'Emergencias', phone: '911', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  AR: [{ name: 'SAME', phone: '107', role: L('Emergências médicas', 'Medical emergencies', 'Emergencias médicas') }],
  CL: [{ name: 'SAMU', phone: '131', role: L('Ambulância', 'Ambulance', 'Ambulancia') }],
  CO: [{ name: 'Línea de emergencias', phone: '123', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  PE: [{ name: 'SAMU', phone: '106', role: L('Ambulância', 'Ambulance', 'Ambulancia') }],
  GB: [{ name: 'Emergency', phone: '999', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  AU: [{ name: 'Emergency', phone: '000', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  NZ: [{ name: 'Emergency', phone: '111', role: L('Serviço de emergência', 'Emergency services', 'Servicios de emergencia') }],
  JP: [{ name: '救急', phone: '119', role: L('Ambulância', 'Ambulance', 'Ambulancia') }],
};

/** Default referral contacts of a country (public emergency numbers; the clinic adds its own). */
export function defaultEmergencyContacts(country: string): readonly { name: string; phone: string; role: LocalizedText }[] {
  return EMERGENCY_NUMBERS[country.toUpperCase()] ?? [{ name: 'Emergência / Emergency', phone: '112', role: L('Número de emergência', 'Emergency number', 'Número de emergencia') }];
}
