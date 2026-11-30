import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

type NodeEnv = 'development' | 'production' | 'test';

const MIN_PRODUCTION_SECRET_LENGTH = 32;

const getRequiredEnv = (key: string): string => {
  const value = process.env[key]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
};

const getOptionalEnv = (key: string, fallback: string): string => {
  const value = process.env[key]?.trim();
  return value && value.length > 0 ? value : fallback;
};

const parseNumberEnv = (key: string, fallback: number): number => {
  const raw = process.env[key]?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${key} must be a positive number, received "${raw}"`);
  }
  return parsed;
};

const JWT_DURATION_PATTERN =
  /^(\d+(?:\.\d+)?)\s*(ms|msecs?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|y|yrs?|years?)?$/i;

const parseJwtDurationEnv = (key: string, fallback: string): string | number => {
  const value = getOptionalEnv(key, fallback);
  const match = JWT_DURATION_PATTERN.exec(value);
  const numericPart = match ? Number(match[1]) : Number.NaN;
  const unitPart = match?.[2];

  if (!match || !Number.isFinite(numericPart) || numericPart <= 0) {
    throw new Error(
      `Environment variable ${key} must be a valid positive duration (e.g. "15m", "7d", "3600"), received "${value}"`,
    );
  }

  // In jsonwebtoken, bare numeric strings (e.g. "3600") are parsed as milliseconds by `ms`,
  // whereas numeric values (e.g. 3600) are interpreted as seconds.
  if (!unitPart) {
    const seconds = Math.floor(numericPart);
    if (seconds < 1) {
      throw new Error(
        `Environment variable ${key} in seconds must be at least 1, received "${value}"`,
      );
    }
    return seconds;
  }

  return value;
};

const DB_TIMEZONE_PATTERN = /^(?:Z|([+-])(0\d|1[0-4]):([0-5]\d))$/;

const parseDbTimezoneEnv = (key: string, fallback: string): { mysql2Timezone: string; sqlTimezone: string } => {
  const value = getOptionalEnv(key, fallback);
  const match = DB_TIMEZONE_PATTERN.exec(value);
  if (!match) {
    throw new Error(
      `Environment variable ${key} must be "Z" or an offset like "+07:00" or "-05:00", received "${value}"`,
    );
  }
  if (value === 'Z') {
    return { mysql2Timezone: 'Z', sqlTimezone: '+00:00' };
  }
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours === 14 && minutes > 0) {
    throw new Error(
      `Environment variable ${key} offset must be between "-14:00" and "+14:00", received "${value}"`,
    );
  }
  return { mysql2Timezone: value, sqlTimezone: value };
};

const parseNodeEnv = (raw: string | undefined): NodeEnv => {
  if (raw === 'production' || raw === 'test' || raw === 'development') {
    return raw;
  }
  return 'development';
};

const parseCorsOrigins = (raw: string): string | string[] => {
  if (raw === '*') {
    return '*';
  }
  const origins = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  const firstOrigin = origins[0];
  if (!firstOrigin || origins.includes('*')) {
    return '*';
  }

  return origins.length === 1 ? firstOrigin : origins;
};

const nodeEnv = parseNodeEnv(process.env.NODE_ENV);
const isProduction = nodeEnv === 'production';
const corsOrigin = parseCorsOrigins(getOptionalEnv('CORS_ORIGIN', '*'));
const jwtSecret = getRequiredEnv('JWT_SECRET');
const rawRefreshSecret = process.env.JWT_REFRESH_SECRET?.trim();
const isRefreshSecretDerived = !rawRefreshSecret || rawRefreshSecret === jwtSecret;

if (isProduction) {
  if (corsOrigin === '*') {
    throw new Error('CORS_ORIGIN cannot be "*" in production. Configure explicit allowed origins.');
  }
  if (jwtSecret.length < MIN_PRODUCTION_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_PRODUCTION_SECRET_LENGTH} characters long in production`,
    );
  }
  if (!rawRefreshSecret || rawRefreshSecret.length < MIN_PRODUCTION_SECRET_LENGTH) {
    throw new Error(
      `JWT_REFRESH_SECRET must be explicitly set and at least ${MIN_PRODUCTION_SECRET_LENGTH} characters long in production`,
    );
  }
  if (rawRefreshSecret === jwtSecret) {
    throw new Error('JWT_REFRESH_SECRET must be different from JWT_SECRET in production');
  }
}

const jwtRefreshSecret =
  rawRefreshSecret && rawRefreshSecret !== jwtSecret
    ? rawRefreshSecret
    : crypto.createHash('sha256').update(`${jwtSecret}:retail-pos-refresh`).digest('hex');

const dbTimezone = parseDbTimezoneEnv('DB_TIMEZONE', '+07:00');

export const env = {
  nodeEnv,
  isDevelopment: nodeEnv === 'development',
  isProduction,
  port: parseNumberEnv('PORT', 3009),

  cors: {
    origin: corsOrigin,
  },

  rateLimit: {
    apiMax: parseNumberEnv('API_RATE_LIMIT', 1000),
  },

  db: {
    host: getRequiredEnv('DB_HOST'),
    port: parseNumberEnv('DB_PORT', 3306),
    user: getRequiredEnv('DB_USER'),
    password: process.env.DB_PASSWORD ?? '',
    name: getRequiredEnv('DB_NAME'),
    connectionLimit: parseNumberEnv('DB_CONNECTION_LIMIT', 10),
    timezone: dbTimezone.mysql2Timezone,
    sqlTimezone: dbTimezone.sqlTimezone,
  },

  jwt: {
    secret: jwtSecret,
    expiresIn: parseJwtDurationEnv('JWT_EXPIRES_IN', '15m'),
    refreshSecret: jwtRefreshSecret,
    refreshExpiresIn: parseJwtDurationEnv('JWT_REFRESH_EXPIRES_IN', '7d'),
    isRefreshSecretDerived,
    isWeakSecret: jwtSecret.length < MIN_PRODUCTION_SECRET_LENGTH,
  },

  mail: {
    host: getOptionalEnv('SMTP_HOST', 'smtp.gmail.com'),
    port: parseNumberEnv('SMTP_PORT', 465),
    user: getOptionalEnv('MAIL_USER', ''),
    pass: getOptionalEnv('MAIL_PASS', ''),
    from: getOptionalEnv('MAIL_FROM', getOptionalEnv('MAIL_USER', '')),
  },

  upload: {
    dir: getOptionalEnv('UPLOAD_DIR', 'uploads'),
    maxFileSizeMb: parseNumberEnv('MAX_FILE_SIZE_MB', 5),
  },
} as const;

export type EnvConfig = typeof env;

export default env;
