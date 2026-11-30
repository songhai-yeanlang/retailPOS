import crypto from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import env from '../../config/env.config';
import type { PaginationMeta } from '../../types/api.types';
import type { AuthUser } from '../../types/auth.types';
import type { RequestMetadata, SortOrder } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { formatDateYmdInTimezone, resolveDateRange } from '../../utils/date.util';
import { toCents } from '../../utils/money.util';
import { isDuplicateEntryError, normalizeNullableId, normalizeNullableText } from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import customersService from '../customers/customers.service';
import paymentsService from '../payments/payments.service';
import productsService from '../products/products.service';
import settingsService from '../settings/settings.service';
import salesModel from './sales.model';
import type {
  CreateSaleItemFields,
  SaleDetailRecord,
  SaleRecord,
  SaleSortField,
  SaleStatus,
} from './sales.model';

const MAX_MONEY_CENTS = 999999999999;

export interface ListSalesQuery {
  page: number;
  limit: number;
  userId?: number;
  customerId?: number;
  paymentMethodId?: number;
  status?: SaleStatus;
  startDate?: string;
  endDate?: string;
  search?: string;
  sortBy: SaleSortField;
  sortOrder: SortOrder;
}

export interface PaginatedSalesResult {
  items: SaleRecord[];
  pagination: PaginationMeta;
}

export interface CreateSaleItemInput {
  productId: number;
  qty: number;
}

export interface CreateSaleInput {
  customerId?: number | string | null;
  paymentMethodId: number;
  paymentRef?: string | null;
  discount: number;
  tax: number;
  paidAmount: number;
  note?: string | null;
  items: CreateSaleItemInput[];
}

export interface UpdateSaleStatusInput {
  status: 'cancelled' | 'refunded';
  reason?: string | null;
}

const generateInvoiceNo = async (connection: PoolConnection): Promise<string> => {
  const datePart = formatDateYmdInTimezone(new Date(), env.db.timezone);

  for (let attempt = 0; attempt < 5; attempt++) {
    const randomPart = crypto.randomBytes(4).toString('hex').toUpperCase();
    const candidate = `INV-${datePart}-${randomPart}`;
    const exists = await salesModel.existsSaleByInvoiceNo(candidate, connection);
    if (!exists) {
      return candidate;
    }
  }

  throw ApiError.internal('Failed to generate unique invoice number');
};

const getSaleDetailWithConnection = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<SaleDetailRecord | null> => {
  const sale = await salesModel.findSaleById(id, connection);
  if (!sale) {
    return null;
  }

  const items = await salesModel.findSaleItemsBySaleId(id, connection);
  return {
    ...sale,
    items,
  };
};

