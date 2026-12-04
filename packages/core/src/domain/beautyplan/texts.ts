import { L, type LocalizedText } from '../../i18n/index';

/** Texts the server writes for Beauty Plans: the acceptance document, messages to the patient and notifications. */
export const BT = {
  // The acceptance document (PDF/A, signed by the patient)
  docTitle: L('Beauty Plan: {title}', 'Beauty Plan: {title}', 'Beauty Plan: {title}'),
  validUntil: L('Válido até', 'Valid until', 'Válido hasta'),
  version: L('Versão', 'Version', 'Versión'),
  goals: L('Objetivos', 'Goals', 'Objetivos'),
  steps: L('Etapas', 'Steps', 'Etapas'),
  stepLine: L('Etapa {n}: {title}', 'Step {n}: {title}', 'Etapa {n}: {title}'),
  sessions: L('{n} sessão(ões)', '{n} session(s)', '{n} sesión(es)'),
  regions: L('Regiões: {list}', 'Areas: {list}', 'Regiones: {list}'),
  investment: L('Investimento', 'Investment', 'Inversión'),
  investmentLine: L('Total {total} · desconto {discount} · investimento {investment}', 'Total {total} · discount {discount} · investment {investment}', 'Total {total} · descuento {discount} · inversión {investment}'),
  paymentTerms: L('Condições de pagamento (a escolha é feita no pagamento)', 'Payment terms (chosen at payment)', 'Condiciones de pago (se eligen al pagar)'),
  payCash: L('À vista por {methods}: {amount}', 'Paid at once by {methods}: {amount}', 'Al contado por {methods}: {amount}'),
  payCard: L('Cartão de crédito em até {n}× de {each} sem juros', 'Credit card in up to {n} interest-free instalments of {each}', 'Tarjeta de crédito en hasta {n} cuotas sin interés de {each}'),
  payPerStep: L('Por etapa, pagando cada etapa separadamente', 'Per step, paying each step separately', 'Por etapa, pagando cada etapa por separado'),
  considerations: L('Considerações', 'Considerations', 'Consideraciones'),
  important: L('Importante', 'Important', 'Importante'),
  disclaimer: L(
    'Imagens, simulações e projeções apresentadas com este plano são ilustrativas (simulação ilustrativa) e as projeções anatômicas são estimadas e educativas: não constituem promessa de resultado. Os resultados variam de pessoa para pessoa e o plano pode ser ajustado pela profissional ao longo do tratamento.',
    'Images, simulations and projections shown with this plan are illustrative (illustrative simulation) and anatomy projections are estimated and educational: they are not a promise of results. Results vary from person to person and the professional may adjust the plan during treatment.',
    'Las imágenes, simulaciones y proyecciones presentadas con este plan son ilustrativas (simulación ilustrativa) y las proyecciones anatómicas son estimadas y educativas: no constituyen promesa de resultado. Los resultados varían de una persona a otra y la profesional puede ajustar el plan durante el tratamiento.',
  ),
  closing: L(
    'Declaro que li este Beauty Plan, que as minhas dúvidas foram esclarecidas e que aprovo as etapas, o investimento e as condições de pagamento descritos.',
    'I declare that I have read this Beauty Plan, that my questions have been answered and that I approve the steps, the investment and the payment terms described.',
    'Declaro que leí este Beauty Plan, que mis dudas fueron aclaradas y que apruebo las etapas, la inversión y las condiciones de pago descritas.',
  ),
  methodPix: L('Pix', 'Pix', 'Pix'),
  methodBoleto: L('boleto', 'boleto', 'boleto'),
  or: L(' ou ', ' or ', ' o '),
  // Messages to the patient
  linkMessage: L(
    'Olá, {firstName}! {clinic} preparou o seu plano de beleza: {url}\nO link é pessoal e vale até {expires}.',
    'Hello, {firstName}! {clinic} prepared your beauty plan: {url}\nThe link is personal and valid until {expires}.',
    '¡Hola, {firstName}! {clinic} preparó tu plan de belleza: {url}\nEl enlace es personal y vale hasta {expires}.',
  ),
  portalMessage: L(
    'Olá, {firstName}! {clinic} enviou o seu plano de beleza. Abra "Meu plano" no portal para ler e aprovar.',
    'Hello, {firstName}! {clinic} sent you your beauty plan. Open "My plan" in the portal to read and approve it.',
    '¡Hola, {firstName}! {clinic} te envió tu plan de belleza. Abre "Mi plan" en el portal para leerlo y aprobarlo.',
  ),
  // Charges (no clinical content reaches the payment provider)
  chargeWhole: L('Beauty Plan · {clinic}', 'Beauty Plan · {clinic}', 'Beauty Plan · {clinic}'),
  chargeStep: L('Beauty Plan · {clinic} · etapa {n} de {total}', 'Beauty Plan · {clinic} · step {n} of {total}', 'Beauty Plan · {clinic} · etapa {n} de {total}'),
  // Notifications to the team
  acceptedTitle: L('{patient} aprovou e assinou o Beauty Plan', '{patient} approved and signed the Beauty Plan', '{patient} aprobó y firmó el Beauty Plan'),
  acceptedBody: L('"{title}" foi aceito. O paciente já pode pagar.', '"{title}" was accepted. The patient can now pay.', '"{title}" fue aceptado. El paciente ya puede pagar.'),
  paidTitle: L('Beauty Plan: pagamento de {amount} recebido', 'Beauty Plan: {amount} payment received', 'Beauty Plan: pago de {amount} recibido'),
  failedTitle: L('Beauty Plan: pagamento de {amount} não aprovado', 'Beauty Plan: {amount} payment failed', 'Beauty Plan: pago de {amount} no aprobado'),
  refundedTitle: L('Beauty Plan: {amount} estornados', 'Beauty Plan: {amount} refunded', 'Beauty Plan: {amount} reembolsados'),
  paymentBody: L('{patient} · "{title}"', '{patient} · "{title}"', '{patient} · "{title}"'),
} satisfies Record<string, LocalizedText>;
