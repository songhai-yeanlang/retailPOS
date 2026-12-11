import ApiError from './api-error';

export const escapeLikePattern = (value: string): string => {
  return value.replace(/[!%_]/g, '!$&');
};

const getMySqlErrorCode = (error: unknown): string | null => {
  if (typeof error !== 'object' || error === null || !('code' in error) || typeof error.code !== 'string') {
    return null;
  }
  return error.code;
};

export const isForeignKeyReferenceError = (error: unknown): boolean => {
  const code = getMySqlErrorCode(error);
  return code === 'ER_ROW_IS_REFERENCED' || code === 'ER_ROW_IS_REFERENCED_2';
};

export const isDuplicateEntryError = (error: unknown): boolean => {
  return getMySqlErrorCode(error) === 'ER_DUP_ENTRY';
};

export const isDeadlockError = (error: unknown): boolean => {
  return getMySqlErrorCode(error) === 'ER_LOCK_DEADLOCK';
};

export const normalizeNullableText = (value: string | null | undefined): string | null | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value.trim() === '') {
    return null;
  }
  return value.trim();
};

export const normalizeNullableEmail = (value: string | null | undefined): string | null | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value.trim() === '') {
    return null;
  }
  return value.trim().toLowerCase();
};

export const normalizeNullableId = (value: number | string | null | undefined, label: string): number | null => {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw ApiError.badRequest(`${label} must be a positive integer`);
  }
  return parsed;
};

export const normalizeOptionalNullableId = (
  value: number | string | null | undefined,
  label: string,
): number | null | undefined => {
  if (value === undefined) {
    return undefined;
  }
  return normalizeNullableId(value, label);
};

export const sqlUtil = {
  escapeLikePattern,
  isForeignKeyReferenceError,
  isDuplicateEntryError,
  isDeadlockError,
  normalizeNullableText,
  normalizeNullableEmail,
  normalizeNullableId,
  normalizeOptionalNullableId,
};

export default sqlUtil;
