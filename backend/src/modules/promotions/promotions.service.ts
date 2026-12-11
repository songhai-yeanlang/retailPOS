import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import env from '../../config/env.config';
import type { PaginationMeta } from '../../types/api.types';
import type { AuthUser } from '../../types/auth.types';
import type { RequestMetadata, SortOrder } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { parseDateBoundaryInTimezone } from '../../utils/date.util';
import { toCents } from '../../utils/money.util';
import { isDuplicateEntryError } from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import promotionsModel from './promotions.model';
import type {
  PromotionDiscountType,
  PromotionRecord,
  PromotionSortField,
  UpdatePromotionFields,
} from './promotions.model';

export type { PromotionDiscountType, PromotionRecord };

export interface ListPromotionsQuery {
  page: number;
  limit: number;
  discountType?: PromotionDiscountType;
  isActive?: boolean;
  search?: string;
  sortBy: PromotionSortField;
  sortOrder: SortOrder;
}

export interface PaginatedPromotionsResult {
  items: PromotionRecord[];
  pagination: PaginationMeta;
}

export interface CreatePromotionInput {
  code: string;
  name: string;
  discountType: PromotionDiscountType;
  discountValue: number;
  minSubtotal: number;
  maxDiscount?: number | null;
  usageLimit?: number | null;
  startsAt?: string | null;
  expiresAt?: string | null;
  isActive: boolean;
}

export interface UpdatePromotionInput {
  code?: string;
  name?: string;
  discountType?: PromotionDiscountType;
  discountValue?: number;
  minSubtotal?: number;
  maxDiscount?: number | null;
  usageLimit?: number | null;
  startsAt?: string | null;
  expiresAt?: string | null;
  isActive?: boolean;
}

export interface UpdatePromotionStatusInput {
  isActive: boolean;
}

export interface ValidatePromoCodeInput {
  code: string;
  subtotal: number;
}

export interface ValidatePromoCodeResult {
  promotion: {
    id: number;
    code: string;
    name: string;
    discountType: PromotionDiscountType;
    discountValue: number;
    minSubtotal: number;
    maxDiscount: number | null;
  };
  subtotal: number;
  discountAmount: number;
  finalSubtotal: number;
}

export interface AppliedPromoResult {
  promotionId: number;
  promoCode: string;
  discountCents: number;
}

const PROMO_CODE_REGEX = /^[A-Z0-9_-]{2,50}$/;

const assertOwnerOnly = (actor: AuthUser): void => {
  if (actor.role !== 'owner') {
    throw ApiError.forbidden('Only owners can create or manage promo codes');
  }
};

const normalizePromoCode = (raw: string): string => {
  const normalized = raw.trim().toUpperCase();
  if (!PROMO_CODE_REGEX.test(normalized)) {
    throw ApiError.badRequest(
      'Promo code must be 2-50 characters and contain only letters, numbers, hyphens, or underscores',
    );
  }
  return normalized;
};

const toAuditSnapshot = (promo: PromotionRecord): Record<string, unknown> => ({
  code: promo.code,
  name: promo.name,
  discountType: promo.discountType,
  discountValue: promo.discountValue,
  minSubtotal: promo.minSubtotal,
  maxDiscount: promo.maxDiscount,
  usageLimit: promo.usageLimit,
  usedCount: promo.usedCount,
  startsAt: promo.startsAt,
  expiresAt: promo.expiresAt,
  isActive: promo.isActive,
});

const validatePromoDates = (
  startsAtInput: string | null | undefined,
  expiresAtInput: string | null | undefined,
  existingStartsAt?: Date | null,
  existingExpiresAt?: Date | null,
): { startsAt?: Date | string | null; expiresAt?: Date | string | null } => {
  const result: { startsAt?: Date | string | null; expiresAt?: Date | string | null } = {};

  let effectiveStartMs: number | null = existingStartsAt ? existingStartsAt.getTime() : null;
  let effectiveEndMs: number | null = existingExpiresAt ? existingExpiresAt.getTime() : null;

  if (startsAtInput !== undefined) {
    if (startsAtInput === null || startsAtInput === '') {
      result.startsAt = null;
      effectiveStartMs = null;
    } else {
      const parsed = parseDateBoundaryInTimezone(startsAtInput, 'start', env.db.timezone);
      result.startsAt = parsed.sqlValue;
      effectiveStartMs = parsed.timestampMs;
    }
  }

  if (expiresAtInput !== undefined) {
    if (expiresAtInput === null || expiresAtInput === '') {
      result.expiresAt = null;
      effectiveEndMs = null;
    } else {
      const parsed = parseDateBoundaryInTimezone(expiresAtInput, 'end', env.db.timezone);
      result.expiresAt = parsed.sqlValue;
      effectiveEndMs = parsed.timestampMs;
    }
  }

  if (effectiveStartMs !== null && effectiveEndMs !== null && effectiveEndMs <= effectiveStartMs) {
    throw ApiError.badRequest('Promo code expiration date must be later than start date');
  }

  return result;
};

