import { L, type LocalizedText } from '../i18n/index';
// Per-module permission files (each module owns its own file)
import { permissions as agendaPermissions } from '../domain/agenda/permissions';
import { permissions as anamnesisPermissions } from '../domain/anamnesis/permissions';
import { permissions as documentsPermissions } from '../domain/documents/permissions';
import { permissions as beautyplanPermissions } from '../domain/beautyplan/permissions';
import { permissions as purchasingPermissions } from '../domain/purchasing/permissions';
import { permissions as financePermissions } from '../domain/finance/permissions';
import { permissions as marketingPermissions } from '../domain/marketing/permissions';
import { permissions as messagingPermissions } from '../domain/messaging/permissions';
import { permissions as carePermissions } from '../domain/care/permissions';
import { permissions as portalPermissions } from '../domain/portal/permissions';
import { permissions as passportPermissions } from '../domain/passport/permissions';
import { permissions as voicePermissions } from '../domain/voice/permissions';
import { permissions as emergencyPermissions } from '../domain/emergency/permissions';
import { permissions as lgpdPermissions } from '../domain/lgpd/permissions';

const MODULE_PERMISSIONS = [agendaPermissions, anamnesisPermissions, documentsPermissions, beautyplanPermissions, purchasingPermissions, financePermissions, marketingPermissions, messagingPermissions, carePermissions, portalPermissions, passportPermissions, voicePermissions, emergencyPermissions, lgpdPermissions];

/**
 * Build 2's permissions (clinic modules and the platform layer). Same shape as the base
 * catalog; merged into PERMISSIONS by catalog.ts. Keys are `module.resource.action`.
 */
type ScopeType = 'platform' | 'organization' | 'clinic' | 'own';
type Def = [key: string, scopes: readonly ScopeType[], label: LocalizedText, flags?: { sensitive?: boolean; selfService?: boolean }];

const P = 'platform' as const;
const O = 'organization' as const;
const C = 'clinic' as const;
const OWN = 'own' as const;
const ALL = [P, O, C] as const;
const ALL_OWN = [P, O, C, OWN] as const;

