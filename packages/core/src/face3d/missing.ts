import { AppError } from '../errors';
import { L, registerMessages } from '../i18n/index';

/**
 * Build 6A · the face engine is built but deliberately not started because a licensed file is missing (the server
 * has no FLAME 2023 Open file yet). The API and worker then know exactly what is missing: the Founder's system
 * status says it, and every 3D action answers face_engine_model_missing with a link to that status (never "Em
 * breve": the engine exists, it waits for the file).
 */

/** The licensed head model the engine needs (FLAME 2023 Open, CC-BY-4.0). */
export const FLAME_MODEL_FILE = 'flame2023_Open.pkl';

/** The Founder's system status of the 3D engine (the exact section). */
export const FACE_ENGINE_STATUS_PATH = '/founder/motor-3d#motor';

registerMessages({
  'errors.face_engine_model_missing': L(
    'O processamento 3D ainda não pode rodar neste servidor: falta instalar o modelo de cabeça licenciado (arquivo {file}, FLAME 2023 Open). Nada foi processado nem cobrado. O status do sistema mostra o que falta.',
    '3D processing cannot run on this server yet: the licensed head model is not installed (file {file}, FLAME 2023 Open). Nothing was processed or charged. The system status shows what is missing.',
    'El procesamiento 3D aún no puede funcionar en este servidor: falta instalar el modelo de cabeza con licencia (archivo {file}, FLAME 2023 Open). No se procesó ni cobró nada. El estado del sistema muestra lo que falta.',
  ),
});

/**
 * What the engine is missing, from the process environment: in production an engine URL without the pinned FLAME
 * digest means the file was never installed (the stack does not start the engine without it). Empty otherwise.
 */
export function faceEngineMissingFiles(env: {
  readonly NODE_ENV?: string | undefined;
  readonly FACE_ENGINE_URL?: string | undefined;
  readonly FACE_ENGINE_FLAME_MODEL_SHA256?: string | undefined;
}): readonly string[] {
  if (env.NODE_ENV !== 'production' || !env.FACE_ENGINE_URL) return [];
  return env.FACE_ENGINE_FLAME_MODEL_SHA256?.trim() ? [] : [FLAME_MODEL_FILE];
}

/** The answer of every 3D action while files are missing: what is missing and where the status is. */
export function faceEngineModelMissing(missing: readonly string[]): AppError {
  return new AppError('face_engine_model_missing', {
    details: { missing: [...missing], statusPath: FACE_ENGINE_STATUS_PATH },
    params: { file: missing.join(', ') },
  });
}

/** Turns "not configured" into the precise "model missing" answer when that is the reason. */
export function explainFaceEngineError(error: AppError, face3d: { readonly missing?: readonly string[] } | undefined): AppError {
  if (error.code === 'face_engine_not_configured' && face3d?.missing?.length) return faceEngineModelMissing(face3d.missing);
  return error;
}
