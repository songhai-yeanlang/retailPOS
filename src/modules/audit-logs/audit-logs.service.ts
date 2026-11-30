import type { PoolConnection } from 'mysql2/promise';
import type { PaginationMeta } from '../../types/api.types';
import type { SortOrder } from '../../types/common.types';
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

export const deleteAuditLogById = async (id: number): Promise<void> => {
  const deletedRows = await auditLogsModel.deleteAuditLogById(id);
  if (deletedRows === 0) {
    throw ApiError.notFound('Audit log not found');
  }
};

export const deleteAllAuditLogs = async (): Promise<DeleteAllAuditLogsResult> => {
  const deletedCount = await auditLogsModel.deleteAllAuditLogs();
  return { deletedCount };
};

export const auditLogsService = {
  recordAuditLog,
  listAuditLogs,
  getAuditLogById,
  deleteAuditLogById,
  deleteAllAuditLogs,
};

export default auditLogsService;
