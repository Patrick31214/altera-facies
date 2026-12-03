import type { Tx } from '@af/db';
import type { Services } from '../actions/types';

/**
 * File kinds: what may be uploaded, by whom, how big, which real content types, whether it is
 * clinical (envelope-encrypted) and which consent the patient must have given. Other builds
 * register their own kinds.
 */
export interface FileKind {
  readonly kind: string;
  readonly clinical: boolean;
  readonly uploadPermission: string;
  readonly readPermission: string;
  readonly maxBytes: number;
  /** Real (sniffed) content types accepted. */
  readonly contentTypes: readonly string[];
  /** Declared content types accepted from clients (e.g. application/vnd.afscan+zip). */
  readonly declaredContentTypes?: readonly string[];
  readonly requiresPatient: boolean;
  /** Consent purpose the patient must hold (checked through the clinical module's hooks). */
  readonly consentPurpose?: string;
  /** Images get EXIF/GPS stripped and AVIF/WebP derivatives at these widths. */
  readonly imageDerivativeWidths?: readonly number[];
  /** Transient files (dictation audio) are deleted after processing. */
  readonly transient?: boolean;
}

const KINDS = new Map<string, FileKind>();

export function defineFileKind(kind: FileKind): FileKind {
  if (!/^[a-z][a-z0-9_]*$/.test(kind.kind)) throw new Error(`invalid file kind ${kind.kind}`);
  if (KINDS.has(kind.kind)) throw new Error(`file kind ${kind.kind} defined twice`);
  KINDS.set(kind.kind, kind);
  return kind;
}

export function fileKind(kind: string): FileKind | undefined {
  return KINDS.get(kind);
}

export function fileKinds(): FileKind[] {
  return [...KINDS.values()];
}

const MB = 1024 * 1024;
// HEIC/HEIF (HEVC) is not decodable with the bundled, patent-free codecs: browsers and the app send JPEG.
const IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
const PHOTO_WIDTHS = [320, 640, 1280, 2048];

defineFileKind({ kind: 'scan_package', clinical: true, uploadPermission: 'files.scan_package.upload', readPermission: 'files.scan_package.read', maxBytes: 150 * MB, contentTypes: ['application/zip'], declaredContentTypes: ['application/vnd.afscan+zip'], requiresPatient: true, consentPurpose: 'face_capture' });
defineFileKind({ kind: 'explanation_video', clinical: true, uploadPermission: 'files.explanation_video.upload', readPermission: 'files.explanation_video.read', maxBytes: 500 * MB, contentTypes: ['video/mp4', 'video/quicktime', 'video/webm'], requiresPatient: true, consentPurpose: 'explanation_video' });
defineFileKind({ kind: 'incident_photo', clinical: true, uploadPermission: 'files.incident_photo.upload', readPermission: 'files.incident_photo.read', maxBytes: 40 * MB, contentTypes: IMAGES, requiresPatient: true, imageDerivativeWidths: PHOTO_WIDTHS });
defineFileKind({ kind: 'patient_photo', clinical: true, uploadPermission: 'files.patient_photo.upload', readPermission: 'files.patient_photo.read', maxBytes: 40 * MB, contentTypes: IMAGES, requiresPatient: true, consentPurpose: 'photo_capture', imageDerivativeWidths: PHOTO_WIDTHS });
defineFileKind({ kind: 'clinical_document', clinical: true, uploadPermission: 'files.clinical_document.upload', readPermission: 'files.clinical_document.read', maxBytes: 50 * MB, contentTypes: ['application/pdf', ...IMAGES], requiresPatient: true, imageDerivativeWidths: [640, 1280] });
defineFileKind({ kind: 'message_attachment', clinical: true, uploadPermission: 'files.message_attachment.upload', readPermission: 'files.message_attachment.read', maxBytes: 64 * MB, contentTypes: ['application/pdf', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'video/mp4', ...IMAGES], requiresPatient: false, imageDerivativeWidths: [320, 1280] });
defineFileKind({ kind: 'voice_audio', clinical: true, uploadPermission: 'files.voice_audio.upload', readPermission: 'files.voice_audio.upload', maxBytes: 100 * MB, contentTypes: ['audio/webm', 'audio/ogg', 'audio/wav', 'audio/mp4', 'audio/mpeg', 'video/webm'], requiresPatient: false, transient: true });
defineFileKind({ kind: 'clinic_asset', clinical: false, uploadPermission: 'files.clinic_asset.upload', readPermission: 'files.clinic_asset.read', maxBytes: 10 * MB, contentTypes: ['image/png', 'image/jpeg', 'image/webp'], requiresPatient: false, imageDerivativeWidths: [128, 256, 512] });

/** Hooks the clinical module provides (patients and consents live there). */
export interface ClinicalFileHooks {
  patientInTenant(tx: Tx, orgId: string, patientId: string): Promise<boolean>;
  hasConsent(tx: Tx, orgId: string, patientId: string, purpose: string, at: Date): Promise<boolean>;
}

let hooks: ClinicalFileHooks | null = null;
export function registerClinicalFileHooks(h: ClinicalFileHooks): void {
  hooks = h;
}
/** Default deny: without the clinical module no patient-bound upload is accepted. */
export function clinicalFileHooks(): ClinicalFileHooks {
  return (
    hooks ?? {
      patientInTenant: () => Promise.resolve(false),
      hasConsent: () => Promise.resolve(false),
    }
  );
}

/** Runs in the worker once a file passed the scan and is available (e.g. link a photo, start a transcription). */
export type FileReadyHook = (services: Services, object: { id: string; organizationId: string | null; clinicId: string | null; kind: string; patientId: string | null; ownerType: string | null; ownerId: string | null; createdBy: string | null; metadata: Record<string, string> }) => Promise<void>;
const READY = new Map<string, FileReadyHook[]>();
export function onFileReady(kind: string, hook: FileReadyHook): void {
  READY.set(kind, [...(READY.get(kind) ?? []), hook]);
}
export function fileReadyHooks(kind: string): FileReadyHook[] {
  return READY.get(kind) ?? [];
}