const validatePromoDiscountRule = (
  discountType: PromotionDiscountType,
  discountValue: number,
  minSubtotal: number,
  maxDiscount: number | null,
): void => {
  if (!Number.isFinite(discountValue) || discountValue <= 0) {
    throw ApiError.badRequest('Discount value must be greater than 0');
  }

  if (discountType === 'percent' && discountValue > 100) {
    throw ApiError.badRequest('Percentage discount value cannot exceed 100');
  }

  if (!Number.isFinite(minSubtotal) || minSubtotal < 0) {
    throw ApiError.badRequest('Minimum subtotal cannot be negative');
  }

  if (maxDiscount !== null) {
    if (discountType !== 'percent') {
      throw ApiError.badRequest('Maximum discount can only be configured for percentage promo codes');
    }
    if (!Number.isFinite(maxDiscount) || maxDiscount <= 0) {
      throw ApiError.badRequest('Maximum discount must be greater than 0');
    }
  }
};

const assertPromoEligibleAndComputeDiscountCents = (
  promo: PromotionRecord | null,
  subtotalCents: number,
): number => {
  if (!promo) {
    throw ApiError.badRequest('Invalid promo code');
  }

  if (!promo.isActive) {
    throw ApiError.badRequest(`Promo code "${promo.code}" is inactive`);
  }

  if (!promo.isStarted) {
    throw ApiError.badRequest(`Promo code "${promo.code}" is not active yet`);
  }

  if (!promo.isUnexpired) {
    throw ApiError.badRequest(`Promo code "${promo.code}" has expired`);
  }

  if (promo.usageLimit !== null && promo.usedCount >= promo.usageLimit) {
    throw ApiError.badRequest(`Promo code "${promo.code}" has reached its usage limit`);
  }

  const minSubtotalCents = toCents(promo.minSubtotal);
  if (subtotalCents < minSubtotalCents) {
    throw ApiError.badRequest(
      `Minimum subtotal of ${promo.minSubtotal.toFixed(2)} is required to use promo code "${promo.code}"`,
    );
  }

  let discountCents: number;
  if (promo.discountType === 'percent') {
    const basisPoints = Math.round(promo.discountValue * 100);
    discountCents = Math.round((subtotalCents * basisPoints) / 10000);
    if (promo.maxDiscount !== null) {
      discountCents = Math.min(discountCents, toCents(promo.maxDiscount));
    }
  } else {
    discountCents = toCents(promo.discountValue);
  }

  return Math.max(0, Math.min(discountCents, subtotalCents));
};

export const consumePromoCodeForCheckout = async (
  rawCode: string,
  subtotalCents: number,
  connection: PoolConnection,
): Promise<AppliedPromoResult> => {
  const code = normalizePromoCode(rawCode);
  const promo = await promotionsModel.findPromotionByCodeForUpdate(code, connection);
  const discountCents = assertPromoEligibleAndComputeDiscountCents(promo, subtotalCents);

  await promotionsModel.incrementPromotionUsedCount(promo!.id, connection);

  return {
    promotionId: promo!.id,
    promoCode: promo!.code,
    discountCents,
  };
};

export const releasePromoCodeInTx = async (
  promotionId: number,
  connection: PoolConnection,
): Promise<boolean> => {
  const promo = await promotionsModel.findPromotionByIdForUpdate(promotionId, connection);
  if (!promo) {
    return false;
  }

  await promotionsModel.decrementPromotionUsedCount(promo.id, connection);
  return true;
};

export const validatePromoCode = async (input: ValidatePromoCodeInput): Promise<ValidatePromoCodeResult> => {
  const code = normalizePromoCode(input.code);
  const subtotalCents = toCents(input.subtotal);
  if (subtotalCents < 0) {
    throw ApiError.badRequest('Subtotal cannot be negative');
  }

  const promo = await promotionsModel.findPromotionByCode(code);
  const discountCents = assertPromoEligibleAndComputeDiscountCents(promo, subtotalCents);

  return {
    promotion: {
      id: promo!.id,
      code: promo!.code,
      name: promo!.name,
      discountType: promo!.discountType,
      discountValue: promo!.discountValue,
      minSubtotal: promo!.minSubtotal,
      maxDiscount: promo!.maxDiscount,
    },
    subtotal: subtotalCents / 100,
    discountAmount: discountCents / 100,
    finalSubtotal: (subtotalCents - discountCents) / 100,
  };
};

