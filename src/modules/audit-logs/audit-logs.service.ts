import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import type { PaginationMeta } from '../../types/api.types';
import type { AuthUser } from '../../types/auth.types';
import type { RequestMetadata, SortOrder } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { resolveDateRange } from '../../utils/date.util';
import auditLogsModel from './audit-logs.model';
import type { AuditLogRecord, CreateAuditLogInput } from './audit-logs.model';

export type { AuditLogRecord, CreateAuditLogInput };

export interface ListAuditLogsQuery {
  page: number;
  limit: number;
  userId?: number;
  action?: string;
  tableName?: string;
  recordId?: number;
  startDate?: string;
  endDate?: string;
  search?: string;
  sortOrder: SortOrder;
}

export interface PaginatedAuditLogsResult {
  items: AuditLogRecord[];
  pagination: PaginationMeta;
}

export interface DeleteAllAuditLogsResult {
  deletedCount: number;
}

export const recordAuditLog = async (
  input: CreateAuditLogInput,
  connection: PoolConnection | null = null,
): Promise<number> => {
  return auditLogsModel.createAuditLog(input, connection);
};

export const listAuditLogs = async (query: ListAuditLogsQuery): Promise<PaginatedAuditLogsResult> => {
  const { sqlStartDate, sqlEndDate } = resolveDateRange(query.startDate, query.endDate);

  const { items, total } = await auditLogsModel.findAuditLogs({
    page: query.page,
    limit: query.limit,
    userId: query.userId,
    action: query.action,
    tableName: query.tableName,
    recordId: query.recordId,
    startDate: sqlStartDate,
    endDate: sqlEndDate,
    search: query.search,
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

export const getAuditLogById = async (id: number): Promise<AuditLogRecord> => {
  const auditLog = await auditLogsModel.findAuditLogById(id);
  if (!auditLog) {
    throw ApiError.notFound('Audit log not found');
  }

  return auditLog;
};

export const deleteAuditLogById = async (
  actor: AuthUser,
  id: number,
  meta: RequestMetadata,
): Promise<void> => {
  if (actor.role !== 'owner') {
    throw ApiError.forbidden('Only owners can delete audit logs');
  }

  await withTransaction(async (connection) => {
    const existing = await auditLogsModel.findAuditLogById(id, connection);
    if (!existing) {
      throw ApiError.notFound('Audit log not found');
    }

    const deletedRows = await auditLogsModel.deleteAuditLogById(id, connection);
    if (deletedRows === 0) {
      throw ApiError.notFound('Audit log not found');
    }

    await auditLogsModel.createAuditLog(
      {
        userId: actor.id,
        action: 'DELETE_AUDIT_LOG',
        tableName: 'audit_logs',
        recordId: existing.id,
        oldValues: {
          userId: existing.userId,
          action: existing.action,
          tableName: existing.tableName,
          recordId: existing.recordId,
        },
        newValues: null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );
  });
};

export const deleteAllAuditLogs = async (
  actor: AuthUser,
  meta: RequestMetadata,
): Promise<DeleteAllAuditLogsResult> => {
  if (actor.role !== 'owner') {
    throw ApiError.forbidden('Only owners can clear audit logs');
  }

  return withTransaction(async (connection) => {
    const deletedCount = await auditLogsModel.deleteAllAuditLogs(connection);

    await auditLogsModel.createAuditLog(
      {
        userId: actor.id,
        action: 'CLEAR_AUDIT_LOGS',
        tableName: 'audit_logs',
        recordId: null,
        oldValues: null,
        newValues: { deletedCount },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return { deletedCount };
  });
};

export const auditLogsService = {
  recordAuditLog,
  listAuditLogs,
  getAuditLogById,
  deleteAuditLogById,
  deleteAllAuditLogs,
};

export default auditLogsService;
