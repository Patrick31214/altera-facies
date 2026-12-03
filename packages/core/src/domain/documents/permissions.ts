import { ALL, ALL_OWN, at, L, O, P, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Documents and e-signature: permissions (merged into the catalog by catalog-build2.ts). Issued
 * documents are clinical content: own grants cover the patients the person is responsible for or
 * treats. Signing as a professional is sensitive (recent re-authentication) and is always done
 * by the certificate holder at the PSC.
 */
const TEMPLATE_READ = 'documents.template.read';
const TEMPLATE_MANAGE = 'documents.template.manage';
const DOCUMENT_READ = 'documents.document.read';
const DOCUMENT_ISSUE = 'documents.document.issue';
const DOCUMENT_ARCHIVE = 'documents.document.archive';
const SIGNATURE_REQUEST = 'documents.signature.request';
const SIGNATURE_PROFESSIONAL = 'documents.signature.professional';
const EVIDENCE_READ = 'documents.evidence.read';

export const DOCUMENTS_PERMISSIONS = {
  TEMPLATE_READ,
  TEMPLATE_MANAGE,
  DOCUMENT_READ,
  DOCUMENT_ISSUE,
  DOCUMENT_ARCHIVE,
  SIGNATURE_REQUEST,
  SIGNATURE_PROFESSIONAL,
  EVIDENCE_READ,
} as const;

export const permissions: ModulePermissions = {
  defs: [
    [TEMPLATE_READ, ALL, L('Ver modelos de documentos', 'View document templates', 'Ver plantillas de documentos')],
    [TEMPLATE_MANAGE, [P, O], L('Criar, editar, publicar e vincular modelos de documentos', 'Create, edit, publish and link document templates', 'Crear, editar, publicar y vincular plantillas de documentos')],
    [DOCUMENT_READ, ALL_OWN, L('Ver e baixar documentos dos pacientes', 'View and download patients’ documents', 'Ver y descargar documentos de los pacientes')],
    [DOCUMENT_ISSUE, ALL_OWN, L('Emitir documentos para pacientes', 'Issue documents for patients', 'Emitir documentos para pacientes')],
    [DOCUMENT_ARCHIVE, ALL, L('Arquivar e restaurar documentos (fica registrado)', 'Archive and restore documents (recorded)', 'Archivar y restaurar documentos (queda registrado)')],
    [SIGNATURE_REQUEST, ALL_OWN, L('Enviar documentos para o paciente assinar e cancelar pedidos', 'Send documents for the patient to sign and cancel requests', 'Enviar documentos para que el paciente firme y cancelar solicitudes')],
    [SIGNATURE_PROFESSIONAL, ALL_OWN, L('Assinar documentos como profissional (ICP-Brasil)', 'Sign documents as the professional (ICP-Brasil)', 'Firmar documentos como profesional (ICP-Brasil)'), { sensitive: true }],
    [EVIDENCE_READ, ALL_OWN, L('Ver as evidências das assinaturas (IP, aparelho, horários)', 'View signature evidence (IP, device, times)', 'Ver las evidencias de las firmas (IP, dispositivo, horarios)')],
  ],
  roles: {
    unit_manager: at('clinic', [TEMPLATE_READ, DOCUMENT_READ, DOCUMENT_ISSUE, DOCUMENT_ARCHIVE, SIGNATURE_REQUEST, EVIDENCE_READ]),
    professional: [...at('clinic', [TEMPLATE_READ, DOCUMENT_READ, DOCUMENT_ISSUE, SIGNATURE_REQUEST]), ...at('own', [SIGNATURE_PROFESSIONAL, EVIDENCE_READ])],
    reception: at('clinic', [TEMPLATE_READ, DOCUMENT_READ, DOCUMENT_ISSUE, SIGNATURE_REQUEST]),
  },
};
