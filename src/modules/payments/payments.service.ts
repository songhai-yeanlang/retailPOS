import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import type { PaginationMeta } from '../../types/api.types';
import type { AuthUser } from '../../types/auth.types';
import type { PaymentMethodType, RequestMetadata, SortOrder } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { deleteUploadedFile } from '../../utils/file-storage.util';
import { isDuplicateEntryError, isForeignKeyReferenceError, normalizeNullableText } from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import paymentsModel from './payments.model';
import type {
  PaymentMethodRecord,
  PaymentMethodSortField,
  UpdatePaymentMethodFields,
} from './payments.model';

export type { PaymentMethodRecord, PaymentMethodType };

export interface ListPaymentMethodsQuery {
  page: number;
  limit: number;
  type?: PaymentMethodType;
  isActive?: boolean;
  search?: string;
  sortBy: PaymentMethodSortField;
  sortOrder: SortOrder;
}

export interface PaginatedPaymentMethodsResult {
  items: PaymentMethodRecord[];
  pagination: PaginationMeta;
}

export interface CreatePaymentMethodInput {
  name: string;
  type: PaymentMethodType;
  accountName?: string | null;
  accountNumber?: string | null;
  isActive: boolean;
}

export interface UpdatePaymentMethodInput {
  name?: string;
  type?: PaymentMethodType;
  accountName?: string | null;
  accountNumber?: string | null;
  isActive?: boolean;
  removeQrImage?: boolean;
}

export interface UpdatePaymentMethodStatusInput {
  isActive: boolean;
}

const toAuditSnapshot = (method: PaymentMethodRecord): Record<string, unknown> => ({
  name: method.name,
  type: method.type,
  accountName: method.accountName,
  accountNumber: method.accountNumber,
  qrImage: method.qrImage,
  isActive: method.isActive,
});

const assertCanManagePaymentMethods = (actor: AuthUser): void => {
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    throw ApiError.forbidden('You do not have permission to manage payment methods');
  }
};

export const getActivePaymentMethodForCheckout = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<PaymentMethodRecord> => {
  const paymentMethod = await paymentsModel.findPaymentMethodBasicById(id, connection);
  if (!paymentMethod) {
    throw ApiError.badRequest('Selected payment method does not exist');
  }
  if (!paymentMethod.isActive) {
    throw ApiError.badRequest(`Payment method "${paymentMethod.name}" is inactive`);
  }
  return paymentMethod;
};

