import { z } from 'zod';
import { clampLimit, decodeCursor, InvalidCursorError, type CursorValue } from '@af/db';
import { AppError } from '../errors';
import type { ActionContext } from '../actions/types';
import { L, type LocalizedText } from '../i18n/index';

export const zId = () => z.uuid();
/**
 * A boolean input that also arrives as a query string (?archived=true). Only true/false (or 1/0) are
 * accepted: a plain coercion to boolean would read the string "false" as true.
 */
export const zBool = () => z.union([z.boolean(), z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')]);
export const zIso = () => z.iso.datetime({ offset: true });
export const zIsoNullable = () => zIso().nullable();
export const iso = (d: Date) => d.toISOString();
export const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Keyset pagination input (?limit=50&cursor=…). */
export const zPageInput = {
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(1024).optional(),
};

export function pageOutput<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() });
}

export function readCursor(cursor: string | undefined, length: number): CursorValue[] | null {
  if (!cursor) return null;
  try {
    return decodeCursor(cursor, length);
  } catch (error) {
    if (error instanceof InvalidCursorError) throw new AppError('invalid_cursor');
    throw error;
  }
}

export const pageLimit = (limit: number | undefined) => clampLimit(limit);

export const zReason = () => z.string().trim().min(3).max(500);

export const zLocale = () => z.enum(['pt-BR', 'en', 'es']);

export function requireActor(ctx: ActionContext) {
  if (!ctx.actor) throw new AppError('unauthenticated');
  return ctx.actor;
}

/**
 * Turns a create-shape into an update-shape: every field optional and *without* defaults
 * (a partial update must never reset fields the caller did not send).
 */
export function partialShape<T extends Record<string, z.ZodType>>(shape: T): { [K in keyof T]: z.ZodOptional<z.ZodType<z.output<T[K]>, z.input<T[K]>>> } {
  const out: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(shape)) {
    const inner = v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : v;
    out[k] = inner.optional();
  }
  return out as never;
}

export const okOutput = z.object({ ok: z.literal(true) });
export const OK = { ok: true as const };

/** Summary labels for actions (pt-BR, en, es). */
export const S = (pt: string, en: string, es: string): LocalizedText => L(pt, en, es);
