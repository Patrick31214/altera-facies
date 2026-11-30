'use client';

import { ApiError } from '@af/sdk';
import { useT } from '@/lib/app-context';

/** Shows an API error (already localized by the API) with its request id for support. */
export function ErrorText({ error }: { error: unknown }) {
  const t = useT();
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : t('common.errorGeneric');
  const id = error instanceof ApiError ? error.requestId : '';
  return (
    <p role="alert" className="af-error-text">
      {message}
      {id ? <span className="af-error-text__id"> {t('common.requestId', { id })}</span> : null}
    </p>
  );
}

/** Field errors from a validation_failed response, keyed by field path. */
export function fieldErrors(error: unknown): Record<string, string> {
  return error instanceof ApiError && error.code === 'validation_failed' ? error.fields : {};
}
