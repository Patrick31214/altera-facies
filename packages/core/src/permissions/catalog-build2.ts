import { L, type LocalizedText } from '../i18n/index';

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
];

const own = (keys: string[]) => keys.map((key) => ({ key, scope: 'own' as const }));
const clinic = (keys: string[]) => keys.map((key) => ({ key, scope: 'clinic' as const }));

/** Additions to the default role templates (owner already holds everything organization-wide). */
export const BUILD2_ROLE_ADDITIONS: Record<string, { key: string; scope: ScopeType }[]> = {
  unit_manager: clinic([
    'copilot.conversation.use',
    'files.link.create',
    'files.upload.start',
    'files.clinic_asset.read',
  ]),
  professional: [
    ...own(['copilot.conversation.use']),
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
    ...clinic(['files.link.create', 'files.upload.start', 'files.message_attachment.upload', 'files.message_attachment.read', 'files.clinic_asset.read']),
  ],
  finance: [],
};