export const BUILD2_PERMISSIONS: Def[] = [
  // ── Platform layer ──
  ['account.notification.manage', [OWN], L('Gerenciar as próprias notificações e aparelhos', 'Manage own notifications and devices', 'Gestionar las propias notificaciones y dispositivos'), { selfService: true }],
  ['copilot.conversation.use', ALL_OWN, L('Usar o Copilot', 'Use the Copilot', 'Usar el Copilot')],
  ['files.scan_package.upload', ALL, L('Enviar escaneamentos 3D', 'Upload 3D scans', 'Subir escaneos 3D')],
  ['files.scan_package.read', ALL, L('Ver escaneamentos 3D', 'View 3D scans', 'Ver escaneos 3D')],
  ['files.explanation_video.upload', ALL, L('Gravar vídeos de explicação', 'Record explanation videos', 'Grabar videos de explicación')],
  ['files.explanation_video.read', ALL, L('Ver vídeos de explicação', 'View explanation videos', 'Ver videos de explicación')],
  ['files.incident_photo.upload', ALL, L('Anexar fotos a intercorrências', 'Attach photos to incidents', 'Adjuntar fotos a incidentes')],
  ['files.incident_photo.read', ALL, L('Ver fotos de intercorrências', 'View incident photos', 'Ver fotos de incidentes')],
  ['files.patient_photo.upload', ALL, L('Enviar fotos de pacientes', 'Upload patient photos', 'Subir fotos de pacientes')],
  ['files.patient_photo.read', ALL, L('Ver fotos de pacientes', 'View patient photos', 'Ver fotos de pacientes')],
  ['files.clinical_document.upload', ALL, L('Enviar documentos clínicos', 'Upload clinical documents', 'Subir documentos clínicos')],
  ['files.clinical_document.read', ALL, L('Ver documentos clínicos', 'View clinical documents', 'Ver documentos clínicos')],
  ['files.message_attachment.upload', ALL, L('Enviar anexos de mensagens', 'Upload message attachments', 'Subir adjuntos de mensajes')],
  ['files.message_attachment.read', ALL, L('Ver anexos de mensagens', 'View message attachments', 'Ver adjuntos de mensajes')],
  ['files.voice_audio.upload', ALL, L('Enviar áudio de ditado', 'Upload dictation audio', 'Subir audio de dictado')],
  ['files.clinic_asset.upload', [P, O], L('Enviar logotipo e imagens da clínica', 'Upload the clinic logo and images', 'Subir logotipo e imágenes de la clínica')],
  ['files.clinic_asset.read', ALL, L('Ver logotipo e imagens da clínica', 'View the clinic logo and images', 'Ver logotipo e imágenes de la clínica')],
  ['files.upload.start', ALL_OWN, L('Enviar arquivos (o tipo de arquivo também é verificado)', 'Upload files (the file type is also checked)', 'Subir archivos (también se verifica el tipo)')],
  ['files.link.create', ALL_OWN, L('Gerar links temporários de arquivos (o tipo de arquivo também é verificado)', 'Create temporary file links (the file type is also checked)', 'Crear enlaces temporales de archivos (también se verifica el tipo)')],
  // ── Clinical core (hand-off "clinical") ──
  ['patients.patient.read', ALL_OWN, L('Ver pacientes', 'View patients', 'Ver pacientes')],
  ['patients.patient.create', ALL, L('Cadastrar pacientes', 'Register patients', 'Registrar pacientes')],
  ['patients.patient.update', ALL, L('Editar dados de pacientes', 'Edit patient details', 'Editar datos de pacientes')],
  ['patients.patient.archive', [P, O, C], L('Arquivar e restaurar pacientes', 'Archive and restore patients', 'Archivar y restaurar pacientes'), { sensitive: true }],
  ['patients.contact.read', ALL_OWN, L('Ver contatos e documentos completos do paciente', 'View the patient’s full contacts and documents', 'Ver contactos y documentos completos del paciente')],
  ['patients.alert.read', ALL_OWN, L('Ver alergias e contraindicações', 'View allergies and contraindications', 'Ver alergias y contraindicaciones')],
  ['patients.alert.manage', ALL, L('Registrar alergias e contraindicações', 'Record allergies and contraindications', 'Registrar alergias y contraindicaciones')],
  ['patients.consent.read', ALL_OWN, L('Ver consentimentos', 'View consents', 'Ver consentimientos')],
  ['patients.consent.record', ALL, L('Registrar consentimentos do paciente', 'Record patient consents', 'Registrar consentimientos del paciente')],
  ['patients.consent.revoke', ALL, L('Registrar a revogação de consentimentos', 'Record consent revocations', 'Registrar la revocación de consentimientos')],
  ['patients.photo.read', ALL_OWN, L('Ver fotos padronizadas', 'View standardized photos', 'Ver fotos estandarizadas')],
  ['patients.photo.create', ALL, L('Registrar fotos padronizadas', 'Record standardized photos', 'Registrar fotos estandarizadas')],
  ['patients.photo.archive', ALL, L('Arquivar fotos', 'Archive photos', 'Archivar fotos')],
  ['clinical.session.read', ALL_OWN, L('Ver sessões e agenda clínica', 'View sessions and the clinical schedule', 'Ver sesiones y la agenda clínica')],
  ['clinical.session.manage', ALL_OWN, L('Abrir, conduzir e concluir sessões', 'Open, run and complete sessions', 'Abrir, conducir y concluir sesiones')],
  ['clinical.record.read', ALL_OWN, L('Ver prontuários', 'View clinical records', 'Ver historias clínicas')],
  ['clinical.record.write', ALL_OWN, L('Escrever prontuários (rascunho)', 'Write clinical records (draft)', 'Escribir historias clínicas (borrador)')],
  ['clinical.record.sign', ALL_OWN, L('Assinar prontuários', 'Sign clinical records', 'Firmar historias clínicas'), { sensitive: true }],
  ['clinical.record.amend', ALL_OWN, L('Adicionar adendos a prontuários assinados', 'Add amendments to signed records', 'Agregar enmiendas a historias firmadas')],
  ['clinical.checklist.manage', ALL, L('Editar o modelo do Checklist Clínico', 'Edit the Clinical Checklist template', 'Editar la plantilla del Checklist Clínico')],
  ['clinical.procedure.read', ALL, L('Ver procedimentos', 'View procedures', 'Ver procedimientos')],
  ['clinical.procedure.manage', [P, O], L('Criar e editar procedimentos e preços', 'Create and edit procedures and prices', 'Crear y editar procedimientos y precios')],
  ['stock.product.read', ALL, L('Ver produtos', 'View products', 'Ver productos')],
  ['stock.product.manage', [P, O], L('Cadastrar e editar produtos', 'Register and edit products', 'Registrar y editar productos')],
  ['stock.lot.read', ALL, L('Ver lotes e estoque', 'View lots and stock', 'Ver lotes y stock')],
  ['stock.lot.receive', ALL, L('Receber mercadoria (novos lotes)', 'Receive goods (new lots)', 'Recibir mercadería (nuevos lotes)')],
  ['stock.lot.adjust', ALL, L('Ajustar, descartar e transferir estoque', 'Adjust, discard and transfer stock', 'Ajustar, descartar y transferir stock'), { sensitive: true }],
  ['stock.location.manage', ALL, L('Gerenciar locais de estoque', 'Manage stock locations', 'Gestionar ubicaciones de stock')],
  ['plans.plan.read', ALL_OWN, L('Ver Beauty Plans', 'View Beauty Plans', 'Ver Beauty Plans')],
  ['plans.plan.write', ALL_OWN, L('Criar e editar Beauty Plans', 'Create and edit Beauty Plans', 'Crear y editar Beauty Plans')],

  // ── Scope modules (one file each) ──
  ...MODULE_PERMISSIONS.flatMap((m) => m.defs),
];

