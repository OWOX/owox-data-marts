import { QueryFailedError } from 'typeorm';

const UNIQUE_CONSTRAINT_CODES = new Set([
  '23505',
  'ER_DUP_ENTRY',
  'ER_DUP_KEY',
  '1062',
  'SQLITE_CONSTRAINT_UNIQUE',
]);

export function isUniqueConstraintViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }

  const driverError = (
    error as QueryFailedError & {
      driverError?: {
        code?: string | number;
        errno?: string | number;
        message?: string;
        detail?: string;
        sqlMessage?: string;
      };
    }
  ).driverError;

  const code = String(driverError?.code ?? driverError?.errno ?? '').toUpperCase();
  if (UNIQUE_CONSTRAINT_CODES.has(code)) {
    return true;
  }

  const rawMessage = [
    error.message,
    driverError?.message,
    driverError?.detail,
    driverError?.sqlMessage,
  ]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' ')
    .toLowerCase();

  return (
    rawMessage.includes('duplicate') ||
    rawMessage.includes('unique constraint') ||
    rawMessage.includes('violates unique')
  );
}

const LOCK_CONFLICT_CODES = new Set<unknown>([
  'ER_LOCK_DEADLOCK',
  1213,
  'ER_LOCK_WAIT_TIMEOUT',
  1205,
]);

/**
 * Another transaction holds the lock: a MySQL deadlock or lock wait timeout, or a busy SQLite
 * database (SQLITE_BUSY and its extended codes). A later try can succeed.
 */
export function isLockConflict(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const { code, errno } = (error.driverError ?? {}) as { code?: unknown; errno?: unknown };
  return (
    LOCK_CONFLICT_CODES.has(code) ||
    LOCK_CONFLICT_CODES.has(errno) ||
    (typeof code === 'string' && code.startsWith('SQLITE_BUSY'))
  );
}
