import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

type NodeEnv = 'development' | 'production' | 'test';

const MIN_PRODUCTION_SECRET_LENGTH = 32;

const getRequiredEnv = (source: NodeJS.ProcessEnv, key: string): string => {
  const value = source[key]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
};

const getOptionalEnv = (source: NodeJS.ProcessEnv, key: string, fallback: string): string => {
  const value = source[key]?.trim();
  return value && value.length > 0 ? value : fallback;
};

const parseNumberEnv = (source: NodeJS.ProcessEnv, key: string, fallback: number): number => {
  const raw = source[key]?.trim();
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

const parseJwtDurationEnv = (
  source: NodeJS.ProcessEnv,
  key: string,
  fallback: string,
): string | number => {
  const value = getOptionalEnv(source, key, fallback);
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

const parseDbTimezoneEnv = (
  source: NodeJS.ProcessEnv,
  key: string,
  fallback: string,
): { mysql2Timezone: string; sqlTimezone: string } => {
  const value = getOptionalEnv(source, key, fallback);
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

export const buildEnvConfig = (source: NodeJS.ProcessEnv = process.env) => {
  const nodeEnv = parseNodeEnv(source.NODE_ENV);
  const isProduction = nodeEnv === 'production';
  const corsOrigin = parseCorsOrigins(getOptionalEnv(source, 'CORS_ORIGIN', '*'));
  const jwtSecret = getRequiredEnv(source, 'JWT_SECRET');
  const rawRefreshSecret = source.JWT_REFRESH_SECRET?.trim();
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

  const dbTimezone = parseDbTimezoneEnv(source, 'DB_TIMEZONE', '+07:00');

  return {
    nodeEnv,
    isDevelopment: nodeEnv === 'development',
    isProduction,
    port: parseNumberEnv(source, 'PORT', 3009),

    cors: {
      origin: corsOrigin,
    },

    rateLimit: {
      apiMax: parseNumberEnv(source, 'API_RATE_LIMIT', 2000),
    },

    db: {
      host: getRequiredEnv(source, 'DB_HOST'),
      port: parseNumberEnv(source, 'DB_PORT', 3306),
      user: getRequiredEnv(source, 'DB_USER'),
      password: source.DB_PASSWORD ?? '',
      name: getRequiredEnv(source, 'DB_NAME'),
      connectionLimit: parseNumberEnv(source, 'DB_CONNECTION_LIMIT', 10),
      timezone: dbTimezone.mysql2Timezone,
      sqlTimezone: dbTimezone.sqlTimezone,
    },

    jwt: {
      secret: jwtSecret,
      expiresIn: parseJwtDurationEnv(source, 'JWT_EXPIRES_IN', '15m'),
      refreshSecret: jwtRefreshSecret,
      refreshExpiresIn: parseJwtDurationEnv(source, 'JWT_REFRESH_EXPIRES_IN', '7d'),
      isRefreshSecretDerived,
      isWeakSecret: jwtSecret.length < MIN_PRODUCTION_SECRET_LENGTH,
    },

    mail: {
      host: getOptionalEnv(source, 'SMTP_HOST', 'smtp.gmail.com'),
      port: parseNumberEnv(source, 'SMTP_PORT', 465),
      user: getOptionalEnv(source, 'MAIL_USER', ''),
      pass: getOptionalEnv(source, 'MAIL_PASS', ''),
      from: getOptionalEnv(source, 'MAIL_FROM', getOptionalEnv(source, 'MAIL_USER', '')),
    },

    upload: {
      dir: getOptionalEnv(source, 'UPLOAD_DIR', 'uploads'),
      maxFileSizeMb: parseNumberEnv(source, 'MAX_FILE_SIZE_MB', 5),
    },
  } as const;
};

export const env = buildEnvConfig(process.env);

export type EnvConfig = typeof env;

export default env;
