'use client';

import { ApiError } from '@af/sdk';
import type { TFunction } from '@/i18n';

/** The server's own message (pt-BR/en/es from its catalog) for an API failure; a generic text otherwise. */
export async function describeError(error: unknown, t: TFunction): Promise<string> {
  if (error instanceof ApiError) return error.message;
  const response = (error as { response?: Response } | null)?.response;
  if (response) {
    try {
      const body = (await response.clone().json()) as { error?: { message?: string } };
      if (body.error?.message) return body.error.message;
    } catch {
      // not JSON
    }
  }
  return t('common.errorGeneric');
}
