import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { getExecutor } from '../../config/db.config';
import type { UserRole } from '../../types/auth.types';

interface UserRow extends RowDataPacket {
  id: number;
  full_name: string;
  username: string;
  email: string | null;
  password: string;
  role: UserRole;
  is_active: number;
  token_version: number;
  created_at: Date;
  updated_at: Date;
}

interface SessionUserRow extends RowDataPacket {
  id: number;
  full_name: string;
  username: string;
  email: string | null;
  role: UserRole;
  is_active: number;
  token_version: number;
}

interface RefreshTokenRow extends RowDataPacket {
  id: number;
  user_id: number;
  token: string;
  expires_at: Date;
  created_at: Date;
}

interface PasswordResetRow extends RowDataPacket {
  id: number;
  user_id: number;
  otp_hash: string | null;
  reset_token_hash: string | null;
  attempts: number;
  expires_at: Date;
  verified_at: Date | null;
  is_unexpired: number;
  age_seconds: number;
  verified_age_seconds: number | null;
  created_at: Date;
}

export interface AuthUserRecord {
  id: number;
  fullName: string;
  username: string;
  email: string | null;
  password: string;
  role: UserRole;
  isActive: boolean;
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SessionUserRecord {
  id: number;
  fullName: string;
  username: string;
  email: string | null;
  role: UserRole;
  isActive: boolean;
  tokenVersion: number;
}

export type PublicAuthUser = Omit<AuthUserRecord, 'password' | 'tokenVersion'>;

export interface RefreshTokenRecord {
  id: number;
  userId: number;
  token: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface PasswordResetRecord {
  id: number;
  userId: number;
  otpHash: string | null;
  resetTokenHash: string | null;
  attempts: number;
  expiresAt: Date;
  verifiedAt: Date | null;
  isUnexpired: boolean;
  ageSeconds: number;
  verifiedAgeSeconds: number | null;
  createdAt: Date;
}

export interface UpdateProfileFields {
  fullName?: string;
  email?: string | null;
}

const USER_SELECT_COLUMNS = `
  id,
  full_name,
  username,
  email,
  password,
  role,
  is_active,
  token_version,
  created_at,
  updated_at
`;

const PASSWORD_RESET_SELECT_COLUMNS = `
  id,
  user_id,
  otp_hash,
  reset_token_hash,
  attempts,
  expires_at,
  verified_at,
  (expires_at > NOW()) AS is_unexpired,
  TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age_seconds,
  TIMESTAMPDIFF(SECOND, verified_at, NOW()) AS verified_age_seconds,
  created_at
`;

const mapUserRow = (row: UserRow): AuthUserRecord => ({
  id: Number(row.id),
  fullName: row.full_name,
  username: row.username,
  email: row.email,
  password: row.password,
  role: row.role,
  isActive: Boolean(row.is_active),
  tokenVersion: Number(row.token_version ?? 0),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapSessionUserRow = (row: SessionUserRow): SessionUserRecord => ({
  id: Number(row.id),
  fullName: row.full_name,
  username: row.username,
  email: row.email,
  role: row.role,
  isActive: Boolean(row.is_active),
  tokenVersion: Number(row.token_version ?? 0),
});

const mapRefreshTokenRow = (row: RefreshTokenRow): RefreshTokenRecord => ({
  id: Number(row.id),
  userId: Number(row.user_id),
  token: row.token,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

const mapPasswordResetRow = (row: PasswordResetRow): PasswordResetRecord => ({
  id: Number(row.id),
  userId: Number(row.user_id),
  otpHash: row.otp_hash,
  resetTokenHash: row.reset_token_hash,
  attempts: Number(row.attempts),
  expiresAt: row.expires_at,
  verifiedAt: row.verified_at,
  isUnexpired: Boolean(row.is_unexpired),
  ageSeconds: Math.max(0, Number(row.age_seconds ?? 0)),
  verifiedAgeSeconds:
    row.verified_age_seconds !== null && row.verified_age_seconds !== undefined
      ? Math.max(0, Number(row.verified_age_seconds))
      : null,
  createdAt: row.created_at,
});

export const findSessionUserById = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<SessionUserRecord | null> => {
  const db = getExecutor(connection);
  const [rows] = await db.query<SessionUserRow[]>(
    `SELECT id, full_name, username, email, role, is_active, token_version
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [id],
  );
  return rows[0] ? mapSessionUserRow(rows[0]) : null;
};

export const findUserByIdentifier = async (
  identifier: string,
  connection: PoolConnection | null = null,
): Promise<AuthUserRecord | null> => {
  const db = getExecutor(connection);
  const [rows] = await db.query<UserRow[]>(
    `SELECT ${USER_SELECT_COLUMNS}
     FROM users
     WHERE username = ? OR email = ?
     LIMIT 1`,
    [identifier, identifier],
  );
  return rows[0] ? mapUserRow(rows[0]) : null;
};

export const findUserByEmail = async (
  email: string,
  connection: PoolConnection | null = null,
  excludeUserId?: number,
): Promise<AuthUserRecord | null> => {
  const db = getExecutor(connection);
  if (excludeUserId !== undefined) {
    const [rows] = await db.query<UserRow[]>(
      `SELECT ${USER_SELECT_COLUMNS}
       FROM users
       WHERE email = ? AND id <> ?
       LIMIT 1`,
      [email, excludeUserId],
    );
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  const [rows] = await db.query<UserRow[]>(
    `SELECT ${USER_SELECT_COLUMNS}
     FROM users
     WHERE email = ?
     LIMIT 1`,
    [email],
  );
  return rows[0] ? mapUserRow(rows[0]) : null;
};

export const findUserById = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<AuthUserRecord | null> => {
  const db = getExecutor(connection);
  const [rows] = await db.query<UserRow[]>(
    `SELECT ${USER_SELECT_COLUMNS}
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [id],
  );
  return rows[0] ? mapUserRow(rows[0]) : null;
};

export const findUserByIdForUpdate = async (
  id: number,
  connection: PoolConnection,
): Promise<AuthUserRecord | null> => {
  const [rows] = await connection.query<UserRow[]>(
    `SELECT ${USER_SELECT_COLUMNS}
     FROM users
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [id],
  );
  return rows[0] ? mapUserRow(rows[0]) : null;
};

export const updateUserProfileById = async (
  userId: number,
  fields: UpdateProfileFields,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const updates: string[] = [];
  const params: Array<string | number | null> = [];

  if (fields.fullName !== undefined) {
    updates.push('full_name = ?');
    params.push(fields.fullName);
  }

  if (fields.email !== undefined) {
    updates.push('email = ?');
    params.push(fields.email);
  }

  if (updates.length === 0) {
    return 0;
  }

  params.push(userId);

  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE users
     SET ${updates.join(', ')}
     WHERE id = ?`,
    params,
  );
  return result.affectedRows;
};

export const updateUserPassword = async (
  userId: number,
  passwordHash: string,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE users
     SET password = ?
     WHERE id = ?`,
    [passwordHash, userId],
  );
  return result.affectedRows;
};

export const incrementUserTokenVersion = async (
  userId: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE users
     SET token_version = token_version + 1
     WHERE id = ?`,
    [userId],
  );
  return result.affectedRows;
};

export const upsertPasswordResetOtp = async (
  userId: number,
  otpHash: string,
  ttlMinutes: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO password_resets (user_id, otp_hash, reset_token_hash, attempts, expires_at, verified_at)
     VALUES (?, ?, NULL, 0, DATE_ADD(NOW(), INTERVAL ? MINUTE), NULL)
     ON DUPLICATE KEY UPDATE
       otp_hash = ?,
       reset_token_hash = NULL,
       attempts = 0,
       expires_at = DATE_ADD(NOW(), INTERVAL ? MINUTE),
       verified_at = NULL,
       created_at = CURRENT_TIMESTAMP`,
    [userId, otpHash, ttlMinutes, otpHash, ttlMinutes],
  );
  return result.affectedRows;
};

export const findPasswordResetByUserIdForUpdate = async (
  userId: number,
  connection: PoolConnection,
): Promise<PasswordResetRecord | null> => {
  const [rows] = await connection.query<PasswordResetRow[]>(
    `SELECT ${PASSWORD_RESET_SELECT_COLUMNS}
     FROM password_resets
     WHERE user_id = ?
     LIMIT 1
     FOR UPDATE`,
    [userId],
  );
  return rows[0] ? mapPasswordResetRow(rows[0]) : null;
};

export const incrementPasswordResetAttempts = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE password_resets
     SET attempts = attempts + 1
     WHERE id = ?`,
    [id],
  );
  return result.affectedRows;
};

export const markPasswordResetOtpVerified = async (
  id: number,
  resetTokenHash: string,
  ttlMinutes: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE password_resets
     SET otp_hash = NULL,
         reset_token_hash = ?,
         verified_at = NOW(),
         expires_at = DATE_ADD(NOW(), INTERVAL ? MINUTE)
     WHERE id = ?`,
    [resetTokenHash, ttlMinutes, id],
  );
  return result.affectedRows;
};

export const findValidPasswordResetByToken = async (
  resetTokenHash: string,
  connection: PoolConnection | null = null,
): Promise<PasswordResetRecord | null> => {
  const db = getExecutor(connection);
  const [rows] = await db.query<PasswordResetRow[]>(
    `SELECT ${PASSWORD_RESET_SELECT_COLUMNS}
     FROM password_resets
     WHERE reset_token_hash = ? AND verified_at IS NOT NULL AND expires_at > NOW()
     LIMIT 1`,
    [resetTokenHash],
  );
  return rows[0] ? mapPasswordResetRow(rows[0]) : null;
};

export const consumePasswordResetByToken = async (
  resetTokenHash: string,
  userId: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `DELETE FROM password_resets
     WHERE user_id = ? AND reset_token_hash = ? AND verified_at IS NOT NULL AND expires_at > NOW()`,
    [userId, resetTokenHash],
  );
  return result.affectedRows;
};

export const deleteUserPasswordReset = async (
  userId: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM password_resets WHERE user_id = ?',
    [userId],
  );
  return result.affectedRows;
};

export const deleteUserPasswordResetIfOtpMatches = async (
  userId: number,
  otpHash: string,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM password_resets WHERE user_id = ? AND otp_hash = ?',
    [userId, otpHash],
  );
  return result.affectedRows;
};

export const deleteExpiredPasswordResets = async (
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM password_resets WHERE expires_at <= NOW()',
  );
  return result.affectedRows;
};

export const createRefreshToken = async (
  userId: number,
  hashedToken: string,
  ttlSeconds: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO refresh_tokens (user_id, token, expires_at)
     VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [userId, hashedToken, ttlSeconds],
  );
  return Number(result.insertId);
};

export const findValidRefreshToken = async (
  hashedToken: string,
  connection: PoolConnection | null = null,
): Promise<RefreshTokenRecord | null> => {
  const db = getExecutor(connection);
  const [rows] = await db.query<RefreshTokenRow[]>(
    `SELECT id, user_id, token, expires_at, created_at
     FROM refresh_tokens
     WHERE token = ? AND expires_at > NOW()
     LIMIT 1`,
    [hashedToken],
  );
  return rows[0] ? mapRefreshTokenRow(rows[0]) : null;
};

export const deleteRefreshToken = async (
  hashedToken: string,
  userId?: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  if (userId !== undefined) {
    const [result] = await db.execute<ResultSetHeader>(
      'DELETE FROM refresh_tokens WHERE token = ? AND user_id = ?',
      [hashedToken, userId],
    );
    return result.affectedRows;
  }

  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM refresh_tokens WHERE token = ?',
    [hashedToken],
  );
  return result.affectedRows;
};

export const deleteAllUserRefreshTokens = async (
  userId: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM refresh_tokens WHERE user_id = ?',
    [userId],
  );
  return result.affectedRows;
};

export const deleteExpiredUserRefreshTokens = async (
  userId: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM refresh_tokens WHERE user_id = ? AND expires_at <= NOW()',
    [userId],
  );
  return result.affectedRows;
};

export const authModel = {
  findSessionUserById,
  findUserByIdentifier,
  findUserByEmail,
  findUserById,
  findUserByIdForUpdate,
  updateUserProfileById,
  updateUserPassword,
  incrementUserTokenVersion,
  upsertPasswordResetOtp,
  findPasswordResetByUserIdForUpdate,
  incrementPasswordResetAttempts,
  markPasswordResetOtpVerified,
  findValidPasswordResetByToken,
  consumePasswordResetByToken,
  deleteUserPasswordReset,
  deleteUserPasswordResetIfOtpMatches,
  deleteExpiredPasswordResets,
  createRefreshToken,
  findValidRefreshToken,
  deleteRefreshToken,
  deleteAllUserRefreshTokens,
  deleteExpiredUserRefreshTokens,
};

export default authModel;