export const listPaymentMethods = async (query: ListPaymentMethodsQuery): Promise<PaginatedPaymentMethodsResult> => {
  const { items, total } = await paymentsModel.findPaymentMethods({
    page: query.page,
    limit: query.limit,
    type: query.type,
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

export const getPaymentMethodById = async (id: number): Promise<PaymentMethodRecord> => {
  const method = await paymentsModel.findPaymentMethodById(id);
  if (!method) {
    throw ApiError.notFound('Payment method not found');
  }

  return method;
};

export const createPaymentMethod = async (
  actor: AuthUser,
  input: CreatePaymentMethodInput,
  uploadedQrPath: string | null,
  meta: RequestMetadata,
): Promise<PaymentMethodRecord> => {
  assertCanManagePaymentMethods(actor);

  const normalizedName = input.name.trim();
  const normalizedAccountName = normalizeNullableText(input.accountName) ?? null;
  const normalizedAccountNumber = normalizeNullableText(input.accountNumber) ?? null;

  if (!normalizedName) {
    throw ApiError.badRequest('Payment method name is required');
  }

  return withTransaction(async (connection) => {
    const duplicate = await paymentsModel.findPaymentMethodByName(normalizedName, undefined, connection);
    if (duplicate) {
      throw ApiError.conflict('Payment method name already exists');
    }

    let methodId: number;
    try {
      methodId = await paymentsModel.createPaymentMethod(
        {
          name: normalizedName,
          type: input.type,
          accountName: normalizedAccountName,
          accountNumber: normalizedAccountNumber,
          qrImage: uploadedQrPath,
          isActive: input.isActive,
        },
        connection,
      );
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Payment method name already exists');
      }
      throw error;
    }

    const created = await paymentsModel.findPaymentMethodById(methodId, connection);
    if (!created) {
      throw ApiError.internal('Failed to retrieve created payment method');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'CREATE_PAYMENT_METHOD',
        tableName: 'payment_methods',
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

export const updatePaymentMethod = async (
  actor: AuthUser,
  id: number,
  input: UpdatePaymentMethodInput,
  uploadedQrPath: string | null,
  meta: RequestMetadata,
): Promise<PaymentMethodRecord> => {
  assertCanManagePaymentMethods(actor);

  const hasBodyFields = Object.values(input).some((value) => value !== undefined);
  if (!hasBodyFields && !uploadedQrPath) {
    throw ApiError.badRequest('At least one payment method field or QR image must be provided');
  }

  if (uploadedQrPath && input.removeQrImage === true) {
    throw ApiError.badRequest('Cannot upload a new QR image and removeQrImage at the same time');
  }

  const normalizedName = input.name !== undefined ? input.name.trim() : undefined;
  const normalizedAccountName = normalizeNullableText(input.accountName);
  const normalizedAccountNumber = normalizeNullableText(input.accountNumber);

  if (normalizedName !== undefined && normalizedName.length === 0) {
    throw ApiError.badRequest('Payment method name cannot be empty');
  }

  let oldQrImageToDelete: string | null = null;

  const updated = await withTransaction(async (connection) => {
    const existing = await paymentsModel.findPaymentMethodByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Payment method not found');
    }

    const fieldsToUpdate: UpdatePaymentMethodFields = {};

    if (normalizedName !== undefined && normalizedName !== existing.name) {
      const duplicate = await paymentsModel.findPaymentMethodByName(normalizedName, existing.id, connection);
      if (duplicate) {
        throw ApiError.conflict('Payment method name already exists');
      }
      fieldsToUpdate.name = normalizedName;
    }

    if (input.type !== undefined && input.type !== existing.type) {
      fieldsToUpdate.type = input.type;
    }

    if (normalizedAccountName !== undefined && normalizedAccountName !== existing.accountName) {
      fieldsToUpdate.accountName = normalizedAccountName;
    }

    if (normalizedAccountNumber !== undefined && normalizedAccountNumber !== existing.accountNumber) {
      fieldsToUpdate.accountNumber = normalizedAccountNumber;
    }

    if (input.isActive !== undefined && input.isActive !== existing.isActive) {
      fieldsToUpdate.isActive = input.isActive;
    }

    if (uploadedQrPath) {
      fieldsToUpdate.qrImage = uploadedQrPath;
      if (existing.qrImage && existing.qrImage !== uploadedQrPath) {
        oldQrImageToDelete = existing.qrImage;
      }
    } else if (input.removeQrImage === true && existing.qrImage !== null) {
      fieldsToUpdate.qrImage = null;
      oldQrImageToDelete = existing.qrImage;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      const current = await paymentsModel.findPaymentMethodById(existing.id, connection);
      return current ?? existing;
    }

    try {
      await paymentsModel.updatePaymentMethodById(existing.id, fieldsToUpdate, connection);
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Payment method name already exists');
      }
      throw error;
    }

    const refreshed = await paymentsModel.findPaymentMethodById(existing.id, connection);
    if (!refreshed) {
      throw ApiError.internal('Failed to retrieve updated payment method');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_PAYMENT_METHOD',
        tableName: 'payment_methods',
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

  if (oldQrImageToDelete) {
    void deleteUploadedFile(oldQrImageToDelete);
  }

  return updated;
};

export const updatePaymentMethodStatus = async (
  actor: AuthUser,
  id: number,
  input: UpdatePaymentMethodStatusInput,
  meta: RequestMetadata,
): Promise<PaymentMethodRecord> => {
  assertCanManagePaymentMethods(actor);

  return withTransaction(async (connection) => {
    const existing = await paymentsModel.findPaymentMethodByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Payment method not found');
    }

    if (existing.isActive === input.isActive) {
      const current = await paymentsModel.findPaymentMethodById(existing.id, connection);
      return current ?? existing;
    }

    await paymentsModel.updatePaymentMethodStatusById(existing.id, input.isActive, connection);

    const updated = await paymentsModel.findPaymentMethodById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated payment method');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_PAYMENT_METHOD_STATUS',
        tableName: 'payment_methods',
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

export const deletePaymentMethod = async (
  actor: AuthUser,
  id: number,
  meta: RequestMetadata,
): Promise<void> => {
  if (actor.role !== 'owner') {
    throw ApiError.forbidden('Only owners can delete payment methods');
  }

  let qrImageToDelete: string | null = null;

  await withTransaction(async (connection) => {
    const existing = await paymentsModel.findPaymentMethodByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Payment method not found');
    }

    try {
      await paymentsModel.deletePaymentMethodById(existing.id, connection);
    } catch (error: unknown) {
      if (isForeignKeyReferenceError(error)) {
        throw ApiError.conflict(
          'Cannot delete payment method because it is referenced by existing sales. Deactivate it instead.',
        );
      }
      throw error;
    }

    qrImageToDelete = existing.qrImage;

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'DELETE_PAYMENT_METHOD',
        tableName: 'payment_methods',
        recordId: existing.id,
        oldValues: toAuditSnapshot(existing),
        newValues: null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );
  });

  if (qrImageToDelete) {
    void deleteUploadedFile(qrImageToDelete);
  }
};

export const paymentsService = {
  getActivePaymentMethodForCheckout,
  listPaymentMethods,
  getPaymentMethodById,
  createPaymentMethod,
  updatePaymentMethod,
  updatePaymentMethodStatus,
  deletePaymentMethod,
};

export default paymentsService;
