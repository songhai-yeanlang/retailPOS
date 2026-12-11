import crypto from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import env from '../../config/env.config';
import type { PaginationMeta } from '../../types/api.types';
import type { AuthUser } from '../../types/auth.types';
import type { RequestMetadata, SortOrder } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { formatDateYmdInTimezone, parseDateOrDefaultNow, resolveDateRange } from '../../utils/date.util';
import { round2, toCents } from '../../utils/money.util';
import { isDuplicateEntryError, normalizeNullableId, normalizeNullableText } from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import productsService from '../products/products.service';
import suppliersService from '../suppliers/suppliers.service';
import purchasesModel from './purchases.model';
import type {
  CreatePurchaseItemFields,
  PurchaseCostBounds,
  PurchaseDetailRecord,
  PurchaseRecord,
  PurchaseSortField,
  PurchaseStatus,
} from './purchases.model';

const MAX_MONEY_CENTS = 999999999999;

export interface ListPurchasesQuery {
  page: number;
  limit: number;
  supplierId?: number;
  userId?: number;
  status?: PurchaseStatus;
  startDate?: string;
  endDate?: string;
  search?: string;
  sortBy: PurchaseSortField;
  sortOrder: SortOrder;
}

export interface PaginatedPurchasesResult {
  items: PurchaseRecord[];
  pagination: PaginationMeta;
}

export interface CreatePurchaseItemInput {
  productId: number;
  qty: number;
  costPrice: number;
}

export interface CreatePurchaseInput {
  referenceNo?: string | null;
  supplierId?: number | string | null;
  status: 'received' | 'pending';
  note?: string | null;
  purchaseDate?: string;
  items: CreatePurchaseItemInput[];
}

export interface UpdatePurchaseStatusInput {
  status: 'received' | 'cancelled';
  reason?: string | null;
}

const generateReferenceNo = async (connection: PoolConnection): Promise<string> => {
  const datePart = formatDateYmdInTimezone(new Date(), env.db.timezone);

  for (let attempt = 0; attempt < 5; attempt++) {
    const randomPart = crypto.randomBytes(4).toString('hex').toUpperCase();
    const candidate = `PO-${datePart}-${randomPart}`;
    const existing = await purchasesModel.findPurchaseByReferenceNo(candidate, connection);
    if (!existing) {
      return candidate;
    }
  }

  throw ApiError.internal('Failed to generate unique purchase reference number');
};

export const computeWeightedAverageCost = (
  currentStockQty: number,
  currentCostPrice: number,
  incomingQty: number,
  incomingCostPrice: number,
): number => {
  if (currentStockQty <= 0) {
    return round2(incomingCostPrice);
  }
  const totalQty = currentStockQty + incomingQty;
  const totalValueCents = currentStockQty * toCents(currentCostPrice) + incomingQty * toCents(incomingCostPrice);
  return Math.round(totalValueCents / totalQty) / 100;
};

