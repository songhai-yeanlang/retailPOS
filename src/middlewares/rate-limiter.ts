import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { Options, RateLimitRequestHandler } from 'express-rate-limit';
import env from '../config/env.config';

export interface CustomRateLimiterOptions {
  windowMs: number;
  limit: number;
  message?: string;
  skipSuccessfulRequests?: boolean;
}

export const createRateLimiter = (options: CustomRateLimiterOptions): RateLimitRequestHandler => {
  const errorMessage = options.message ?? 'Too many requests, please try again later';

  const config: Partial<Options> = {
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    handler: (_req: Request, res: Response, _next, rateLimitOptions): void => {
      res.status(rateLimitOptions.statusCode).json({
        success: false,
        message: errorMessage,
      });
    },
  };

  return rateLimit(config);
};

export const apiRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: env.rateLimit.apiMax,
  message: 'Too many API requests from this IP, please try again after 15 minutes',
});

export const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 15,
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts, please try again after 15 minutes',
});

export const otpRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10,
  message: 'Too many password reset attempts, please try again after 15 minutes',
});

export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 30,
  message: 'Too many authentication attempts, please try again after 15 minutes',
});

export const promoValidateRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 60,
  skipSuccessfulRequests: true,
  message: 'Too many invalid promo code attempts, please try again later',
});

export default apiRateLimiter;
