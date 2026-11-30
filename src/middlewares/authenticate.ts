import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import env from '../config/env.config';
import authService from '../modules/auth/auth.service';
import type { UserRole } from '../types/auth.types';
import ApiError from '../utils/api-error';

interface AccessTokenClaims {
  userId: number;
  tokenVersion: number;
}

const MAX_BEARER_TOKEN_LENGTH = 2048;
const POSITIVE_INT_STRING_REGEX = /^[1-9]\d*$/;

const extractBearerToken = (authHeader: string | undefined): string | null => {
  if (!authHeader) {
    return null;
  }

  const parts = authHeader.trim().split(/\s+/);
  const [scheme, token] = parts;
  if (
    parts.length !== 2 ||
    !scheme ||
    !token ||
    scheme.toLowerCase() !== 'bearer' ||
    token.length > MAX_BEARER_TOKEN_LENGTH
  ) {
    return null;
  }

  return token;
};

const parseStrictPositiveInt = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && POSITIVE_INT_STRING_REGEX.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
};

const parseAccessTokenClaims = (decoded: string | jwt.JwtPayload): AccessTokenClaims | null => {
  if (typeof decoded !== 'object' || decoded === null) {
    return null;
  }

  if (!('type' in decoded) || decoded.type !== 'access') {
    return null;
  }

  const parsedId = parseStrictPositiveInt(decoded.sub);
  if (parsedId === null) {
    return null;
  }

  const rawTokenVersion = 'tokenVersion' in decoded ? decoded.tokenVersion : undefined;
  if (
    typeof rawTokenVersion !== 'number' ||
    !Number.isSafeInteger(rawTokenVersion) ||
    rawTokenVersion < 0
  ) {
    return null;
  }

  return { userId: parsedId, tokenVersion: rawTokenVersion };
};

export const authenticate = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  try {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      throw ApiError.unauthorized('Authentication token is required');
    }

    let decoded: string | jwt.JwtPayload;
    try {
      decoded = jwt.verify(token, env.jwt.secret, { algorithms: ['HS256'] });
    } catch (error: unknown) {
      if (error instanceof jwt.TokenExpiredError) {
        throw ApiError.unauthorized('Authentication token has expired');
      }
      throw ApiError.unauthorized('Invalid authentication token');
    }

    const claims = parseAccessTokenClaims(decoded);
    if (!claims) {
      throw ApiError.unauthorized('Invalid token payload');
    }

    req.user = await authService.getAuthenticatedSessionUser(claims.userId, claims.tokenVersion);
    next();
  } catch (error: unknown) {
    next(error);
  }
};

export const authorize = (...allowedRoles: UserRole[]) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(ApiError.unauthorized('Authentication is required'));
      return;
    }

    if (allowedRoles.length > 0 && !allowedRoles.includes(req.user.role)) {
      next(
        ApiError.forbidden('You do not have permission to perform this action'),
      );
      return;
    }

    next();
  };
};

export default authenticate;
