import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import type { PaginationMeta } from '../../types/api.types';
import type { AuthUser } from '../../types/auth.types';
import type { RequestMetadata, SortOrder } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { deleteUploadedFile } from '../../utils/file-storage.util';
import {
  isDuplicateEntryError,
  isForeignKeyReferenceError,
  normalizeNullableId,
  normalizeNullableText,
  normalizeOptionalNullableId,
} from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import categoriesService from '../categories/categories.service';
import productsModel from './products.model';
import type { ProductRecord, ProductSortField, UpdateProductFields } from './products.model';

export const MAX_TOTAL_STOCK = 2147483647;

export type StockAdjustmentAction = 'add' | 'deduct' | 'set';
export type { ProductRecord };
export type PublicProductRecord = ProductRecord | Omit<ProductRecord, 'costPrice'>;

export interface ListProductsQuery {
  page: number;
  limit: number;
  categoryId?: number;
  isActive?: boolean;
  lowStock?: boolean;
  outOfStock?: boolean;
  search?: string;
  sortBy: ProductSortField;
  sortOrder: SortOrder;
}

export interface ListLowStockProductsQuery {
  page: number;
  limit: number;
  categoryId?: number;
  search?: string;
}

export interface PaginatedProductsResult {
  items: PublicProductRecord[];
  pagination: PaginationMeta;
}

export interface CreateProductInput {
  categoryId?: number | string | null;
  barcode?: string | null;
  name: string;
  costPrice: number;
  sellPrice: number;
  stockQty: number;
  alertQty: number;
  unit: string;
  isActive: boolean;
}

export interface UpdateProductInput {
  categoryId?: number | string | null;
  barcode?: string | null;
  name?: string;
  costPrice?: number;
  sellPrice?: number;
  alertQty?: number;
  unit?: string;
  isActive?: boolean;
  removeImage?: boolean;
}

export interface UpdateProductStatusInput {
  isActive: boolean;
}

export interface AdjustProductStockInput {
  action: StockAdjustmentAction;
  qty: number;
  reason?: string | null;
}

const toAuditSnapshot = (product: ProductRecord): Record<string, unknown> => ({
  categoryId: product.categoryId,
  barcode: product.barcode,
  name: product.name,
  costPrice: product.costPrice,
  sellPrice: product.sellPrice,
  stockQty: product.stockQty,
  alertQty: product.alertQty,
  unit: product.unit,
  image: product.image,
  isActive: product.isActive,
});

const assertCanManageProducts = (actor: AuthUser): void => {
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    throw ApiError.forbidden('You do not have permission to manage products');
  }
};

export const lockProductById = async (
  id: number,
  connection: PoolConnection,
): Promise<ProductRecord | null> => {
  return productsModel.findProductByIdForUpdate(id, connection);
};

export const assertStockWithinLimit = (productName: string, nextStockQty: number): void => {
  if (nextStockQty > MAX_TOTAL_STOCK) {
    throw ApiError.badRequest(`Stock quantity for product "${productName}" exceeds the maximum allowed limit`);
  }
};

export const setProductStockInTx = async (
  productId: number,
  nextStockQty: number,
  connection: PoolConnection,
): Promise<void> => {
  await productsModel.updateProductStockById(productId, nextStockQty, connection);
};

export const setProductStockAndCostInTx = async (
  productId: number,
  nextStockQty: number,
  latestCostPrice: number,
  connection: PoolConnection,
): Promise<void> => {
  await productsModel.updateProductStockAndCostById(productId, nextStockQty, latestCostPrice, connection);
};

const sanitizeProductForActor = (product: ProductRecord, actor?: AuthUser): PublicProductRecord => {
  if (actor?.role !== 'cashier') {
    return product;
  }

  const { costPrice: _costPrice, ...rest } = product;
  return rest;
};

export const listProducts = async (
  query: ListProductsQuery,
  actor?: AuthUser,
): Promise<PaginatedProductsResult> => {
  if (actor?.role === 'cashier' && query.sortBy === 'costPrice') {
    throw ApiError.forbidden('Cashiers cannot sort products by cost price');
  }

  const { items, total } = await productsModel.findProducts({
    page: query.page,
    limit: query.limit,
    categoryId: query.categoryId,
    isActive: query.isActive,
    lowStock: query.lowStock,
    outOfStock: query.outOfStock,
    search: query.search,
    sortBy: query.sortBy,
    sortOrder: query.sortOrder,
  });

  const totalPages = total === 0 ? 0 : Math.ceil(total / query.limit);

  return {
    items: items.map((item) => sanitizeProductForActor(item, actor)),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
  };
};