export const listPromotions = async (query: ListPromotionsQuery): Promise<PaginatedPromotionsResult> => {
  const { items, total } = await promotionsModel.findPromotions({
    page: query.page,
    limit: query.limit,
    discountType: query.discountType,
    isActive: query.isActive,
    search: query.search,
    sortBy: query.sortBy,
    sortOrder: query.sortOrder,
  });

  const totalPages = total === 0 ? 0 : Math.ceil(total / query.limit);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
  };
};

export const getPromotionById = async (id: number): Promise<PromotionRecord> => {
  const promo = await promotionsModel.findPromotionById(id);
  if (!promo) {
    throw ApiError.notFound('Promo code not found');
  }
  return promo;
};

export const createPromotion = async (
  actor: AuthUser,
  input: CreatePromotionInput,
  meta: RequestMetadata,
): Promise<PromotionRecord> => {
  assertOwnerOnly(actor);

  const normalizedCode = normalizePromoCode(input.code);
  const normalizedName = input.name.trim();
  if (!normalizedName) {
    throw ApiError.badRequest('Promotion name is required');
  }

  const minSubtotal = input.minSubtotal ?? 0;
  const maxDiscount = input.maxDiscount ?? null;
  const usageLimit = input.usageLimit ?? null;

  validatePromoDiscountRule(input.discountType, input.discountValue, minSubtotal, maxDiscount);
  if (usageLimit !== null && (!Number.isInteger(usageLimit) || usageLimit < 1)) {
    throw ApiError.badRequest('Usage limit must be a positive integer');
  }

  const dates = validatePromoDates(input.startsAt ?? null, input.expiresAt ?? null);

  return withTransaction(async (connection) => {
    const duplicate = await promotionsModel.findPromotionByCode(normalizedCode, undefined, connection);
    if (duplicate) {
      throw ApiError.conflict('Promo code already exists');
    }

    let promoId: number;
    try {
      promoId = await promotionsModel.createPromotion(
        {
          code: normalizedCode,
          name: normalizedName,
          discountType: input.discountType,
          discountValue: toCents(input.discountValue) / 100,
          minSubtotal: toCents(minSubtotal) / 100,
          maxDiscount: maxDiscount !== null ? toCents(maxDiscount) / 100 : null,
          usageLimit,
          startsAt: dates.startsAt ?? null,
          expiresAt: dates.expiresAt ?? null,
          isActive: input.isActive,
          createdBy: actor.id,
        },
        connection,
      );
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Promo code already exists');
      }
      throw error;
    }

    const created = await promotionsModel.findPromotionById(promoId, connection);
    if (!created) {
      throw ApiError.internal('Failed to retrieve created promo code');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'CREATE_PROMOTION',
        tableName: 'promotions',
        recordId: created.id,
        oldValues: null,
        newValues: toAuditSnapshot(created),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return created;
  });
};

