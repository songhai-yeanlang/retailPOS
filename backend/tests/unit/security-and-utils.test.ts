import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import env, { buildEnvConfig } from '../../src/config/env.config';
import { authenticate, authorize } from '../../src/middlewares/authenticate';
import { logoutSchema, resetPasswordSchema } from '../../src/modules/auth/auth.validation';
import {
  createPromotionSchema,
  updatePromotionSchema,
} from '../../src/modules/promotions/promotions.validation';
import { createPurchaseSchema } from '../../src/modules/purchases/purchases.validation';
import {
  computeRevertedCostOnCancel,
  computeWeightedAverageCost,
} from '../../src/modules/purchases/purchases.service';
import { resolveSeedConfig } from '../../src/scripts/seed';
import ApiError from '../../src/utils/api-error';
import {
  formatDateYmdInTimezone,
  isValidIsoDateOrDateTime,
  parseDateBoundaryInTimezone,
  parseDateOrDefaultNow,
  resolveDateRange,
} from '../../src/utils/date.util';
import { round2, toCents } from '../../src/utils/money.util';

const BASE_TEST_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  PORT: '3009',
  DB_HOST: 'localhost',
  DB_PORT: '3306',
  DB_USER: 'root',
  DB_PASSWORD: '',
  DB_NAME: 'retail_pos_db',
  JWT_SECRET: 'dev-secret-value',
};

const STRONG_ACCESS_SECRET = 'a'.repeat(40);
const STRONG_REFRESH_SECRET = 'b'.repeat(40);

const runMiddleware = (
  middleware: (req: Request, res: Response, next: NextFunction) => void | Promise<void>,
  req: Partial<Request>,
): Promise<unknown> =>
  new Promise((resolve) => {
    const next: NextFunction = (err?: unknown) => resolve(err);
    const result = middleware(req as Request, {} as Response, next);
    if (result && typeof (result as Promise<void>).catch === 'function') {
      void (result as Promise<void>).catch((err) => resolve(err));
    }
  });

describe('Environment configuration & production guards', () => {
  it('defaults API_RATE_LIMIT to 2000 for multi-terminal POS stores', () => {
    const config = buildEnvConfig(BASE_TEST_ENV);
    assert.equal(config.rateLimit.apiMax, 2000);
    assert.equal(config.db.timezone, '+07:00');
    assert.equal(config.db.sqlTimezone, '+07:00');
  });

  it('converts bare numeric JWT durations to seconds so jsonwebtoken does not treat them as ms', () => {
    const config = buildEnvConfig({
      ...BASE_TEST_ENV,
      JWT_EXPIRES_IN: '3600',
      JWT_REFRESH_EXPIRES_IN: '14d',
    });
    assert.equal(config.jwt.expiresIn, 3600);
    assert.equal(config.jwt.refreshExpiresIn, '14d');

    assert.throws(
      () => buildEnvConfig({ ...BASE_TEST_ENV, JWT_EXPIRES_IN: '0' }),
      /valid positive duration/i,
    );
    assert.throws(
      () => buildEnvConfig({ ...BASE_TEST_ENV, JWT_EXPIRES_IN: 'invalid' }),
      /valid positive duration/i,
    );
  });

  it('rejects wildcard CORS (single or comma-separated) and weak/shared JWT secrets in production', () => {
    const validProdEnv: NodeJS.ProcessEnv = {
      ...BASE_TEST_ENV,
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://pos.example.com, https://admin.example.com',
      JWT_SECRET: STRONG_ACCESS_SECRET,
      JWT_REFRESH_SECRET: STRONG_REFRESH_SECRET,
    };

    const validConfig = buildEnvConfig(validProdEnv);
    assert.deepEqual(validConfig.cors.origin, ['https://pos.example.com', 'https://admin.example.com']);
    assert.equal(validConfig.jwt.isRefreshSecretDerived, false);
    assert.equal(validConfig.jwt.isWeakSecret, false);

    assert.throws(
      () => buildEnvConfig({ ...validProdEnv, CORS_ORIGIN: '*' }),
      /CORS_ORIGIN cannot be "\*"/i,
    );
    assert.throws(
      () => buildEnvConfig({ ...validProdEnv, CORS_ORIGIN: 'https://pos.example.com, *' }),
      /CORS_ORIGIN cannot be "\*"/i,
    );
    assert.throws(
      () => buildEnvConfig({ ...validProdEnv, JWT_SECRET: 'too-short-secret' }),
      /at least 32 characters/i,
    );
    assert.throws(
      () => buildEnvConfig({ ...validProdEnv, JWT_REFRESH_SECRET: undefined }),
      /JWT_REFRESH_SECRET must be explicitly set/i,
    );
    assert.throws(
      () => buildEnvConfig({ ...validProdEnv, JWT_REFRESH_SECRET: STRONG_ACCESS_SECRET }),
      /different from JWT_SECRET/i,
    );
  });

  it('validates DB_TIMEZONE offsets accurately', () => {
    const utcConfig = buildEnvConfig({ ...BASE_TEST_ENV, DB_TIMEZONE: 'Z' });
    assert.equal(utcConfig.db.timezone, 'Z');
    assert.equal(utcConfig.db.sqlTimezone, '+00:00');

    assert.throws(
      () => buildEnvConfig({ ...BASE_TEST_ENV, DB_TIMEZONE: '+14:30' }),
      /between "-14:00" and "\+14:00"/i,
    );
    assert.throws(
      () => buildEnvConfig({ ...BASE_TEST_ENV, DB_TIMEZONE: 'Asia/Phnom_Penh' }),
      /must be "Z" or an offset/i,
    );
  });
});

