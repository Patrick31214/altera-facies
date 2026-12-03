import { L, registerMessages, type Locale, type LocalizedText } from '../../i18n/index';

/**
 * Texts the server writes into documents, evidence pages and messages (the web app has its own
 * catalog). `{name}` placeholders are filled with `fmt`.
 */
export const TX = {
  patient: L('Paciente', 'Patient', 'Paciente'),
  patientDocument: L('Documento do paciente', 'Patient’s ID document', 'Documento del paciente'),
  birthDate: L('Data de nascimento', 'Date of birth', 'Fecha de nacimiento'),
  professional: L('Profissional', 'Professional', 'Profesional'),
  procedure: L('Procedimento', 'Procedure', 'Procedimiento'),
  issuedAt: L('Emitido em', 'Issued on', 'Emitido el'),
  documentId: L('Identificador do documento', 'Document identifier', 'Identificador del documento'),
  signersTitle: L('Assinaturas', 'Signatures', 'Firmas'),
  signerPatientMethod: L(
    'Assinatura eletrônica avançada com código de uso único (evidências na última página)',
    'Advanced electronic signature with a one-time code (evidence on the last page)',
    'Firma electrónica avanzada con código de un solo uso (evidencias en la última página)',
  ),
  signerProfessionalMethod: L('Assinatura digital qualificada ICP-Brasil', 'ICP-Brasil qualified digital signature', 'Firma digital calificada ICP-Brasil'),
  footer: L('{title} · página {page} de {pages}', '{title} · page {page} of {pages}', '{title} · página {page} de {pages}'),
  closing: L(
    'Declaro que li este documento, que as minhas dúvidas foram esclarecidas e que concordo com o seu conteúdo.',
    'I declare that I have read this document, that my questions have been answered and that I agree with its content.',
    'Declaro que leí este documento, que mis dudas fueron aclaradas y que estoy de acuerdo con su contenido.',
  ),
  recordTitle: L('Registro de atendimento — prontuário', 'Treatment record', 'Registro de atención — historia clínica'),
  recordSession: L('Atendimento', 'Visit', 'Atención'),
  recordNotes: L('Evolução', 'Notes', 'Evolución'),
  recordTranscript: L('Relato', 'Account', 'Relato'),
  recordIntercurrences: L('Intercorrências', 'Complications', 'Complicaciones'),
  recordApplications: L('Aplicações', 'Applications', 'Aplicaciones'),
  recordReturn: L('Retorno previsto', 'Planned return', 'Retorno previsto'),
  recordHash: L('Resumo criptográfico do prontuário (SHA-256)', 'Record cryptographic digest (SHA-256)', 'Resumen criptográfico de la historia (SHA-256)'),
  // Evidence page
  evidenceTitle: L('Evidências da assinatura eletrônica do paciente', 'Evidence of the patient’s electronic signature', 'Evidencias de la firma electrónica del paciente'),
  evidenceIntro: L(
    'O paciente assinou eletronicamente as páginas anteriores deste documento por meio de um link pessoal e de um código de uso único enviado ao contato cadastrado na clínica. Os dados abaixo foram registrados no momento da assinatura.',
    'The patient electronically signed the previous pages of this document through a personal link and a one-time code sent to the contact registered at the clinic. The data below was recorded at the time of signing.',
    'El paciente firmó electrónicamente las páginas anteriores de este documento mediante un enlace personal y un código de un solo uso enviado al contacto registrado en la clínica. Los datos siguientes se registraron en el momento de la firma.',
  ),
  evSigner: L('Signatário', 'Signer', 'Firmante'),
  evSignerDocument: L('Documento informado ao signatário', 'ID document shown to the signer', 'Documento mostrado al firmante'),
  evDocument: L('Documento', 'Document', 'Documento'),
  evDocumentHash: L('SHA-256 do documento original', 'SHA-256 of the original document', 'SHA-256 del documento original'),
  evLinkSent: L('Link enviado em', 'Link sent on', 'Enlace enviado el'),
  evLinkChannel: L('Canal do link', 'Link channel', 'Canal del enlace'),
  evOpened: L('Link aberto em', 'Link opened on', 'Enlace abierto el'),
  evCodeSent: L('Código enviado em', 'Code sent on', 'Código enviado el'),
  evCodeDestination: L('Código enviado para', 'Code sent to', 'Código enviado a'),
  evCodeVerified: L('Código confirmado em', 'Code confirmed on', 'Código confirmado el'),
  evSigned: L('Assinado em', 'Signed on', 'Firmado el'),
  evAttempts: L('Códigos enviados · tentativas erradas', 'Codes sent · wrong attempts', 'Códigos enviados · intentos erróneos'),
  evIp: L('Endereço IP', 'IP address', 'Dirección IP'),
  evDevice: L('Navegador e aparelho', 'Browser and device', 'Navegador y dispositivo'),
  evRequest: L('Identificador do pedido de assinatura', 'Signing request identifier', 'Identificador de la solicitud de firma'),
  evNote: L(
    'Este documento e esta página foram selados digitalmente pela plataforma {brand} logo após a assinatura (PAdES). Qualquer alteração posterior invalida o selo, o que pode ser verificado em leitores de PDF.',
    'This document and this page were digitally sealed by the {brand} platform right after signing (PAdES). Any later change invalidates the seal, which PDF readers can verify.',
    'Este documento y esta página fueron sellados digitalmente por la plataforma {brand} justo después de la firma (PAdES). Cualquier cambio posterior invalida el sello, lo que puede verificarse en lectores de PDF.',
  ),
  channel_whatsapp: L('WhatsApp', 'WhatsApp', 'WhatsApp'),
  channel_email: L('E-mail', 'E-mail', 'Correo'),
  channel_portal: L('Portal do paciente', 'Patient portal', 'Portal del paciente'),
  sealReason: L('Selo da assinatura eletrônica do paciente', 'Seal of the patient’s electronic signature', 'Sello de la firma electrónica del paciente'),
  icpReason: L('Assinatura do profissional responsável', 'Signature of the responsible professional', 'Firma del profesional responsable'),
  // Messages to the patient
  linkMessage: L(
    'Olá, {firstName}! {clinic} enviou o documento "{title}" para você ler e assinar: {url}\nO link é pessoal e vale até {expires}.',
    'Hello, {firstName}! {clinic} sent you the document "{title}" to read and sign: {url}\nThe link is personal and valid until {expires}.',
    '¡Hola, {firstName}! {clinic} le envió el documento "{title}" para leer y firmar: {url}\nEl enlace es personal y vale hasta {expires}.',
  ),
  linkSubject: L('Documento para assinar — {clinic}', 'Document to sign — {clinic}', 'Documento para firmar — {clinic}'),
  codeMessage: L(
    'Seu código para assinar "{title}" é {code}. Ele vale por {minutes} minutos. Não compartilhe este código.',
    'Your code to sign "{title}" is {code}. It is valid for {minutes} minutes. Do not share this code.',
    'Su código para firmar "{title}" es {code}. Vale por {minutes} minutos. No comparta este código.',
  ),
  codeSubject: L('Seu código de assinatura — {clinic}', 'Your signing code — {clinic}', 'Su código de firma — {clinic}'),
  // Notifications to staff
  signedTitle: L('{patient} assinou "{title}"', '{patient} signed "{title}"', '{patient} firmó "{title}"'),
  lockedTitle: L('Assinatura bloqueada: "{title}"', 'Signature locked: "{title}"', 'Firma bloqueada: "{title}"'),
  lockedBody: L('Muitas tentativas com código errado. Envie um novo link se for o paciente.', 'Too many wrong codes. Send a new link if it is the patient.', 'Demasiados códigos erróneos. Envíe un nuevo enlace si es el paciente.'),
} satisfies Record<string, LocalizedText>;

export const fmt = (text: LocalizedText, locale: Locale, params: Record<string, string | number> = {}) =>
  text[locale].replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));

export function formatDate(d: Date | string, locale: Locale, timeZone: string): string {
  const date = typeof d === 'string' ? new Date(`${d}T12:00:00Z`) : d;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: typeof d === 'string' ? 'UTC' : timeZone }).format(date);
}

export function formatDateTime(d: Date, locale: Locale, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone, timeZoneName: 'short' }).format(d);
}

registerMessages({
  'errors.signature_not_configured': L(
    'A assinatura eletrônica não está configurada neste servidor (certificado de selo da plataforma ausente ou inválido).',
    'Electronic signing is not configured on this server (the platform seal certificate is missing or invalid).',
    'La firma electrónica no está configurada en este servidor (falta el certificado de sello de la plataforma o no es válido).',
  ),
});
