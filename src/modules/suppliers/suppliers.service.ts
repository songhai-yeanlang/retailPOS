import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import type { PaginationMeta } from '../../types/api.types';
import type { AuthUser } from '../../types/auth.types';
import type { RequestMetadata, SortOrder } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { isDuplicateEntryError, normalizeNullableText } from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import suppliersModel from './suppliers.model';
import type { SupplierRecord, SupplierSortField, UpdateSupplierFields } from './suppliers.model';

export interface ListSuppliersQuery {
  page: number;
  limit: number;
  search?: string;
  sortBy: SupplierSortField;
  sortOrder: SortOrder;
}

export interface PaginatedSuppliersResult {
  items: SupplierRecord[];
  pagination: PaginationMeta;
}

export interface CreateSupplierInput {
  name: string;
  phone?: string | null;
  address?: string | null;
}

export interface UpdateSupplierInput {
  name?: string;
  phone?: string | null;
  address?: string | null;
}

const toAuditSnapshot = (supplier: SupplierRecord): Record<string, unknown> => ({
  name: supplier.name,
  phone: supplier.phone,
  address: supplier.address,
});

const assertCanManageSuppliers = (actor: AuthUser): void => {
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    throw ApiError.forbidden('You do not have permission to manage suppliers');
  }
};

export const ensureSupplierExists = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<SupplierRecord> => {
  const supplier = await suppliersModel.findSupplierById(id, connection);
  if (!supplier) {
    throw ApiError.badRequest('Selected supplier does not exist');
  }
  return supplier;
};

export const listSuppliers = async (query: ListSuppliersQuery): Promise<PaginatedSuppliersResult> => {
  const { items, total } = await suppliersModel.findSuppliers({
    page: query.page,
    limit: query.limit,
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

export const getSupplierById = async (id: number): Promise<SupplierRecord> => {
  const supplier = await suppliersModel.findSupplierById(id);
  if (!supplier) {
    throw ApiError.notFound('Supplier not found');
  }

  return supplier;
};

export const createSupplier = async (
  actor: AuthUser,
  input: CreateSupplierInput,
  meta: RequestMetadata,
): Promise<SupplierRecord> => {
  assertCanManageSuppliers(actor);

  const normalizedName = input.name.trim();
  const normalizedPhone = normalizeNullableText(input.phone) ?? null;
  const normalizedAddress = normalizeNullableText(input.address) ?? null;

  if (!normalizedName) {
    throw ApiError.badRequest('Supplier name is required');
  }

  return withTransaction(async (connection) => {
    const duplicate = await suppliersModel.findSupplierByName(normalizedName, undefined, connection);
    if (duplicate) {
      throw ApiError.conflict('Supplier name already exists');
    }

    let supplierId: number;
    try {
      supplierId = await suppliersModel.createSupplier(
        {
          name: normalizedName,
          phone: normalizedPhone,
          address: normalizedAddress,
        },
        connection,
      );
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Supplier name already exists');
      }
      throw error;
    }

    const created = await suppliersModel.findSupplierById(supplierId, connection);
    if (!created) {
      throw ApiError.internal('Failed to retrieve created supplier');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'CREATE_SUPPLIER',
        tableName: 'suppliers',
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

export const updateSupplier = async (
  actor: AuthUser,
  id: number,
  input: UpdateSupplierInput,
  meta: RequestMetadata,
): Promise<SupplierRecord> => {
  assertCanManageSuppliers(actor);

  const normalizedName = input.name !== undefined ? input.name.trim() : undefined;
  const normalizedPhone = normalizeNullableText(input.phone);
  const normalizedAddress = normalizeNullableText(input.address);

  if (normalizedName !== undefined && normalizedName.length === 0) {
    throw ApiError.badRequest('Supplier name cannot be empty');
  }

  return withTransaction(async (connection) => {
    const existing = await suppliersModel.findSupplierByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Supplier not found');
    }

    const fieldsToUpdate: UpdateSupplierFields = {};

    if (normalizedName !== undefined && normalizedName !== existing.name) {
      const duplicate = await suppliersModel.findSupplierByName(normalizedName, existing.id, connection);
      if (duplicate) {
        throw ApiError.conflict('Supplier name already exists');
      }
      fieldsToUpdate.name = normalizedName;
    }

    if (normalizedPhone !== undefined && normalizedPhone !== existing.phone) {
      fieldsToUpdate.phone = normalizedPhone;
    }

    if (normalizedAddress !== undefined && normalizedAddress !== existing.address) {
      fieldsToUpdate.address = normalizedAddress;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      const current = await suppliersModel.findSupplierById(existing.id, connection);
      return current ?? existing;
    }

    try {
      await suppliersModel.updateSupplierById(existing.id, fieldsToUpdate, connection);
    } catch (error: unknown) {
      if (isDuplicateEntryError(error)) {
        throw ApiError.conflict('Supplier name already exists');
      }
      throw error;
    }

    const updated = await suppliersModel.findSupplierById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated supplier');
    }

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'UPDATE_SUPPLIER',
        tableName: 'suppliers',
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

export const deleteSupplier = async (
  actor: AuthUser,
  id: number,
  meta: RequestMetadata,
): Promise<void> => {
  assertCanManageSuppliers(actor);

  await withTransaction(async (connection) => {
    const existing = await suppliersModel.findSupplierByIdForUpdate(id, connection);
    if (!existing) {
      throw ApiError.notFound('Supplier not found');
    }

    await suppliersModel.deleteSupplierById(existing.id, connection);

    await auditLogsService.recordAuditLog(
      {
        userId: actor.id,
        action: 'DELETE_SUPPLIER',
        tableName: 'suppliers',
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

export const suppliersService = {
  ensureSupplierExists,
  listSuppliers,
  getSupplierById,
  createSupplier,
  updateSupplier,
  deleteSupplier,
};

export default suppliersService;