export const computeRevertedCostOnCancel = (
  currentStockQty: number,
  currentCostPrice: number,
  deductedQty: number,
  purchaseCostPrice: number,
  previousCostPrice: number | null,
  otherReceivedCostBounds: PurchaseCostBounds | null = null,
): number => {
  const remainingQty = currentStockQty - deductedQty;
  const currentCostCents = toCents(currentCostPrice);
  const purchaseCostCents = toCents(purchaseCostPrice);
  const previousCostCents = previousCostPrice !== null ? toCents(previousCostPrice) : null;

  if (remainingQty <= 0) {
    return (previousCostCents ?? currentCostCents) / 100;
  }

  // Exact single-step inverse: no intermediate stock movements occurred since this purchase was received.
  // Restoring previousCostPrice directly also avoids ±$0.01 WAC rounding drift.
  if (previousCostCents !== null) {
    const expectedWacCents = toCents(
      computeWeightedAverageCost(
        remainingQty,
        previousCostCents / 100,
        deductedQty,
        purchaseCostCents / 100,
      ),
    );
    if (expectedWacCents === currentCostCents) {
      return previousCostCents / 100;
    }
  }

  const subsequentBounds = otherReceivedCostBounds?.subsequent ?? null;
  const allOtherBounds = otherReceivedCostBounds?.allOther ?? null;

  // When no subsequent received purchases exist and currentCostPrice still lies within the
  // [previousCost, purchaseCost] blend interval, earlier historical POs were already folded into
  // previousCostPrice. Restoring previousCostPrice avoids shifting intermediate sales COGS variance
  // onto the remaining units.
  if (!subsequentBounds) {
    if (previousCostCents !== null) {
      const lowCents = Math.min(previousCostCents, purchaseCostCents);
      const highCents = Math.max(previousCostCents, purchaseCostCents);
      if (currentCostCents >= lowCents && currentCostCents <= highCents) {
        return previousCostCents / 100;
      }
    }

    // If no other received purchases exist at all, currentCostPrice outside [previousCost, purchaseCost]
    // indicates a manual cost override — preserve it rather than computing a distorted reversal.
    if (!allOtherBounds) {
      return currentCostCents / 100;
    }
  }

  if (purchaseCostCents === currentCostCents) {
    return currentCostCents / 100;
  }

  const activeBounds = subsequentBounds ?? allOtherBounds!;
  const remainingValueCents = currentStockQty * currentCostCents - deductedQty * purchaseCostCents;
  const rawRevertedCents = Math.round(remainingValueCents / remainingQty);

  // Subsequent received purchases exist: compute algebraic reversal bounded by the valid historical
  // unit-cost envelope so intermediate sales cannot cause unit cost spikes or negative/collapsed costs.
  if (purchaseCostCents < currentCostCents) {
    const maxBoundCents = Math.max(
      currentCostCents,
      previousCostCents ?? currentCostCents,
      toCents(activeBounds.maxCostPrice),
    );
    return Math.min(maxBoundCents, Math.max(currentCostCents, rawRevertedCents)) / 100;
  }

  const minBoundCents = Math.min(
    currentCostCents,
    previousCostCents ?? currentCostCents,
    toCents(activeBounds.minCostPrice),
  );
  return Math.min(currentCostCents, Math.max(minBoundCents, rawRevertedCents)) / 100;
};

const assertCanManagePurchases = (actor: AuthUser): void => {
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    throw ApiError.forbidden('You do not have permission to manage purchases');
  }
};

const getPurchaseDetailWithConnection = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<PurchaseDetailRecord | null> => {
  const purchase = await purchasesModel.findPurchaseById(id, connection);
  if (!purchase) {
    return null;
  }

  const items = await purchasesModel.findPurchaseItemsByPurchaseId(id, connection);
  return {
    ...purchase,
    items,
  };
};

