import ApiError from './api-error';

export const escapeLikePattern = (value: string): string => {
  return value.replace(/[!%_]/g, '!$&');
};

export const isForeignKeyReferenceError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  return error.code === 'ER_ROW_IS_REFERENCED' || error.code === 'ER_ROW_IS_REFERENCED_2';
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
  normalizeNullableText,
  normalizeNullableEmail,
  normalizeNullableId,
  normalizeOptionalNullableId,
};

export default sqlUtil;