describe('Seed configuration safeguards', () => {
  it('provides safe development defaults and withholds default password in production', () => {
    const devConfig = resolveSeedConfig({ sourceEnv: {}, isProduction: false });
    assert.equal(devConfig.ownerUsername, 'admin');
    assert.equal(devConfig.usingDefaultPassword, true);
    assert.ok(devConfig.ownerPassword && devConfig.ownerPassword.length >= 8);

    const prodConfigWithoutPwd = resolveSeedConfig({ sourceEnv: {}, isProduction: true });
    assert.equal(prodConfigWithoutPwd.ownerPassword, null);
    assert.equal(prodConfigWithoutPwd.usingDefaultPassword, false);

    const prodConfigWithPwd = resolveSeedConfig({
      sourceEnv: { SEED_OWNER_PASSWORD: 'StrongProdPassword!99', SEED_EXCHANGE_RATE: '4050.5' },
      isProduction: true,
    });
    assert.equal(prodConfigWithPwd.ownerPassword, 'StrongProdPassword!99');
    assert.equal(prodConfigWithPwd.usingDefaultPassword, false);
    assert.equal(prodConfigWithPwd.exchangeRate, 4050.5);
  });

  it('rejects invalid seed values (short password, bad username, non-positive exchange rate)', () => {
    assert.throws(
      () => resolveSeedConfig({ sourceEnv: { SEED_OWNER_PASSWORD: 'short' }, isProduction: false }),
      /between 8 and 100 characters/i,
    );
    assert.throws(
      () => resolveSeedConfig({ sourceEnv: { SEED_OWNER_USERNAME: 'bad user!' }, isProduction: false }),
      /SEED_OWNER_USERNAME/i,
    );
    assert.throws(
      () => resolveSeedConfig({ sourceEnv: { SEED_EXCHANGE_RATE: '0' }, isProduction: false }),
      /positive number/i,
    );
  });
});

describe('Money & timezone date utilities', () => {
  it('eliminates floating-point drift in money rounding and cent conversion', () => {
    assert.equal(round2(0.1 + 0.2), 0.3);
    assert.equal(toCents(19.99), 1999);
    assert.equal(toCents(-0.0), 0);
    assert.equal(round2(1.005), 1.01);
  });

  it('formats and parses dates consistently for explicit DB timezones', () => {
    // 2026-05-01T18:30:00Z is 2026-05-02 01:30:00 in +07:00
    const instant = new Date('2026-05-01T18:30:00.000Z');
    assert.equal(formatDateYmdInTimezone(instant, '+07:00'), '20260502');
    assert.equal(formatDateYmdInTimezone(instant, 'Z'), '20260501');

    const start = parseDateBoundaryInTimezone('2026-05-02', 'start', '+07:00');
    assert.equal(start.sqlValue, '2026-05-02 00:00:00');
    assert.equal(start.timestampMs, Date.parse('2026-05-01T17:00:00.000Z'));

    // Naive ISO datetimes (no offset) are interpreted in DB timezone, not Node OS timezone
    const naive = parseDateBoundaryInTimezone('2026-05-01T10:30:45', 'start', '+07:00');
    assert.equal(naive.sqlValue, '2026-05-01 10:30:45');
    assert.equal(naive.timestampMs, Date.parse('2026-05-01T03:30:45.000Z'));

    assert.equal(parseDateOrDefaultNow('2026-05-01T14:30:00', 'purchaseDate', '+07:00'), '2026-05-01 14:30:00');

    // Mixed date-only + explicit offset in DB timezone must not fail on UTC servers
    const mixedRange = resolveDateRange('2026-05-01', '2026-05-01T05:00:00+07:00', '+07:00');
    assert.equal(mixedRange.sqlStartDate, '2026-05-01 00:00:00');
    assert.ok(mixedRange.sqlEndDate instanceof Date);
    assert.equal(mixedRange.sqlEndDate.getTime(), Date.parse('2026-04-30T22:00:00.000Z'));

    // Mixed naive ISO + explicit offset compares in the same DB timezone
    const naiveMixedRange = resolveDateRange('2026-05-01T10:00:00', '2026-05-01T12:00:00+07:00', '+07:00');
    assert.equal(naiveMixedRange.sqlStartDate, '2026-05-01 10:00:00');
    assert.throws(
      () => resolveDateRange('2026-05-01T13:00:00', '2026-05-01T12:00:00+07:00', '+07:00'),
      /endDate must be greater than or equal to startDate/i,
    );

    assert.throws(() => parseDateBoundaryInTimezone('2026-02-31', 'start', '+07:00'), /Invalid startDate/i);
    assert.throws(() => parseDateOrDefaultNow('2026-02-31', 'purchaseDate', '+07:00'), /Invalid purchaseDate/i);

    assert.equal(isValidIsoDateOrDateTime('2026-02-28'), true);
    assert.equal(isValidIsoDateOrDateTime('2026-02-30'), false);
  });
});