export const listPurchases = async (query: ListPurchasesQuery): Promise<PaginatedPurchasesResult> => {
  const { sqlStartDate, sqlEndDate } = resolveDateRange(query.startDate, query.endDate);

  const { items, total } = await purchasesModel.findPurchases({
    page: query.page,
    limit: query.limit,
    supplierId: query.supplierId,
    userId: query.userId,
    status: query.status,
    startDate: sqlStartDate,
    endDate: sqlEndDate,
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

export const getPurchaseById = async (id: number): Promise<PurchaseDetailRecord> => {
  const detail = await getPurchaseDetailWithConnection(id);
  if (!detail) {
    throw ApiError.notFound('Purchase not found');
  }

  return detail;
};

export const createPurchase = async (
  actor: AuthUser,
  input: CreatePurchaseInput,
  meta: RequestMetadata,
): Promise<PurchaseDetailRecord> => {
  assertCanManagePurchases(actor);

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw ApiError.badRequest('At least one purchase item is required');
  }

  if (input.status !== 'received' && input.status !== 'pending') {
    throw ApiError.badRequest('Initial purchase status must be received or pending');
  }

  const normalizedRef = normalizeNullableText(input.referenceNo) ?? null;
  const normalizedSupplierId = normalizeNullableId(input.supplierId, 'Supplier ID');
  const normalizedNote = normalizeNullableText(input.note) ?? null;
  const purchaseDate = parseDateOrDefaultNow(input.purchaseDate, 'purchaseDate');

  const preparedItems: CreatePurchaseItemFields[] = [];
  const qtyAndCostByProduct = new Map<number, { totalQty: number; latestCostPrice: number }>();
  let totalAmountCents = 0;

  for (const item of input.items) {
    if (!Number.isInteger(item.productId) || item.productId <= 0) {
      throw ApiError.badRequest('Product ID must be a positive integer');
    }
    if (!Number.isInteger(item.qty) || item.qty < 1) {
      throw ApiError.badRequest('Item quantity must be at least 1');
    }
    if (!Number.isFinite(item.costPrice) || item.costPrice < 0) {
      throw ApiError.badRequest('Item cost price must be a non-negative number');
    }

    if (qtyAndCostByProduct.has(item.productId)) {
      throw ApiError.badRequest('Duplicate productId in purchase items is not allowed');
    }

    const costPriceCents = toCents(item.costPrice);
    const subtotalCents = item.qty * costPriceCents;
    if (!Number.isSafeInteger(subtotalCents) || subtotalCents > MAX_MONEY_CENTS) {
      throw ApiError.badRequest('Purchase line subtotal exceeds the maximum allowed amount');
    }

    totalAmountCents += subtotalCents;
    if (!Number.isSafeInteger(totalAmountCents) || totalAmountCents > MAX_MONEY_CENTS) {
      throw ApiError.badRequest('Purchase total amount exceeds the maximum allowed amount');
    }

    const roundedCostPrice = costPriceCents / 100;
    const subtotal = subtotalCents / 100;

    preparedItems.push({
      productId: item.productId,
      qty: item.qty,
      costPrice: roundedCostPrice,
      previousCostPrice: null,
      subtotal,
    });

    qtyAndCostByProduct.set(item.productId, {
      totalQty: item.qty,
      latestCostPrice: roundedCostPrice,
    });
  }

  const totalAmount = totalAmountCents / 100;
  const sortedProductIds = [...qtyAndCostByProduct.keys()].sort((a, b) => a - b);

  return withTransaction(async (connection) => {
    if (normalizedSupplierId !== null) {
      await suppliersService.ensureSupplierExists(normalizedSupplierId, connection);
    }

    if (normalizedRef !== null) {
      const duplicateRef = await purchasesModel.findPurchaseByReferenceNo(normalizedRef, connection);
      if (duplicateRef) {
        throw ApiError.conflict('Purchase reference number already exists');
      }
    }

    // Lock products in canonical ID order to prevent deadlocks and validate existence/overflow
    const lockedProducts = new Map<number, { stockQty: number; costPrice: number; name: string }>();
    for (const productId of sortedProductIds) {
      const product = await productsService.lockProductById(productId, connection);
      if (!product) {
        throw ApiError.badRequest(`Product with ID ${productId} does not exist`);
      }

      if (input.status === 'received') {
        const delta = qtyAndCostByProduct.get(productId)!;
        productsService.assertStockWithinLimit(product.name, product.stockQty + delta.totalQty);
      }

      lockedProducts.set(productId, {
        stockQty: product.stockQty,
        costPrice: product.costPrice,
        name: product.name,
      });
    }

    const itemsToPersist: CreatePurchaseItemFields[] = preparedItems.map((item) => ({
      ...item,
      previousCostPrice:
        input.status === 'received' ? (lockedProducts.get(item.productId)?.costPrice ?? null) : null,
    }));

    let purchaseId: number | null = null;
    const maxAttempts = normalizedRef !== null ? 1 : 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const referenceNo = normalizedRef ?? (await generateReferenceNo(connection));
      try {
        purchaseId = await purchasesModel.createPurchase(
          {
            referenceNo,
            supplierId: normalizedSupplierId,
            userId: actor.id,
            totalAmount,
            status: input.status,
            note: normalizedNote,
            purchaseDate,
          },
          connection,
        );
        break;
      } catch (error: unknown) {
        if (isDuplicateEntryError(error)) {
          if (normalizedRef !== null) {
            throw ApiError.conflict('Purchase reference number already exists');
          }
          if (attempt < maxAttempts - 1) {
            continue;
          }
        }
        throw error;
      }
    }

    if (purchaseId === null) {
      throw ApiError.internal('Failed to generate unique purchase reference number');
    }

    await purchasesModel.createPurchaseItems(purchaseId, itemsToPersist, connection);

    if (input.status === 'received') {
      for (const productId of sortedProductIds) {
        const locked = lockedProducts.get(productId)!;
        const delta = qtyAndCostByProduct.get(productId)!;
        const nextCostPrice = computeWeightedAverageCost(
          locked.stockQty,
          locked.costPrice,
          delta.totalQty,
          delta.latestCostPrice,
        );
        await productsService.setProductStockAndCostInTx(
          productId,
          locked.stockQty + delta.totalQty,
          nextCostPrice,
          connection,
        );
      }
    }

    const created = await getPurchaseDetailWithConnection(purchaseId, connection);
    if (!created) {
      throw ApiError.internal('Failed to retrieve created purchase');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'CREATE_PURCHASE',
        tableName: 'purchases',
        recordId: created.id,
        oldValues: null,
        newValues: {
          referenceNo: created.referenceNo,
          supplierId: created.supplierId,
          totalAmount: created.totalAmount,
          status: created.status,
          itemCount: created.itemCount,
          totalQty: created.totalQty,
        },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return created;
  });
};

export const updatePurchaseStatus = async (
  actor: AuthUser,
  id: number,
  input: UpdatePurchaseStatusInput,
  meta: RequestMetadata,
): Promise<PurchaseDetailRecord> => {
  assertCanManagePurchases(actor);

  if (input.status !== 'received' && input.status !== 'cancelled') {
    throw ApiError.badRequest('Target status must be received or cancelled');
  }

  const normalizedReason = normalizeNullableText(input.reason) ?? null;

  return withTransaction(async (connection) => {
    const existing = await purchasesModel.findPurchaseByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Purchase not found');
    }

    if (existing.status === input.status) {
      const current = await getPurchaseDetailWithConnection(existing.id, connection);
      if (!current) {
        throw ApiError.internal('Failed to retrieve purchase');
      }
      return current;
    }

    if (existing.status === 'cancelled') {
      throw ApiError.badRequest('Cannot change status of a cancelled purchase');
    }

    const items = await purchasesModel.findPurchaseItemsByPurchaseId(existing.id, connection);
    const costReversals: Array<{ productId: number; oldCostPrice: number; newCostPrice: number }> = [];

    if (existing.status === 'pending' && input.status === 'received') {
      const qtyAndCostByProduct = new Map<
        number,
        { totalQty: number; totalCostCents: number; itemIds: number[] }
      >();
      for (const item of items) {
        const prev = qtyAndCostByProduct.get(item.productId);
        qtyAndCostByProduct.set(item.productId, {
          totalQty: (prev?.totalQty ?? 0) + item.qty,
          totalCostCents: (prev?.totalCostCents ?? 0) + item.qty * toCents(item.costPrice),
          itemIds: [...(prev?.itemIds ?? []), item.id],
        });
      }

      const sortedProductIds = [...qtyAndCostByProduct.keys()].sort((a, b) => a - b);
      const lockedProducts = new Map<number, { stockQty: number; costPrice: number; name: string }>();

      for (const productId of sortedProductIds) {
        const product = await productsService.lockProductById(productId, connection);
        if (!product) {
          throw ApiError.badRequest(`Product with ID ${productId} no longer exists`);
        }

        const delta = qtyAndCostByProduct.get(productId)!;
        productsService.assertStockWithinLimit(product.name, product.stockQty + delta.totalQty);

        lockedProducts.set(productId, {
          stockQty: product.stockQty,
          costPrice: product.costPrice,
          name: product.name,
        });
      }

      for (const productId of sortedProductIds) {
        const locked = lockedProducts.get(productId)!;
        const delta = qtyAndCostByProduct.get(productId)!;
        const incomingAvgCost = Math.round(delta.totalCostCents / delta.totalQty) / 100;
        const nextCostPrice = computeWeightedAverageCost(
          locked.stockQty,
          locked.costPrice,
          delta.totalQty,
          incomingAvgCost,
        );

        for (const itemId of delta.itemIds) {
          await purchasesModel.updatePurchaseItemPreviousCostPrice(itemId, locked.costPrice, connection);
        }

        await productsService.setProductStockAndCostInTx(
          productId,
          locked.stockQty + delta.totalQty,
          nextCostPrice,
          connection,
        );
      }
    } else if (existing.status === 'received' && input.status === 'cancelled') {
      const cancelStatsByProduct = new Map<
        number,
        { totalQty: number; totalCostCents: number; previousCostPrice: number | null }
      >();
      for (const item of items) {
        const prev = cancelStatsByProduct.get(item.productId);
        cancelStatsByProduct.set(item.productId, {
          totalQty: (prev?.totalQty ?? 0) + item.qty,
          totalCostCents: (prev?.totalCostCents ?? 0) + item.qty * toCents(item.costPrice),
          previousCostPrice: prev?.previousCostPrice ?? item.previousCostPrice,
        });
      }

      const sortedProductIds = [...cancelStatsByProduct.keys()].sort((a, b) => a - b);
      const lockedProducts = new Map<number, { stockQty: number; costPrice: number; name: string }>();

      for (const productId of sortedProductIds) {
        const product = await productsService.lockProductById(productId, connection);
        if (!product) {
          throw ApiError.badRequest(`Product with ID ${productId} no longer exists`);
        }

        const stats = cancelStatsByProduct.get(productId)!;
        if (product.stockQty < stats.totalQty) {
          throw ApiError.badRequest(
            `Insufficient stock for product "${product.name}" to cancel this purchase (available: ${product.stockQty}, required: ${stats.totalQty})`,
          );
        }

        lockedProducts.set(productId, {
          stockQty: product.stockQty,
          costPrice: product.costPrice,
          name: product.name,
        });
      }

      const otherCostBoundsByProduct = await purchasesModel.findOtherReceivedPurchaseCostBounds(
        existing.id,
        sortedProductIds,
        connection,
      );

      for (const productId of sortedProductIds) {
        const locked = lockedProducts.get(productId)!;
        const stats = cancelStatsByProduct.get(productId)!;
        const purchaseAvgCost = Math.round(stats.totalCostCents / stats.totalQty) / 100;
        const revertedCostPrice = computeRevertedCostOnCancel(
          locked.stockQty,
          locked.costPrice,
          stats.totalQty,
          purchaseAvgCost,
          stats.previousCostPrice,
          otherCostBoundsByProduct.get(productId) ?? null,
        );
        costReversals.push({
          productId,
          oldCostPrice: locked.costPrice,
          newCostPrice: revertedCostPrice,
        });
        await productsService.setProductStockAndCostInTx(
          productId,
          locked.stockQty - stats.totalQty,
          revertedCostPrice,
          connection,
        );
      }
    }

    await purchasesModel.updatePurchaseStatusById(existing.id, input.status, connection);

    const updated = await getPurchaseDetailWithConnection(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated purchase');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_PURCHASE_STATUS',
        tableName: 'purchases',
        recordId: updated.id,
        oldValues: { status: existing.status },
        newValues:
          costReversals.length > 0
            ? { status: updated.status, reason: normalizedReason, costReversals }
            : { status: updated.status, reason: normalizedReason },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return updated;
  });
};

export const purchasesService = {
  listPurchases,
  getPurchaseById,
  createPurchase,
  updatePurchaseStatus,
};

export default purchasesService;
