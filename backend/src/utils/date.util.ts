import env from '../config/env.config';
import ApiError from './api-error';

export const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
export const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|([+-])(\d{2}):(\d{2}))?$/;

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
  const tzHour = dateTimeMatch[10] !== undefined ? Number(dateTimeMatch[10]) : 0;
  const tzMinute = dateTimeMatch[11] !== undefined ? Number(dateTimeMatch[11]) : 0;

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

const parseDateInTimezoneInternal = (
  rawDate: string,
  boundary: 'start' | 'end',
  tzOffset: string,
  fieldLabel: string,
): ParsedDateBoundary => {
  const trimmed = rawDate.trim();
  const offsetMinutes = parseTimezoneOffsetMinutes(tzOffset);

  const dateOnlyMatch = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw ApiError.badRequest(`Invalid ${fieldLabel} value`);
    }

    const timeSuffix = boundary === 'start' ? '00:00:00' : '23:59:59';
    const utcMs =
      boundary === 'start'
        ? Date.UTC(year, month - 1, day, 0, 0, 0, 0) - offsetMinutes * 60_000
        : Date.UTC(year, month - 1, day, 23, 59, 59, 999) - offsetMinutes * 60_000;

    return {
      sqlValue: `${trimmed} ${timeSuffix}`,
      timestampMs: utcMs,
    };
  }

  const dateTimeMatch = ISO_DATETIME_REGEX.exec(trimmed);
  if (!dateTimeMatch) {
    throw ApiError.badRequest(`Invalid ${fieldLabel} value`);
  }

  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hour = Number(dateTimeMatch[4]);
  const minute = Number(dateTimeMatch[5]);
  const second = Number(dateTimeMatch[6]);
  const fraction = dateTimeMatch[7];
  const explicitTz = dateTimeMatch[8];
  const tzHour = dateTimeMatch[10] !== undefined ? Number(dateTimeMatch[10]) : 0;
  const tzMinute = dateTimeMatch[11] !== undefined ? Number(dateTimeMatch[11]) : 0;

  if (
    !isValidCalendarDate(year, month, day) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMinute > 59
  ) {
    throw ApiError.badRequest(`Invalid ${fieldLabel} value`);
  }

  // Naive ISO datetime (no explicit Z / ±HH:MM): interpret wall-clock time in DB timezone, not Node OS timezone
  if (!explicitTz) {
    const ms = fraction ? Number(fraction.slice(0, 3).padEnd(3, '0')) : 0;
    const utcMs =
      Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;

    return {
      sqlValue: `${dateTimeMatch[1]}-${dateTimeMatch[2]}-${dateTimeMatch[3]} ${dateTimeMatch[4]}:${dateTimeMatch[5]}:${dateTimeMatch[6]}`,
      timestampMs: utcMs,
    };
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw ApiError.badRequest(`Invalid ${fieldLabel} value`);
  }

  return {
    sqlValue: parsed,
    timestampMs: parsed.getTime(),
  };
};

export const parseDateBoundaryInTimezone = (
  rawDate: string,
  boundary: 'start' | 'end',
  tzOffset: string = env.db.timezone,
): ParsedDateBoundary => {
  return parseDateInTimezoneInternal(rawDate, boundary, tzOffset, `${boundary}Date`);
};

export const parseDateBoundary = (
  rawDate: string,
  boundary: 'start' | 'end',
  tzOffset: string = env.db.timezone,
): ParsedDateBoundary => {
  return parseDateBoundaryInTimezone(rawDate, boundary, tzOffset);
};

export const resolveDateRange = (
  startDate?: string,
  endDate?: string,
  tzOffset: string = env.db.timezone,
): { sqlStartDate?: Date | string; sqlEndDate?: Date | string } => {
  const startBoundary = startDate ? parseDateBoundaryInTimezone(startDate, 'start', tzOffset) : undefined;
  const endBoundary = endDate ? parseDateBoundaryInTimezone(endDate, 'end', tzOffset) : undefined;

  if (startBoundary && endBoundary && startBoundary.timestampMs > endBoundary.timestampMs) {
    throw ApiError.badRequest('endDate must be greater than or equal to startDate');
  }

  return {
    sqlStartDate: startBoundary?.sqlValue,
    sqlEndDate: endBoundary?.sqlValue,
  };
};

export const parseDateOrDefaultNow = (
  rawDate: string | undefined,
  fieldLabel = 'date',
  tzOffset: string = env.db.timezone,
): Date | string => {
  if (!rawDate) {
    return new Date();
  }

  return parseDateInTimezoneInternal(rawDate, 'start', tzOffset, fieldLabel).sqlValue;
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