describe('Joi validation schemas (Auth, Promotions, Purchases)', () => {
  it('requires refreshToken on single-device logout but makes it optional when allDevices=true', () => {
    const singleMissing = logoutSchema.body?.validate({ allDevices: false });
    assert.ok(singleMissing?.error);

    const allDevicesOk = logoutSchema.body?.validate({ allDevices: true });
    assert.equal(allDevicesOk?.error, undefined);

    const renamedReset = resetPasswordSchema.body?.validate({
      resetToken: '1234567890abcdef',
      newPassword: 'NewPassword123',
    });
    assert.equal(renamedReset?.error, undefined);
    assert.equal((renamedReset?.value as { token: string }).token, '1234567890abcdef');
  });

  it('normalizes promotion codes and clears nullable update fields with "" or null while keeping omitted fields undefined', () => {
    const createOk = createPromotionSchema.body?.validate({
      code: '  vip_10 ',
      name: 'VIP 10% Off',
      discountType: 'percent',
      discountValue: 10,
      maxDiscount: 5,
    });
    assert.equal(createOk?.error, undefined);
    assert.equal((createOk?.value as { code: string }).code, 'VIP_10');

    const percentOver100 = createPromotionSchema.body?.validate({
      code: 'BAD150',
      name: 'Invalid Percent',
      discountType: 'percent',
      discountValue: 150,
    });
    assert.ok(percentOver100?.error);

    const clearFields = updatePromotionSchema.body?.validate({
      maxDiscount: '',
      usageLimit: null,
      startsAt: '',
    });
    assert.equal(clearFields?.error, undefined);
    const val = clearFields?.value as Record<string, unknown>;
    assert.equal(val.maxDiscount, null);
    assert.equal(val.usageLimit, null);
    assert.equal(val.startsAt, null);
    assert.equal('expiresAt' in val, false);
  });

  it('rejects duplicate productId items in createPurchaseSchema', () => {
    const duplicateResult = createPurchaseSchema.body?.validate({
      items: [
        { productId: 5, qty: 2, costPrice: 10 },
        { productId: 5, qty: 3, costPrice: 12 },
      ],
    });
    assert.ok(duplicateResult?.error);
    assert.match(duplicateResult.error.message, /Duplicate productId/i);
  });
});

