import ApiError from './api-error';

export const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
export const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))?$/;

export interface ParsedDateBoundary {
  sqlValue: Date | string;
  timestampMs: number;
}

export const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
};

export const isValidIsoDateOrDateTime = (value: string): boolean => {
  const dateOnlyMatch = DATE_ONLY_REGEX.exec(value);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    return isValidCalendarDate(year, month, day);
  }

  const dateTimeMatch = ISO_DATETIME_REGEX.exec(value);
  if (!dateTimeMatch) {
    return false;
  }

  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hour = Number(dateTimeMatch[4]);
  const minute = Number(dateTimeMatch[5]);
  const second = Number(dateTimeMatch[6]);
  const tzHour = dateTimeMatch[8] !== undefined ? Number(dateTimeMatch[8]) : 0;
  const tzMinute = dateTimeMatch[9] !== undefined ? Number(dateTimeMatch[9]) : 0;

  return (
    isValidCalendarDate(year, month, day) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    tzHour <= 23 &&
    tzMinute <= 59 &&
    !Number.isNaN(Date.parse(value))
  );
};

export const parseDateBoundary = (rawDate: string, boundary: 'start' | 'end'): ParsedDateBoundary => {
  const dateOnlyMatch = DATE_ONLY_REGEX.exec(rawDate);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const timeSuffix = boundary === 'start' ? '00:00:00' : '23:59:59';
    const parsed =
      boundary === 'start'
        ? new Date(year, month - 1, day, 0, 0, 0, 0)
        : new Date(year, month - 1, day, 23, 59, 59, 999);

    if (Number.isNaN(parsed.getTime())) {
      throw ApiError.badRequest(`Invalid ${boundary}Date value`);
    }

    return {
      sqlValue: `${rawDate} ${timeSuffix}`,
      timestampMs: parsed.getTime(),
    };
  }

  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) {
    throw ApiError.badRequest(`Invalid ${boundary}Date value`);
  }

  return {
    sqlValue: parsed,
    timestampMs: parsed.getTime(),
  };
};

export const resolveDateRange = (
  startDate?: string,
  endDate?: string,
): { sqlStartDate?: Date | string; sqlEndDate?: Date | string } => {
  const startBoundary = startDate ? parseDateBoundary(startDate, 'start') : undefined;
  const endBoundary = endDate ? parseDateBoundary(endDate, 'end') : undefined;

  if (startBoundary && endBoundary && startBoundary.timestampMs > endBoundary.timestampMs) {
    throw ApiError.badRequest('endDate must be greater than or equal to startDate');
  }

  return {
    sqlStartDate: startBoundary?.sqlValue,
    sqlEndDate: endBoundary?.sqlValue,
  };
};

export const parseDateOrDefaultNow = (rawDate: string | undefined, fieldLabel = 'date'): Date | string => {
  if (!rawDate) {
    return new Date();
  }
  if (DATE_ONLY_REGEX.test(rawDate)) {
    return `${rawDate} 00:00:00`;
  }
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) {
    throw ApiError.badRequest(`Invalid ${fieldLabel} value`);
  }
  return parsed;
};

const parseTimezoneOffsetMinutes = (tzOffset: string): number => {
  if (tzOffset === 'Z') {
    return 0;
  }
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(tzOffset);
  if (!match) {
    return 0;
  }
  const sign = match[1] === '-' ? -1 : 1;
  return sign * (Number(match[2]) * 60 + Number(match[3]));
};

export const parseDateBoundaryInTimezone = (
  rawDate: string,
  boundary: 'start' | 'end',
  tzOffset: string,
): ParsedDateBoundary => {
  const dateOnlyMatch = DATE_ONLY_REGEX.exec(rawDate);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const timeSuffix = boundary === 'start' ? '00:00:00' : '23:59:59';
    const offsetMinutes = parseTimezoneOffsetMinutes(tzOffset);
    const utcMs =
      boundary === 'start'
        ? Date.UTC(year, month - 1, day, 0, 0, 0, 0) - offsetMinutes * 60_000
        : Date.UTC(year, month - 1, day, 23, 59, 59, 999) - offsetMinutes * 60_000;

    return {
      sqlValue: `${rawDate} ${timeSuffix}`,
      timestampMs: utcMs,
    };
  }

  return parseDateBoundary(rawDate, boundary);
};

export const formatDateYmdInTimezone = (date: Date, tzOffset: string): string => {
  const offsetMinutes = parseTimezoneOffsetMinutes(tzOffset);
  const shifted = new Date(date.getTime() + offsetMinutes * 60_000);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
};

export const dateUtil = {
  DATE_ONLY_REGEX,
  ISO_DATETIME_REGEX,
  isValidCalendarDate,
  isValidIsoDateOrDateTime,
  parseDateBoundary,
  parseDateBoundaryInTimezone,
  resolveDateRange,
  parseDateOrDefaultNow,
  formatDateYmdInTimezone,
};

export default dateUtil;
