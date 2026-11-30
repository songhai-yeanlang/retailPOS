import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { SignOptions } from 'jsonwebtoken';
import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import env from '../../config/env.config';
import type { AuthUser } from '../../types/auth.types';
import type { RequestMetadata } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import logger from '../../utils/logger.util';
import mailer from '../../utils/mailer.util';
import { normalizeNullableEmail } from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import authModel from './auth.model';
import type { AuthUserRecord, PublicAuthUser, UpdateProfileFields } from './auth.model';

const BCRYPT_SALT_ROUNDS = 10;
const OTP_TTL_MINUTES = 5;
const MAX_OTP_ATTEMPTS = 5;
const RESET_TOKEN_TTL_MINUTES = 15;

export interface LoginInput {
  username: string;
  password: string;
}

export interface RefreshTokenInput {
  refreshToken: string;
}

export interface LogoutInput {
  refreshToken?: string;
  allDevices?: boolean;
}

export interface UpdateProfileInput {
  fullName?: string;
  email?: string | null;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface ForgotPasswordInput {
  email: string;
}

export interface VerifyOtpInput {
  email: string;
  otp: string;
}

export interface VerifyOtpResult {
  resetToken: string;
  expiresInMinutes: number;
}

export interface ResetPasswordInput {
  token: string;
  newPassword: string;
}

export interface AuthSessionResult {
  user: PublicAuthUser;
  accessToken: string;
  refreshToken: string;
}

interface GeneratedTokenPair {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

type VerifyOtpOutcome =
  | { ok: true; data: VerifyOtpResult }
  | { ok: false; error: ApiError };

const sanitizeUser = (user: AuthUserRecord): PublicAuthUser => ({
  id: user.id,
  fullName: user.fullName,
  username: user.username,
  email: user.email,
  role: user.role,
  isActive: user.isActive,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const hashToken = (rawToken: string): string => {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
};

const generateOtpCode = (): string => {
  return crypto.randomInt(100000, 1000000).toString();
};

const hashOtpForUser = (userId: number, otp: string): string => {
  return hashToken(`${userId}:${otp}`);
};

const safeEqualHex = (hexA: string, hexB: string): boolean => {
  if (hexA.length !== hexB.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(hexA, 'hex'), Buffer.from(hexB, 'hex'));
};

const generateTokenPair = (user: AuthUserRecord): GeneratedTokenPair => {
  const accessOptions: SignOptions = {
    algorithm: 'HS256',
    subject: String(user.id),
    expiresIn: env.jwt.expiresIn as SignOptions['expiresIn'],
  };

  const refreshOptions: SignOptions = {
    algorithm: 'HS256',
    subject: String(user.id),
    jwtid: crypto.randomUUID(),
    expiresIn: env.jwt.refreshExpiresIn as SignOptions['expiresIn'],
  };

  const accessToken = jwt.sign(
    {
      username: user.username,
      role: user.role,
      type: 'access',
    },
    env.jwt.secret,
    accessOptions,
  );

  const refreshToken = jwt.sign(
    {
      username: user.username,
      role: user.role,
      type: 'refresh',
    },
    env.jwt.refreshSecret,
    refreshOptions,
  );

  const decodedRefresh = jwt.decode(refreshToken);
  const expSeconds =
    typeof decodedRefresh === 'object' &&
    decodedRefresh !== null &&
    typeof decodedRefresh.exp === 'number'
      ? decodedRefresh.exp
      : Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;

  return {
    accessToken,
    refreshToken,
    refreshExpiresAt: new Date(expSeconds * 1000),
  };
};

const parseRefreshTokenSubject = (decoded: string | jwt.JwtPayload): number => {
  if (typeof decoded !== 'object' || decoded === null) {
    throw ApiError.unauthorized('Invalid refresh token');
  }

  if (!('type' in decoded) || decoded.type !== 'refresh') {
    throw ApiError.unauthorized('Invalid refresh token type');
  }

  const userId = Number(decoded.sub);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw ApiError.unauthorized('Invalid refresh token payload');
  }

  return userId;
};

export const getAuthenticatedSessionUser = async (userId: number): Promise<AuthUser> => {
  const user = await authModel.findSessionUserById(userId);
  if (!user) {
    throw ApiError.unauthorized('User account no longer exists');
  }

  if (!user.isActive) {
    throw ApiError.forbidden('User account is deactivated');
  }

  return {
    id: user.id,
    fullName: user.fullName,
    username: user.username,
    email: user.email,
    role: user.role,
  };
};

export const revokeAllUserSessions = async (
  userId: number,
  connection: PoolConnection | null = null,
): Promise<void> => {
  await authModel.deleteAllUserRefreshTokens(userId, connection);
  await authModel.deleteUserPasswordReset(userId, connection);
};

export const login = async (input: LoginInput, meta: RequestMetadata): Promise<AuthSessionResult> => {
  const user = await authModel.findUserByIdentifier(input.username);
  if (!user) {
    throw ApiError.unauthorized('Invalid username or password');
  }

  const isPasswordValid = await bcrypt.compare(input.password, user.password);
  if (!isPasswordValid) {
    throw ApiError.unauthorized('Invalid username or password');
  }

  if (!user.isActive) {
    throw ApiError.forbidden('User account is deactivated');
  }

  const { accessToken, refreshToken, refreshExpiresAt } = generateTokenPair(user);

  return withTransaction(async (connection) => {
    await authModel.deleteExpiredUserRefreshTokens(user.id, connection);
    await authModel.deleteUserPasswordReset(user.id, connection);
    await authModel.createRefreshToken(
      user.id,
      hashToken(refreshToken),
      refreshExpiresAt,
      connection,
    );

    await auditLogsService.recordAuditLog(
      {
        userId: user.id,
        action: 'LOGIN',
        tableName: 'users',
        recordId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return {
      user: sanitizeUser(user),
      accessToken,
      refreshToken,
    };
  });
};

export const refreshTokens = async (input: RefreshTokenInput): Promise<AuthSessionResult> => {
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(input.refreshToken, env.jwt.refreshSecret, {
      algorithms: ['HS256'],
    });
  } catch (error: unknown) {
    if (error instanceof jwt.TokenExpiredError) {
      throw ApiError.unauthorized('Refresh token has expired');
    }
    throw ApiError.unauthorized('Invalid refresh token');
  }

  const tokenUserId = parseRefreshTokenSubject(decoded);
  const hashedIncomingToken = hashToken(input.refreshToken);

  return withTransaction(async (connection) => {
    const storedToken = await authModel.findValidRefreshToken(
      hashedIncomingToken,
      connection,
    );
    if (!storedToken || storedToken.userId !== tokenUserId) {
      throw ApiError.unauthorized('Refresh token is invalid or has been revoked');
    }

    const user = await authModel.findUserById(storedToken.userId, connection);
    if (!user) {
      throw ApiError.unauthorized('User account no longer exists');
    }

    if (!user.isActive) {
      throw ApiError.forbidden('User account is deactivated');
    }

    const deletedRows = await authModel.deleteRefreshToken(
      hashedIncomingToken,
      user.id,
      connection,
    );
    if (deletedRows === 0) {
      throw ApiError.unauthorized('Refresh token is invalid or has been revoked');
    }

    await authModel.deleteExpiredUserRefreshTokens(user.id, connection);

    const { accessToken, refreshToken, refreshExpiresAt } = generateTokenPair(user);
    await authModel.createRefreshToken(
      user.id,
      hashToken(refreshToken),
      refreshExpiresAt,
      connection,
    );

    return {
      user: sanitizeUser(user),
      accessToken,
      refreshToken,
    };
  });
};

export const logout = async (userId: number, input: LogoutInput, meta: RequestMetadata): Promise<void> => {
  await withTransaction(async (connection) => {
    if (input.allDevices) {
      await authModel.deleteAllUserRefreshTokens(userId, connection);
    } else if (input.refreshToken) {
      await authModel.deleteRefreshToken(
        hashToken(input.refreshToken),
        userId,
        connection,
      );
    }

    await auditLogsService.recordAuditLog(
      {
        userId,
        action: input.allDevices ? 'LOGOUT_ALL' : 'LOGOUT',
        tableName: 'users',
        recordId: userId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );
  });
};

export const getMe = async (userId: number): Promise<PublicAuthUser> => {
  const user = await authModel.findUserById(userId);
  if (!user) {
    throw ApiError.notFound('User account not found');
  }
  return sanitizeUser(user);
};

export const updateMe = async (
  userId: number,
  input: UpdateProfileInput,
  meta: RequestMetadata,
): Promise<PublicAuthUser> => {
  const normalizedFullName = input.fullName !== undefined ? input.fullName.trim() : undefined;
  const normalizedEmail = normalizeNullableEmail(input.email);

  if (normalizedFullName !== undefined && normalizedFullName.length === 0) {
    throw ApiError.badRequest('Full name cannot be empty');
  }

  return withTransaction(async (connection) => {
    const existing = await authModel.findUserByIdForUpdate(userId, connection);
    if (!existing) {
      throw ApiError.notFound('User account not found');
    }

    if (!existing.isActive) {
      throw ApiError.forbidden('User account is deactivated');
    }

    const fieldsToUpdate: UpdateProfileFields = {};

    if (normalizedFullName !== undefined && normalizedFullName !== existing.fullName) {
      fieldsToUpdate.fullName = normalizedFullName;
    }

    if (normalizedEmail !== undefined && normalizedEmail !== existing.email) {
      if (normalizedEmail !== null) {
        const duplicateEmail = await authModel.findUserByEmail(normalizedEmail, connection, existing.id);
        if (duplicateEmail) {
          throw ApiError.conflict('Email already exists');
        }
      }
      fieldsToUpdate.email = normalizedEmail;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      return sanitizeUser(existing);
    }

    await authModel.updateUserProfileById(existing.id, fieldsToUpdate, connection);

    if (fieldsToUpdate.email !== undefined) {
      await authModel.deleteUserPasswordReset(existing.id, connection);
    }

    const updated = await authModel.findUserById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated profile');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: existing.id,
        action: 'UPDATE_PROFILE',
        tableName: 'users',
        recordId: updated.id,
        oldValues: { fullName: existing.fullName, email: existing.email },
        newValues: { fullName: updated.fullName, email: updated.email },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return sanitizeUser(updated);
  });
};

export const changePassword = async (
  userId: number,
  input: ChangePasswordInput,
  meta: RequestMetadata,
): Promise<void> => {
  const user = await authModel.findUserById(userId);
  if (!user) {
    throw ApiError.notFound('User account not found');
  }

  if (!user.isActive) {
    throw ApiError.forbidden('User account is deactivated');
  }

  const isCurrentValid = await bcrypt.compare(input.currentPassword, user.password);
  if (!isCurrentValid) {
    throw ApiError.badRequest('Current password is incorrect');
  }

  if (input.currentPassword === input.newPassword) {
    throw ApiError.badRequest('New password must be different from current password');
  }

  const newPasswordHash = await bcrypt.hash(input.newPassword, BCRYPT_SALT_ROUNDS);

  await withTransaction(async (connection) => {
    await authModel.updateUserPassword(userId, newPasswordHash, connection);
    await revokeAllUserSessions(userId, connection);

    await auditLogsService.recordAuditLog(
      {
        userId,
        action: 'CHANGE_PASSWORD',
        tableName: 'users',
        recordId: userId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );
  });
};

export const forgotPassword = async (input: ForgotPasswordInput, meta: RequestMetadata): Promise<void> => {
  await authModel.deleteExpiredPasswordResets();

  const user = await authModel.findUserByEmail(input.email.toLowerCase());
  if (!user || !user.isActive || !user.email) {
    return;
  }

  const otpCode = generateOtpCode();
  const otpHash = hashOtpForUser(user.id, otpCode);

  await authModel.upsertPasswordResetOtp(user.id, otpHash, OTP_TTL_MINUTES);

  try {
    await mailer.sendPasswordResetOtpEmail(
      user.email,
      user.fullName,
      otpCode,
      OTP_TTL_MINUTES,
    );
  } catch (error: unknown) {
    try {
      await authModel.deleteUserPasswordResetIfOtpMatches(user.id, otpHash);
    } catch (cleanupError: unknown) {
      logger.warn('Failed to clear password reset OTP after SMTP error', cleanupError);
    }
    logger.error('Failed to send password reset OTP email', error);
    throw ApiError.internal('Failed to send OTP email. Please try again later.');
  }

  await auditLogsService.recordAuditLog({
    userId: user.id,
    action: 'FORGOT_PASSWORD',
    tableName: 'users',
    recordId: user.id,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
  });
};

export const verifyOtp = async (input: VerifyOtpInput, meta: RequestMetadata): Promise<VerifyOtpResult> => {
  const normalizedEmail = input.email.toLowerCase();

  const outcome = await withTransaction<VerifyOtpOutcome>(async (connection) => {
    const user = await authModel.findUserByEmail(normalizedEmail, connection);
    if (!user || !user.isActive) {
      return { ok: false, error: ApiError.badRequest('Invalid or expired OTP code') };
    }

    const resetRecord = await authModel.findPasswordResetByUserIdForUpdate(user.id, connection);
    if (!resetRecord || !resetRecord.otpHash || !resetRecord.isUnexpired) {
      if (resetRecord && !resetRecord.isUnexpired) {
        await authModel.deleteUserPasswordReset(user.id, connection);
      }
      return { ok: false, error: ApiError.badRequest('Invalid or expired OTP code') };
    }

    const incomingOtpHash = hashOtpForUser(user.id, input.otp);
    const isOtpValid = safeEqualHex(incomingOtpHash, resetRecord.otpHash);

    if (!isOtpValid) {
      const nextAttempts = resetRecord.attempts + 1;
      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        await authModel.deleteUserPasswordReset(user.id, connection);
      } else {
        await authModel.incrementPasswordResetAttempts(resetRecord.id, connection);
      }
      return { ok: false, error: ApiError.badRequest('Invalid or expired OTP code') };
    }

    const rawResetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = hashToken(rawResetToken);

    await authModel.markPasswordResetOtpVerified(
      resetRecord.id,
      resetTokenHash,
      RESET_TOKEN_TTL_MINUTES,
      connection,
    );

    await auditLogsService.recordAuditLog(
      {
        userId: user.id,
        action: 'VERIFY_OTP',
        tableName: 'users',
        recordId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return {
      ok: true,
      data: {
        resetToken: rawResetToken,
        expiresInMinutes: RESET_TOKEN_TTL_MINUTES,
      },
    };
  });

  if (!outcome.ok) {
    throw outcome.error;
  }

  return outcome.data;
};

export const resetPassword = async (input: ResetPasswordInput, meta: RequestMetadata): Promise<void> => {
  const resetTokenHash = hashToken(input.token);
  const resetRecord = await authModel.findValidPasswordResetByToken(resetTokenHash);

  if (!resetRecord) {
    throw ApiError.badRequest('Invalid or expired password reset token');
  }

  const user = await authModel.findUserById(resetRecord.userId);
  if (!user) {
    throw ApiError.badRequest('Invalid or expired password reset token');
  }

  if (!user.isActive) {
    throw ApiError.forbidden('User account is deactivated');
  }

  const newPasswordHash = await bcrypt.hash(input.newPassword, BCRYPT_SALT_ROUNDS);

  await withTransaction(async (connection) => {
    const lockedUser = await authModel.findUserByIdForUpdate(user.id, connection);
    if (!lockedUser) {
      throw ApiError.badRequest('Invalid or expired password reset token');
    }

    if (!lockedUser.isActive) {
      throw ApiError.forbidden('User account is deactivated');
    }

    const consumedRows = await authModel.consumePasswordResetByToken(
      resetTokenHash,
      lockedUser.id,
      connection,
    );
    if (consumedRows === 0) {
      throw ApiError.badRequest('Invalid or expired password reset token');
    }

    await authModel.updateUserPassword(lockedUser.id, newPasswordHash, connection);
    await authModel.deleteAllUserRefreshTokens(lockedUser.id, connection);

    await auditLogsService.recordAuditLog(
      {
        userId: lockedUser.id,
        action: 'RESET_PASSWORD',
        tableName: 'users',
        recordId: lockedUser.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );
  });
};

export const authService = {
  getAuthenticatedSessionUser,
  revokeAllUserSessions,
  login,
  refreshTokens,
  logout,
  getMe,
  updateMe,
  changePassword,
  forgotPassword,
  verifyOtp,
  resetPassword,
};

export default authService;