const own = (keys: string[]) => keys.map((key) => ({ key, scope: 'own' as const }));
const clinic = (keys: string[]) => keys.map((key) => ({ key, scope: 'clinic' as const }));

/** Additions to the default role templates (owner already holds everything organization-wide). */
const BASE_ROLE_ADDITIONS: Record<string, { key: string; scope: ScopeType }[]> = {
  unit_manager: clinic([
    'patients.patient.read',
    'patients.patient.create',
    'patients.patient.update',
    'patients.patient.archive',
    'patients.contact.read',
    'patients.alert.read',
    'patients.consent.read',
    'clinical.session.read',
    'clinical.checklist.manage',
    'clinical.procedure.read',
    'stock.product.read',
    'stock.lot.read',
    'stock.lot.receive',
    'stock.lot.adjust',
    'stock.location.manage',
    'plans.plan.read',
    'copilot.conversation.use',
    'files.link.create',
    'files.upload.start',
    'files.clinic_asset.read',
  ]),
  professional: [
    ...own(['copilot.conversation.use', 'clinical.record.sign', 'clinical.record.amend']),
    ...clinic([
      'patients.patient.read',
      'patients.patient.create',
      'patients.patient.update',
      'patients.contact.read',
      'patients.alert.read',
      'patients.alert.manage',
      'patients.consent.read',
      'patients.consent.record',
      'patients.consent.revoke',
      'patients.photo.read',
      'patients.photo.create',
      'patients.photo.archive',
      'clinical.session.read',
      'clinical.session.manage',
      'clinical.record.read',
      'clinical.record.write',
      'clinical.procedure.read',
      'stock.product.read',
      'stock.lot.read',
      'plans.plan.read',
      'plans.plan.write',
    ]),
    ...clinic([
      'files.link.create',
      'files.upload.start',
      'files.scan_package.upload',
      'files.scan_package.read',
      'files.explanation_video.upload',
      'files.explanation_video.read',
      'files.incident_photo.upload',
      'files.incident_photo.read',
      'files.patient_photo.upload',
      'files.patient_photo.read',
      'files.clinical_document.upload',
      'files.clinical_document.read',
      'files.voice_audio.upload',
      'files.clinic_asset.read',
      'files.message_attachment.read',
    ]),
  ],
  reception: [
    ...own(['copilot.conversation.use']),
    ...clinic([
      'patients.patient.read',
      'patients.patient.create',
      'patients.patient.update',
      'patients.contact.read',
      'patients.alert.read',
      'patients.consent.read',
      'patients.consent.record',
      'clinical.session.read',
      'clinical.procedure.read',
      'stock.product.read',
      'stock.lot.read',
      'stock.lot.receive',
      'plans.plan.read',
    ]),
    ...clinic(['files.link.create', 'files.upload.start', 'files.message_attachment.upload', 'files.message_attachment.read', 'files.clinic_asset.read']),
  ],
  finance: ['clinical.procedure.read', 'stock.product.read', 'stock.lot.read', 'plans.plan.read'].map((key) => ({ key, scope: 'organization' as const })),
};

/** Base additions plus every module's additions. */
export const BUILD2_ROLE_ADDITIONS: Record<string, { key: string; scope: ScopeType }[]> = Object.fromEntries(
  ['owner', 'unit_manager', 'professional', 'reception', 'finance', 'platform_admin', 'platform_support', 'platform_sales'].map((k) => [
    k,
    [...(BASE_ROLE_ADDITIONS[k] ?? []), ...MODULE_PERMISSIONS.flatMap((m) => m.roles[k] ?? [])],
  ]),
);