export const listLowStockProducts = async (
  query: ListLowStockProductsQuery,
  actor?: AuthUser,
): Promise<PaginatedProductsResult> => {
  return listProducts(
    {
      page: query.page,
      limit: query.limit,
      categoryId: query.categoryId,
      isActive: true,
      lowStock: true,
      search: query.search,
      sortBy: 'stockQty',
      sortOrder: 'asc',
    },
    actor,
  );
};

export const getProductById = async (id: number, actor?: AuthUser): Promise<PublicProductRecord> => {
  const product = await productsModel.findProductById(id);
  if (!product) {
    throw ApiError.notFound('Product not found');
  }

  return sanitizeProductForActor(product, actor);
};

export const getProductByBarcode = async (
  barcode: string,
  actor?: AuthUser,
): Promise<PublicProductRecord> => {
  const normalizedBarcode = barcode.trim();
  if (!normalizedBarcode) {
    throw ApiError.badRequest('Barcode is required');
  }

  const product = await productsModel.findProductByBarcode(normalizedBarcode);
  if (!product) {
    throw ApiError.notFound('Product not found');
  }

  return sanitizeProductForActor(product, actor);
};

export const createProduct = async (
  actor: AuthUser,
  input: CreateProductInput,
  uploadedImagePath: string | null,
  meta: RequestMetadata,
): Promise<ProductRecord> => {
  assertCanManageProducts(actor);

  const normalizedName = input.name.trim();
  const normalizedBarcode = normalizeNullableText(input.barcode) ?? null;
  const normalizedCategoryId = normalizeNullableId(input.categoryId, 'Category ID');
  const normalizedUnit = input.unit.trim() || 'pcs';

  if (!normalizedName) {
    throw ApiError.badRequest('Product name is required');
  }

  if (!Number.isInteger(input.stockQty) || input.stockQty < 0 || input.stockQty > MAX_TOTAL_STOCK) {
    throw ApiError.badRequest('Stock quantity must be a valid non-negative integer');
  }

  if (!Number.isInteger(input.alertQty) || input.alertQty < 0 || input.alertQty > MAX_TOTAL_STOCK) {
    throw ApiError.badRequest('Alert quantity must be a valid non-negative integer');
  }

  if (
    !Number.isFinite(input.costPrice) ||
    input.costPrice < 0 ||
    !Number.isFinite(input.sellPrice) ||
    input.sellPrice < 0
  ) {
    throw ApiError.badRequest('Cost price and sell price must be non-negative numbers');
  }

  return withTransaction(async (connection) => {
    if (normalizedCategoryId !== null) {
      await categoriesService.ensureCategoryExists(normalizedCategoryId, connection);
    }

    if (normalizedBarcode !== null) {
      const duplicateBarcode = await productsModel.findProductByBarcode(normalizedBarcode, undefined, connection);
      if (duplicateBarcode) {
        throw ApiError.conflict('Product barcode already exists');
      }
    }

    let productId: number;
    try {
      productId = await productsModel.createProduct(
        {
          categoryId: normalizedCategoryId,
          barcode: normalizedBarcode,
          name: normalizedName,
          costPrice: input.costPrice,
          sellPrice: input.sellPrice,
          stockQty: input.stockQty,
          alertQty: input.alertQty,
          unit: normalizedUnit,
          image: uploadedImagePath,
          isActive: input.isActive,
        },
        connection,
      );
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Product barcode already exists');
      }
      throw error;
    }

    const created = await productsModel.findProductById(productId, connection);
    if (!created) {
      throw ApiError.internal('Failed to retrieve created product');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'CREATE_PRODUCT',
        tableName: 'products',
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

export const updateProduct = async (
  actor: AuthUser,
  id: number,
  input: UpdateProductInput,
  uploadedImagePath: string | null,
  meta: RequestMetadata,
): Promise<ProductRecord> => {
  assertCanManageProducts(actor);

  const hasBodyFields = Object.values(input).some((value) => value !== undefined);
  if (!hasBodyFields && !uploadedImagePath) {
    throw ApiError.badRequest('At least one product field or image must be provided');
  }

  if (uploadedImagePath && input.removeImage === true) {
    throw ApiError.badRequest('Cannot upload a new image and removeImage at the same time');
  }

  const normalizedName = input.name !== undefined ? input.name.trim() : undefined;
  const normalizedBarcode = normalizeNullableText(input.barcode);
  const normalizedCategoryId = normalizeOptionalNullableId(input.categoryId, 'Category ID');
  const normalizedUnit = input.unit !== undefined ? input.unit.trim() : undefined;

  if (normalizedName !== undefined && normalizedName.length === 0) {
    throw ApiError.badRequest('Product name cannot be empty');
  }

  if (normalizedUnit !== undefined && normalizedUnit.length === 0) {
    throw ApiError.badRequest('Unit cannot be empty');
  }

  if (
    input.alertQty !== undefined &&
    (!Number.isInteger(input.alertQty) || input.alertQty < 0 || input.alertQty > MAX_TOTAL_STOCK)
  ) {
    throw ApiError.badRequest('Alert quantity must be a valid non-negative integer');
  }

  if (
    (input.costPrice !== undefined && (!Number.isFinite(input.costPrice) || input.costPrice < 0)) ||
    (input.sellPrice !== undefined && (!Number.isFinite(input.sellPrice) || input.sellPrice < 0))
  ) {
    throw ApiError.badRequest('Cost price and sell price must be non-negative numbers');
  }

  let oldImageToDelete: string | null = null;

  const updated = await withTransaction(async (connection) => {
    const existing = await productsModel.findProductByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Product not found');
    }

    const fieldsToUpdate: UpdateProductFields = {};

    if (normalizedCategoryId !== undefined && normalizedCategoryId !== existing.categoryId) {
      if (normalizedCategoryId !== null) {
        await categoriesService.ensureCategoryExists(normalizedCategoryId, connection);
      }
      fieldsToUpdate.categoryId = normalizedCategoryId;
    }

    if (normalizedBarcode !== undefined && normalizedBarcode !== existing.barcode) {
      if (normalizedBarcode !== null) {
        const duplicateBarcode = await productsModel.findProductByBarcode(normalizedBarcode, existing.id, connection);
        if (duplicateBarcode) {
          throw ApiError.conflict('Product barcode already exists');
        }
      }
      fieldsToUpdate.barcode = normalizedBarcode;
    }

    if (normalizedName !== undefined && normalizedName !== existing.name) {
      fieldsToUpdate.name = normalizedName;
    }

    if (input.costPrice !== undefined && input.costPrice !== existing.costPrice) {
      fieldsToUpdate.costPrice = input.costPrice;
    }

    if (input.sellPrice !== undefined && input.sellPrice !== existing.sellPrice) {
      fieldsToUpdate.sellPrice = input.sellPrice;
    }

    if (input.alertQty !== undefined && input.alertQty !== existing.alertQty) {
      fieldsToUpdate.alertQty = input.alertQty;
    }

    if (normalizedUnit !== undefined && normalizedUnit !== existing.unit) {
      fieldsToUpdate.unit = normalizedUnit;
    }

    if (input.isActive !== undefined && input.isActive !== existing.isActive) {
      fieldsToUpdate.isActive = input.isActive;
    }

    if (uploadedImagePath) {
      fieldsToUpdate.image = uploadedImagePath;
      if (existing.image && existing.image !== uploadedImagePath) {
        oldImageToDelete = existing.image;
      }
    } else if (input.removeImage === true && existing.image !== null) {
      fieldsToUpdate.image = null;
      oldImageToDelete = existing.image;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      const current = await productsModel.findProductById(existing.id, connection);
      return current ?? existing;
    }

    try {
      await productsModel.updateProductById(existing.id, fieldsToUpdate, connection);
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Product barcode already exists');
      }
      throw error;
    }

    const refreshed = await productsModel.findProductById(existing.id, connection);
    if (!refreshed) {
      throw ApiError.internal('Failed to retrieve updated product');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_PRODUCT',
        tableName: 'products',
        recordId: refreshed.id,
        oldValues: toAuditSnapshot(existing),
        newValues: toAuditSnapshot(refreshed),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return refreshed;
  });

  if (oldImageToDelete) {
    void deleteUploadedFile(oldImageToDelete);
  }

  return updated;
};

export const updateProductStatus = async (
  actor: AuthUser,
  id: number,
  input: UpdateProductStatusInput,
  meta: RequestMetadata,
): Promise<ProductRecord> => {
  assertCanManageProducts(actor);

  return withTransaction(async (connection) => {
    const existing = await productsModel.findProductByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Product not found');
    }

    if (existing.isActive === input.isActive) {
      const current = await productsModel.findProductById(existing.id, connection);
      return current ?? existing;
    }

    await productsModel.updateProductStatusById(existing.id, input.isActive, connection);

    const updated = await productsModel.findProductById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated product');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_PRODUCT_STATUS',
        tableName: 'products',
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

export const adjustProductStock = async (
  actor: AuthUser,
  id: number,
  input: AdjustProductStockInput,
  meta: RequestMetadata,
): Promise<ProductRecord> => {
  assertCanManageProducts(actor);

  if (!Number.isInteger(input.qty) || input.qty < 0 || input.qty > MAX_TOTAL_STOCK) {
    throw ApiError.badRequest('Quantity must be a valid non-negative integer');
  }

  if ((input.action === 'add' || input.action === 'deduct') && input.qty < 1) {
    throw ApiError.badRequest('Quantity must be at least 1 for add or deduct actions');
  }

  const normalizedReason = normalizeNullableText(input.reason) ?? null;

  return withTransaction(async (connection) => {
    const existing = await productsModel.findProductByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Product not found');
    }

    let nextStockQty: number;
    if (input.action === 'add') {
      nextStockQty = existing.stockQty + input.qty;
      if (nextStockQty > MAX_TOTAL_STOCK) {
        throw ApiError.badRequest('Product stock quantity exceeds the maximum allowed limit');
      }
    } else if (input.action === 'deduct') {
      if (input.qty > existing.stockQty) {
        throw ApiError.badRequest('Insufficient product stock quantity');
      }
      nextStockQty = existing.stockQty - input.qty;
    } else {
      nextStockQty = input.qty;
    }

    if (nextStockQty === existing.stockQty) {
      const current = await productsModel.findProductById(existing.id, connection);
      return current ?? existing;
    }

    await productsModel.updateProductStockById(existing.id, nextStockQty, connection);

    const updated = await productsModel.findProductById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated product');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'ADJUST_PRODUCT_STOCK',
        tableName: 'products',
        recordId: updated.id,
        oldValues: { stockQty: existing.stockQty },
        newValues: {
          stockQty: updated.stockQty,
          action: input.action,
          qty: input.qty,
          reason: normalizedReason,
        },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return updated;
  });
};

export const deleteProduct = async (
  actor: AuthUser,
  id: number,
  meta: RequestMetadata,
): Promise<void> => {
  if (actor.role !== 'owner') {
    throw ApiError.forbidden('Only owners can delete products');
  }

  let imageToDelete: string | null = null;

  await withTransaction(async (connection) => {
    const existing = await productsModel.findProductByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Product not found');
    }

    try {
      await productsModel.deleteProductById(existing.id, connection);
    } catch (error: unknown) {
      if (isForeignKeyReferenceError(error)) {
        throw ApiError.conflict(
          'Cannot delete product because it is referenced by existing sales or purchases. Deactivate it instead.',
        );
      }
      throw error;
    }

    imageToDelete = existing.image;

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'DELETE_PRODUCT',
        tableName: 'products',
        recordId: existing.id,
        oldValues: toAuditSnapshot(existing),
        newValues: null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );
  });

  if (imageToDelete) {
    void deleteUploadedFile(imageToDelete);
  }
};

export const productsService = {
  lockProductById,
  assertStockWithinLimit,
  setProductStockInTx,
  setProductStockAndCostInTx,
  listProducts,
  listLowStockProducts,
  getProductById,
  getProductByBarcode,
  createProduct,
  updateProduct,
  updateProductStatus,
  adjustProductStock,
  deleteProduct,
};

export default productsService;
