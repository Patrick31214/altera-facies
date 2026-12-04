'use client';

import { ApiError } from '@af/sdk';
import type { MessageKey } from '@/i18n';
import Link from 'next/link';
import { useApp } from '@/lib/app-context';

/** API errors of the 3D pages that deserve a specific explanation (what happened and what to do). */
const GUIDED: Readonly<Record<string, MessageKey>> = {
  consent_required: 'face3dPages.error.consent_required',
  face_engine_not_configured: 'face3dPages.error.face_engine_not_configured',
  face_engine_unavailable: 'face3dPages.error.face_engine_unavailable',
  // Build 6A
  face_engine_model_missing: 'face3dPages.error.face_engine_model_missing',
  spend_paused: 'face3dPages.error.spend_paused',
  spend_limit_reached: 'face3dPages.error.spend_limit_reached',
  file_not_ready: 'face3dPages.error.file_not_ready',
  file_rejected: 'face3dPages.error.file_rejected',
  upload_expired: 'face3dPages.error.upload_expired',
  checksum_mismatch: 'face3dPages.error.checksum_mismatch',
  file_too_large: 'face3dPages.error.file_too_large',
  content_type_not_allowed: 'face3dPages.error.content_type_not_allowed',
  permission_denied: 'face3dPages.error.permission_denied',
  reconstruction_state: 'face3dPages.error.reconstruction_state',
  invalid_state: 'face3dPages.error.invalid_state',
  ai_unavailable: 'face3dPages.error.ai_unavailable',
  rate_limited: 'face3dPages.error.rate_limited',
  price_changed: 'face3dPages.error.price_changed',
};

/** The catalog key that explains an error, or null to show the API's own (localised) message. */
export function guidedErrorKey(error: unknown): MessageKey | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return null;
  if (code === 'permission_denied' && error instanceof ApiError && typeof error.details.entitlement === 'string')
    return 'face3dPages.error.entitlement';
  return GUIDED[code] ?? null;
}

/** A failed action: a clear explanation, the API's request id for support. */
export function ActionError({ error, className }: { error: unknown; className?: string }) {
  const { t, can } = useApp();
  if (!error) return null;
  if ((error as { name?: unknown }).name === 'AbortError') return null;
  const key = guidedErrorKey(error);
  const message = key
    ? t(key)
    : error instanceof ApiError
      ? error.message
      : error instanceof TypeError
        ? t('face3dPages.error.network')
        : t('common.errorGeneric');
  const id = error instanceof ApiError ? error.requestId : '';
  return (
    <p role="alert" className={className ? `af-error-text ${className}` : 'af-error-text'}>
      {message}
      {/* Build 6A · what is missing is on the system status: straight there for whoever can open it. */}
      {error instanceof ApiError && error.code === 'face_engine_model_missing' ? (
        typeof error.details.statusPath === 'string' && can('platform.face_engine.read', { kind: 'platform' }) ? (
          <>
            {' '}
            <Link href={error.details.statusPath}>{t('face3dPages.error.statusLink')}</Link>
          </>
        ) : (
          <> {t('face3dPages.error.statusElsewhere')}</>
        )
      ) : null}
      {id ? <span className="af-error-text__id"> {t('common.requestId', { id })}</span> : null}
    </p>
  );
}
