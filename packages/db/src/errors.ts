/**
 * 42501 covers both missing table privileges and row-level-security violations.
 * Maps PostgreSQL errors raised by our triggers and constraints to stable application codes. */
export type DbErrorCode =
  | 'founder_protected'
  | 'immutable_field'
  | 'hard_delete_forbidden'
  | 'append_only'
  | 'unique_violation'
  | 'foreign_key_violation'
  | 'check_violation'
  | 'not_null_violation'
  | 'serialization_failure'
  | 'insufficient_privilege'
  // Build 2
  | 'record_signed';

interface PgLikeError {
  code?: string;
  constraint?: string;
  message?: string;
}

export function dbErrorCode(error: unknown): DbErrorCode | null {
  const e = (error as { cause?: unknown })?.cause ?? error;
  const code = (e as PgLikeError)?.code ?? (error as PgLikeError)?.code;
  switch (code) {
    case 'AF001':
      return 'founder_protected';
    case 'AF002':
      return 'immutable_field';
    case 'AF003':
      return 'hard_delete_forbidden';
    case 'AF004':
      return 'append_only';
    case '23505':
      return 'unique_violation';
    case '23503':
      return 'foreign_key_violation';
    case '23514':
      return 'check_violation';
    case '23502':
      return 'not_null_violation';
    case '40001':
    case '40P01':
      return 'serialization_failure';
    case '42501':
      return 'insufficient_privilege';
    case 'AF201':
      return 'record_signed';
    default:
      return null;
  }
}

export function dbErrorConstraint(error: unknown): string | null {
  const e = (error as { cause?: unknown })?.cause ?? error;
  return (e as PgLikeError)?.constraint ?? null;
}