export const listSales = async (query: ListSalesQuery): Promise<PaginatedSalesResult> => {
  const { sqlStartDate, sqlEndDate } = resolveDateRange(query.startDate, query.endDate);

  const { items, total } = await salesModel.findSales({
    page: query.page,
    limit: query.limit,
    userId: query.userId,
    customerId: query.customerId,
    paymentMethodId: query.paymentMethodId,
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

export const getSaleById = async (id: number): Promise<SaleDetailRecord> => {
  const detail = await getSaleDetailWithConnection(id);
  if (!detail) {
    throw ApiError.notFound('Sale not found');
  }

  return detail;
};

export const getSaleByInvoiceNo = async (invoiceNo: string): Promise<SaleDetailRecord> => {
  const normalizedInvoiceNo = invoiceNo.trim();
  if (!normalizedInvoiceNo) {
    throw ApiError.badRequest('Invoice number is required');
  }

  const sale = await salesModel.findSaleByInvoiceNo(normalizedInvoiceNo);
  if (!sale) {
    throw ApiError.notFound('Sale not found');
  }

  const items = await salesModel.findSaleItemsBySaleId(sale.id);
  return {
    ...sale,
    items,
  };
};

export const createSale = async (
  actor: AuthUser,
  input: CreateSaleInput,
  meta: RequestMetadata,
): Promise<SaleDetailRecord> => {
  if (!Number.isInteger(input.paymentMethodId) || input.paymentMethodId <= 0) {
    throw ApiError.badRequest('Payment method ID must be a positive integer');
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw ApiError.badRequest('At least one sale item is required');
  }

  if (!Number.isFinite(input.discount) || input.discount < 0) {
    throw ApiError.badRequest('Discount must be a non-negative number');
  }

  if (!Number.isFinite(input.tax) || input.tax < 0) {
    throw ApiError.badRequest('Tax must be a non-negative number');
  }

  if (!Number.isFinite(input.paidAmount) || input.paidAmount < 0) {
    throw ApiError.badRequest('Paid amount must be a non-negative number');
  }

  const normalizedCustomerId = normalizeNullableId(input.customerId, 'Customer ID');
  const normalizedPaymentRef = normalizeNullableText(input.paymentRef) ?? null;
  const normalizedNote = normalizeNullableText(input.note) ?? null;

  const qtyByProduct = new Map<number, number>();
  for (const item of input.items) {
    if (!Number.isInteger(item.productId) || item.productId <= 0) {
      throw ApiError.badRequest('Product ID must be a positive integer');
    }
    if (!Number.isInteger(item.qty) || item.qty < 1) {
      throw ApiError.badRequest('Item quantity must be at least 1');
    }
    qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.qty);
  }

  const sortedProductIds = [...qtyByProduct.keys()].sort((a, b) => a - b);

  return withTransaction(async (connection) => {
    const paymentMethod = await paymentsService.getActivePaymentMethodForCheckout(
      input.paymentMethodId,
      connection,
    );

    // Lock products in ascending ID order to prevent deadlocks
    const lockedProducts = new Map<number, { name: string; costPrice: number; sellPrice: number; stockQty: number }>();
    for (const productId of sortedProductIds) {
      const product = await productsService.lockProductById(productId, connection);
      if (!product) {
        throw ApiError.badRequest(`Product with ID ${productId} does not exist`);
      }
      if (!product.isActive) {
        throw ApiError.badRequest(`Product "${product.name}" is inactive and cannot be sold`);
      }

      const requestedQty = qtyByProduct.get(productId)!;
      if (product.stockQty < requestedQty) {
        throw ApiError.badRequest(
          `Insufficient stock for product "${product.name}" (available: ${product.stockQty}, requested: ${requestedQty})`,
        );
      }

      lockedProducts.set(productId, {
        name: product.name,
        costPrice: product.costPrice,
        sellPrice: product.sellPrice,
        stockQty: product.stockQty,
      });
    }

    let lockedCustomer: { id: number; points: number } | null = null;
    if (normalizedCustomerId !== null) {
      const customer = await customersService.lockCustomerForCheckout(normalizedCustomerId, connection);
      lockedCustomer = { id: customer.id, points: customer.points };
    }

    const preparedItems: CreateSaleItemFields[] = [];
    let subtotalCents = 0;

    for (const item of input.items) {
      const locked = lockedProducts.get(item.productId)!;
      const costPriceCents = toCents(locked.costPrice);
      const unitPriceCents = toCents(locked.sellPrice);
      const lineSubtotalCents = item.qty * unitPriceCents;

      if (!Number.isSafeInteger(lineSubtotalCents) || lineSubtotalCents > MAX_MONEY_CENTS) {
        throw ApiError.badRequest('Sale line subtotal exceeds the maximum allowed amount');
      }

      subtotalCents += lineSubtotalCents;
      if (!Number.isSafeInteger(subtotalCents) || subtotalCents > MAX_MONEY_CENTS) {
        throw ApiError.badRequest('Sale subtotal exceeds the maximum allowed amount');
      }

      preparedItems.push({
        productId: item.productId,
        qty: item.qty,
        costPrice: costPriceCents / 100,
        unitPrice: unitPriceCents / 100,
        subtotal: lineSubtotalCents / 100,
      });
    }

    const discountCents = toCents(input.discount);
    if (discountCents > subtotalCents) {
      throw ApiError.badRequest('Discount cannot exceed subtotal');
    }

    const taxCents = toCents(input.tax);
    const totalAmountCents = subtotalCents - discountCents + taxCents;
    if (!Number.isSafeInteger(totalAmountCents) || totalAmountCents > MAX_MONEY_CENTS) {
      throw ApiError.badRequest('Sale total amount exceeds the maximum allowed amount');
    }

    const paidAmountCents = toCents(input.paidAmount);
    if (!Number.isSafeInteger(paidAmountCents) || paidAmountCents > MAX_MONEY_CENTS) {
      throw ApiError.badRequest('Paid amount exceeds the maximum allowed amount');
    }
    if (paidAmountCents < totalAmountCents) {
      throw ApiError.badRequest('Paid amount is less than total amount');
    }

    const changeAmountCents = paidAmountCents - totalAmountCents;
    const subtotal = subtotalCents / 100;
    const discount = discountCents / 100;
    const tax = taxCents / 100;
    const totalAmount = totalAmountCents / 100;
    const paidAmount = paidAmountCents / 100;
    const changeAmount = changeAmountCents / 100;

    const exchangeRate = await settingsService.getEffectiveExchangeRate(connection);

    let saleId: number | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const invoiceNo = await generateInvoiceNo(connection);
      try {
        saleId = await salesModel.createSale(
          {
            invoiceNo,
            userId: actor.id,
            customerId: normalizedCustomerId,
            paymentMethodId: paymentMethod.id,
            paymentRef: normalizedPaymentRef,
            subtotal,
            discount,
            tax,
            totalAmount,
            paidAmount,
            changeAmount,
            exchangeRate,
            status: 'completed',
            note: normalizedNote,
          },
          connection,
        );
        break;
      } catch (error: unknown) {
        if (!isDuplicateEntryError(error) || attempt === 4) {
          throw error;
        }
      }
    }

    if (saleId === null) {
      throw ApiError.internal('Failed to generate unique invoice number');
    }

    await salesModel.createSaleItems(saleId, preparedItems, connection);

    for (const productId of sortedProductIds) {
      const locked = lockedProducts.get(productId)!;
      const soldQty = qtyByProduct.get(productId)!;
      await productsService.setProductStockInTx(productId, locked.stockQty - soldQty, connection);
    }

    const earnedPoints = Math.floor(totalAmountCents / 100);
    if (lockedCustomer && earnedPoints > 0) {
      await customersService.awardLoyaltyPointsInTx(
        lockedCustomer.id,
        lockedCustomer.points,
        earnedPoints,
        connection,
      );
    }

    const created = await getSaleDetailWithConnection(saleId, connection);
    if (!created) {
      throw ApiError.internal('Failed to retrieve created sale');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'CREATE_SALE',
        tableName: 'sales',
        recordId: created.id,
        oldValues: null,
        newValues: {
          invoiceNo: created.invoiceNo,
          customerId: created.customerId,
          paymentMethodId: created.paymentMethodId,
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

export const updateSaleStatus = async (
  actor: AuthUser,
  id: number,
  input: UpdateSaleStatusInput,
  meta: RequestMetadata,
): Promise<SaleDetailRecord> => {
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    throw ApiError.forbidden('Only owners and managers can cancel or refund sales');
  }

  if (input.status !== 'cancelled' && input.status !== 'refunded') {
    throw ApiError.badRequest('Target status must be cancelled or refunded');
  }

  const normalizedReason = normalizeNullableText(input.reason) ?? null;

  return withTransaction(async (connection) => {
    const existing = await salesModel.findSaleByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Sale not found');
    }

    if (existing.status === input.status) {
      const current = await getSaleDetailWithConnection(existing.id, connection);
      if (!current) {
        throw ApiError.internal('Failed to retrieve sale');
      }
      return current;
    }

    if (existing.status !== 'completed') {
      throw ApiError.badRequest(`Cannot change status of a ${existing.status} sale`);
    }

    const items = await salesModel.findSaleItemsBySaleId(existing.id, connection);
    const qtyByProduct = new Map<number, number>();
    for (const item of items) {
      qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.qty);
    }

    const sortedProductIds = [...qtyByProduct.keys()].sort((a, b) => a - b);
    const lockedProducts = new Map<number, { stockQty: number; name: string }>();

    for (const productId of sortedProductIds) {
      const product = await productsService.lockProductById(productId, connection);
      if (!product) {
        throw ApiError.badRequest(`Product with ID ${productId} no longer exists`);
      }

      const qtyToRestore = qtyByProduct.get(productId)!;
      productsService.assertStockWithinLimit(product.name, product.stockQty + qtyToRestore);

      lockedProducts.set(productId, { stockQty: product.stockQty, name: product.name });
    }

    for (const productId of sortedProductIds) {
      const locked = lockedProducts.get(productId)!;
      const qtyToRestore = qtyByProduct.get(productId)!;
      await productsService.setProductStockInTx(productId, locked.stockQty + qtyToRestore, connection);
    }

    if (existing.customerId !== null) {
      const pointsToReverse = Math.floor(toCents(existing.totalAmount) / 100);
      await customersService.reverseLoyaltyPointsInTx(existing.customerId, pointsToReverse, connection);
    }

    await salesModel.updateSaleStatusById(existing.id, input.status, connection);

    const updated = await getSaleDetailWithConnection(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated sale');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: input.status === 'refunded' ? 'REFUND_SALE' : 'CANCEL_SALE',
        tableName: 'sales',
        recordId: updated.id,
        oldValues: { status: existing.status },
        newValues: { status: updated.status, reason: normalizedReason },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return updated;
  });
};

export const salesService = {
  listSales,
  getSaleById,
  getSaleByInvoiceNo,
  createSale,
  updateSaleStatus,
};

export default salesService;