describe('Authentication & Authorization middleware security', () => {
  it('rejects missing, oversized, refresh-signed, and malformed-claim Bearer tokens with 401', async () => {
    const missingErr = await runMiddleware(authenticate, { headers: {} });
    assert.ok(missingErr instanceof ApiError && missingErr.statusCode === 401);

    const oversizedErr = await runMiddleware(authenticate, {
      headers: { authorization: `Bearer ${'x'.repeat(2049)}` },
    });
    assert.ok(oversizedErr instanceof ApiError && oversizedErr.statusCode === 401);

    const refreshSignedToken = jwt.sign(
      { sub: '1', type: 'access', tokenVersion: 0 },
      env.jwt.refreshSecret,
      { algorithm: 'HS256', expiresIn: '5m' },
    );
    const wrongSecretErr = await runMiddleware(authenticate, {
      headers: { authorization: `Bearer ${refreshSignedToken}` },
    });
    assert.ok(wrongSecretErr instanceof ApiError && wrongSecretErr.statusCode === 401);

    const badClaimsToken = jwt.sign(
      { sub: '', type: 'access', tokenVersion: '0' },
      env.jwt.secret,
      { algorithm: 'HS256', expiresIn: '5m' },
    );
    const badClaimsErr = await runMiddleware(authenticate, {
      headers: { authorization: `Bearer ${badClaimsToken}` },
    });
    assert.ok(badClaimsErr instanceof ApiError && badClaimsErr.statusCode === 401);
  });

  it('enforces role-based authorization strictly', async () => {
    const ownerOnly = authorize('owner');

    const unauthErr = await runMiddleware(ownerOnly, {});
    assert.ok(unauthErr instanceof ApiError && unauthErr.statusCode === 401);

    const cashierErr = await runMiddleware(ownerOnly, {
      user: {
        id: 2,
        fullName: 'Cashier',
        username: 'cashier1',
        email: null,
        role: 'cashier',
      },
    });
    assert.ok(cashierErr instanceof ApiError && cashierErr.statusCode === 403);

    const ownerErr = await runMiddleware(ownerOnly, {
      user: {
        id: 1,
        fullName: 'Owner',
        username: 'admin',
        email: 'admin@retailpos.local',
        role: 'owner',
      },
    });
    assert.equal(ownerErr, undefined);
  });
});

describe('Weighted-Average Cost (WAC) purchase cancellation accounting', () => {
  it('reverses immediate cancellations cleanly without rounding drift', () => {
    // 1 @ $4 + 2 @ $5 -> WAC = $4.67; cancelling immediately must restore exact $4.00, not $4.01
    const blended = computeWeightedAverageCost(1, 4, 2, 5);
    assert.equal(blended, 4.67);
    assert.equal(computeRevertedCostOnCancel(3, blended, 2, 5, 4, null), 4);
  });

  it('prevents unit cost spikes or collapse when sales occur between purchase receipt and cancellation', () => {
    // Cheaper PO + intermediate sales: 10 @ $10 + 10 @ $1 -> 20 @ $5.50; sell 9 -> 11 @ $5.50; cancel PO
    assert.equal(computeRevertedCostOnCancel(11, 5.5, 10, 1, 10, null), 10);

    // Costlier PO + intermediate sales: 10 @ $4 + 10 @ $10 -> 20 @ $7.00; sell 5 -> 15 @ $7.00; cancel PO
    assert.equal(computeRevertedCostOnCancel(15, 7, 10, 10, 4, null), 4);

    // Manual cost override outside [previousCost, purchaseCost] is preserved
    assert.equal(computeRevertedCostOnCancel(20, 9, 10, 6, 4, null), 9);
  });

  it('bounds multi-purchase cancellations within the valid historical cost envelope', () => {
    // 10 @ $4 + PO1 (10 @ $6) + PO2 (10 @ $20) -> 30 @ $10; cancel PO1 with no sales -> exact $12.00
    const po2Bounds = {
      subsequent: { minCostPrice: 20, maxCostPrice: 20 },
      allOther: { minCostPrice: 20, maxCostPrice: 20 },
    };
    assert.equal(computeRevertedCostOnCancel(30, 10, 10, 6, 4, po2Bounds), 12);

    // Same setup after selling 19 units (11 @ $10): naive formula yields $50; must clamp at max cost $20
    assert.equal(computeRevertedCostOnCancel(11, 10, 10, 6, 4, po2Bounds), 20);

    // 10 @ $10 + PO1 (10 @ $8) + PO2 (10 @ $2) -> 30 @ $6.67; sell 19 -> 11 @ $6.67; cancel PO1 -> clamp at min $2
    assert.equal(
      computeRevertedCostOnCancel(11, 6.67, 10, 8, 10, {
        subsequent: { minCostPrice: 2, maxCostPrice: 2 },
        allOther: { minCostPrice: 2, maxCostPrice: 2 },
      }),
      2,
    );

    // Earlier historical PO ($25, already folded into previousCost $10) must NOT widen bounds when
    // cancelling the latest PO ($1) after partial sales -> restores exact $10.00
    assert.equal(
      computeRevertedCostOnCancel(11, 5.5, 10, 1, 10, {
        subsequent: null,
        allOther: { minCostPrice: 10, maxCostPrice: 25 },
      }),
      10,
    );
  });
});