export const updatePromotion = async (
  actor: AuthUser,
  id: number,
  input: UpdatePromotionInput,
  meta: RequestMetadata,
): Promise<PromotionRecord> => {
  assertOwnerOnly(actor);

  const normalizedCode = input.code !== undefined ? normalizePromoCode(input.code) : undefined;
  const normalizedName = input.name !== undefined ? input.name.trim() : undefined;
  if (normalizedName !== undefined && normalizedName.length === 0) {
    throw ApiError.badRequest('Promotion name cannot be empty');
  }

  return withTransaction(async (connection) => {
    const existing = await promotionsModel.findPromotionByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Promo code not found');
    }

    const effectiveType = input.discountType ?? existing.discountType;
    const effectiveValue = input.discountValue ?? existing.discountValue;
    const effectiveMinSubtotal = input.minSubtotal ?? existing.minSubtotal;
    // Automatically clear stale maxDiscount when switching from percent to fixed unless explicitly provided
    const effectiveMaxDiscount =
      input.maxDiscount !== undefined
        ? input.maxDiscount
        : effectiveType === 'fixed'
          ? null
          : existing.maxDiscount;
    const effectiveUsageLimit = input.usageLimit !== undefined ? input.usageLimit : existing.usageLimit;

    validatePromoDiscountRule(effectiveType, effectiveValue, effectiveMinSubtotal, effectiveMaxDiscount);

    if (effectiveUsageLimit !== null) {
      if (!Number.isInteger(effectiveUsageLimit) || effectiveUsageLimit < 1) {
        throw ApiError.badRequest('Usage limit must be a positive integer');
      }
      if (effectiveUsageLimit < existing.usedCount) {
        throw ApiError.badRequest(
          `Usage limit cannot be less than current used count (${existing.usedCount})`,
        );
      }
    }

    const dates = validatePromoDates(input.startsAt, input.expiresAt, existing.startsAt, existing.expiresAt);
    const fieldsToUpdate: UpdatePromotionFields = {};

    if (normalizedCode !== undefined && normalizedCode !== existing.code) {
      const duplicate = await promotionsModel.findPromotionByCode(normalizedCode, existing.id, connection);
      if (duplicate) {
        throw ApiError.conflict('Promo code already exists');
      }
      fieldsToUpdate.code = normalizedCode;
    }

    if (normalizedName !== undefined && normalizedName !== existing.name) {
      fieldsToUpdate.name = normalizedName;
    }
    if (input.discountType !== undefined && input.discountType !== existing.discountType) {
      fieldsToUpdate.discountType = input.discountType;
    }
    if (input.discountValue !== undefined && toCents(input.discountValue) !== toCents(existing.discountValue)) {
      fieldsToUpdate.discountValue = toCents(input.discountValue) / 100;
    }
    if (input.minSubtotal !== undefined && toCents(input.minSubtotal) !== toCents(existing.minSubtotal)) {
      fieldsToUpdate.minSubtotal = toCents(input.minSubtotal) / 100;
    }
    if (input.maxDiscount !== undefined || (effectiveType === 'fixed' && existing.maxDiscount !== null)) {
      const nextMax = effectiveMaxDiscount !== null ? toCents(effectiveMaxDiscount) / 100 : null;
      if (nextMax !== existing.maxDiscount) {
        fieldsToUpdate.maxDiscount = nextMax;
      }
    }
    if (input.usageLimit !== undefined && input.usageLimit !== existing.usageLimit) {
      fieldsToUpdate.usageLimit = input.usageLimit;
    }
    if (dates.startsAt !== undefined) {
      fieldsToUpdate.startsAt = dates.startsAt;
    }
    if (dates.expiresAt !== undefined) {
      fieldsToUpdate.expiresAt = dates.expiresAt;
    }
    if (input.isActive !== undefined && input.isActive !== existing.isActive) {
      fieldsToUpdate.isActive = input.isActive;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      const current = await promotionsModel.findPromotionById(existing.id, connection);
      return current ?? existing;
    }

    try {
      await promotionsModel.updatePromotionById(existing.id, fieldsToUpdate, connection);
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Promo code already exists');
      }
      throw error;
    }

    const updated = await promotionsModel.findPromotionById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated promo code');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_PROMOTION',
        tableName: 'promotions',
        recordId: updated.id,
        oldValues: toAuditSnapshot(existing),
        newValues: toAuditSnapshot(updated),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return updated;
  });
};

export const updatePromotionStatus = async (
  actor: AuthUser,
  id: number,
  input: UpdatePromotionStatusInput,
  meta: RequestMetadata,
): Promise<PromotionRecord> => {
  assertOwnerOnly(actor);

  return withTransaction(async (connection) => {
    const existing = await promotionsModel.findPromotionByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Promo code not found');
    }

    if (existing.isActive === input.isActive) {
      const current = await promotionsModel.findPromotionById(existing.id, connection);
      return current ?? existing;
    }

    await promotionsModel.updatePromotionStatusById(existing.id, input.isActive, connection);

    const updated = await promotionsModel.findPromotionById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated promo code');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_PROMOTION_STATUS',
        tableName: 'promotions',
        recordId: updated.id,
        oldValues: { isActive: existing.isActive },
        newValues: { isActive: updated.isActive },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return updated;
  });
};

export const deletePromotion = async (
  actor: AuthUser,
  id: number,
  meta: RequestMetadata,
): Promise<void> => {
  assertOwnerOnly(actor);

  await withTransaction(async (connection) => {
    const existing = await promotionsModel.findPromotionByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Promo code not found');
    }

    if (existing.usedCount > 0 || (await promotionsModel.hasPromotionReferencedSales(existing.id, connection))) {
      throw ApiError.conflict(
        'Cannot delete promo code because it has been used in existing sales. Deactivate it instead.',
      );
    }

    await promotionsModel.deletePromotionById(existing.id, connection);

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'DELETE_PROMOTION',
        tableName: 'promotions',
        recordId: existing.id,
        oldValues: toAuditSnapshot(existing),
        newValues: null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );
  });
};

export const promotionsService = {
  consumePromoCodeForCheckout,
  releasePromoCodeInTx,
  validatePromoCode,
  listPromotions,
  getPromotionById,
  createPromotion,
  updatePromotion,
  updatePromotionStatus,
  deletePromotion,
};

export default promotionsService;
