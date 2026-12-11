import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { getExecutor } from '../../config/db.config';
import type { SortOrder } from '../../types/common.types';
import { escapeLikePattern } from '../../utils/sql.util';

export type PromotionDiscountType = 'percent' | 'fixed';
export type PromotionSortField = 'id' | 'code' | 'name' | 'discountValue' | 'usedCount' | 'expiresAt' | 'createdAt';

interface PromotionRow extends RowDataPacket {
  id: number;
  code: string;
  name: string;
  discount_type: PromotionDiscountType;
  discount_value: string | number;
  min_subtotal: string | number;
  max_discount: string | number | null;
  usage_limit: number | null;
  used_count: number;
  starts_at: Date | null;
  expires_at: Date | null;
  is_active: number;
  is_started?: number;
  is_unexpired?: number;
  created_by: number | null;
  created_at: Date;
  updated_at: Date;
  u_id?: number | null;
  u_full_name?: string | null;
  u_username?: string | null;
}

interface CountRow extends RowDataPacket {
  total: number;
}

export interface PromotionCreatorSummary {
  id: number;
  fullName: string;
  username: string;
}

export interface PromotionRecord {
  id: number;
  code: string;
  name: string;
  discountType: PromotionDiscountType;
  discountValue: number;
  minSubtotal: number;
  maxDiscount: number | null;
  usageLimit: number | null;
  usedCount: number;
  startsAt: Date | null;
  expiresAt: Date | null;
  isActive: boolean;
  isStarted: boolean;
  isUnexpired: boolean;
  createdBy: number | null;
  creator: PromotionCreatorSummary | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FindPromotionsFilters {
  page: number;
  limit: number;
  discountType?: PromotionDiscountType;
  isActive?: boolean;
  search?: string;
  sortBy: PromotionSortField;
  sortOrder: SortOrder;
}

export interface FindPromotionsResult {
  items: PromotionRecord[];
  total: number;
}

export interface CreatePromotionFields {
  code: string;
  name: string;
  discountType: PromotionDiscountType;
  discountValue: number;
  minSubtotal: number;
  maxDiscount: number | null;
  usageLimit: number | null;
  startsAt: Date | string | null;
  expiresAt: Date | string | null;
  isActive: boolean;
  createdBy: number;
}

export interface UpdatePromotionFields {
  code?: string;
  name?: string;
  discountType?: PromotionDiscountType;
  discountValue?: number;
  minSubtotal?: number;
  maxDiscount?: number | null;
  usageLimit?: number | null;
  startsAt?: Date | string | null;
  expiresAt?: Date | string | null;
  isActive?: boolean;
}

const PROMOTION_SELECT_COLUMNS = `
  pr.id,
  pr.code,
  pr.name,
  pr.discount_type,
  pr.discount_value,
  pr.min_subtotal,
  pr.max_discount,
  pr.usage_limit,
  pr.used_count,
  pr.starts_at,
  pr.expires_at,
  pr.is_active,
  (pr.starts_at IS NULL OR pr.starts_at <= NOW()) AS is_started,
  (pr.expires_at IS NULL OR pr.expires_at > NOW()) AS is_unexpired,
  pr.created_by,
  pr.created_at,
  pr.updated_at,
  u.id AS u_id,
  u.full_name AS u_full_name,
  u.username AS u_username
`;

const PROMOTION_LOCK_COLUMNS = `
  id,
  code,
  name,
  discount_type,
  discount_value,
  min_subtotal,
  max_discount,
  usage_limit,
  used_count,
  starts_at,
  expires_at,
  is_active,
  (starts_at IS NULL OR starts_at <= NOW()) AS is_started,
  (expires_at IS NULL OR expires_at > NOW()) AS is_unexpired,
  created_by,
  created_at,
  updated_at
`;

const SORT_COLUMN_MAP: Record<PromotionSortField, string> = {
  id: 'pr.id',
  code: 'pr.code',
  name: 'pr.name',
  discountValue: 'pr.discount_value',
  usedCount: 'pr.used_count',
  expiresAt: 'pr.expires_at',
  createdAt: 'pr.created_at',
};

const mapPromotionRow = (row: PromotionRow): PromotionRecord => ({
  id: Number(row.id),
  code: row.code,
  name: row.name,
  discountType: row.discount_type,
  discountValue: Number(row.discount_value),
  minSubtotal: Number(row.min_subtotal),
  maxDiscount: row.max_discount !== null ? Number(row.max_discount) : null,
  usageLimit: row.usage_limit !== null ? Number(row.usage_limit) : null,
  usedCount: Number(row.used_count ?? 0),
  startsAt: row.starts_at,
  expiresAt: row.expires_at,
  isActive: Boolean(row.is_active),
  isStarted: row.is_started !== undefined ? Boolean(row.is_started) : true,
  isUnexpired: row.is_unexpired !== undefined ? Boolean(row.is_unexpired) : true,
  createdBy: row.created_by !== null ? Number(row.created_by) : null,
  creator:
    row.u_id !== undefined && row.u_id !== null
      ? {
          id: Number(row.u_id),
          fullName: row.u_full_name ?? '',
          username: row.u_username ?? '',
        }
      : null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const findPromotions = async (
  filters: FindPromotionsFilters,
  connection: PoolConnection | null = null,
): Promise<FindPromotionsResult> => {
  const db = getExecutor(connection);
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters.discountType !== undefined) {
    conditions.push('pr.discount_type = ?');
    params.push(filters.discountType);
  }

  if (filters.isActive !== undefined) {
    conditions.push('pr.is_active = ?');
    params.push(filters.isActive ? 1 : 0);
  }

  if (filters.search) {
    const likeTerm = `%${escapeLikePattern(filters.search)}%`;
    conditions.push(`(pr.code LIKE ? ESCAPE '!' OR pr.name LIKE ? ESCAPE '!')`);
    params.push(likeTerm, likeTerm);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortColumn = SORT_COLUMN_MAP[filters.sortBy] ?? 'pr.created_at';
  const orderDirection = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';
  const orderByClause =
    sortColumn === 'pr.id' ? `pr.id ${orderDirection}` : `${sortColumn} ${orderDirection}, pr.id ${orderDirection}`;
  const offset = (filters.page - 1) * filters.limit;

  const [countRows] = await db.query<CountRow[]>(
    `SELECT COUNT(*) AS total
     FROM promotions pr
     ${whereClause}`,
    params,
  );

  const total = Number(countRows[0]?.total ?? 0);
  if (total === 0) {
    return { items: [], total: 0 };
  }

  const [rows] = await db.query<PromotionRow[]>(
    `SELECT ${PROMOTION_SELECT_COLUMNS}
     FROM promotions pr
     LEFT JOIN users u ON pr.created_by = u.id
     ${whereClause}
     ORDER BY ${orderByClause}
     LIMIT ? OFFSET ?`,
    [...params, filters.limit, offset],
  );

  return {
    items: rows.map(mapPromotionRow),
    total,
  };
};

export const findPromotionById = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<PromotionRecord | null> => {
  const db = getExecutor(connection);
  const [rows] = await db.query<PromotionRow[]>(
    `SELECT ${PROMOTION_SELECT_COLUMNS}
     FROM promotions pr
     LEFT JOIN users u ON pr.created_by = u.id
     WHERE pr.id = ?
     LIMIT 1`,
    [id],
  );

  return rows[0] ? mapPromotionRow(rows[0]) : null;
};

export const findPromotionByIdForUpdate = async (
  id: number,
  connection: PoolConnection,
): Promise<PromotionRecord | null> => {
  const [rows] = await connection.query<PromotionRow[]>(
    `SELECT ${PROMOTION_LOCK_COLUMNS}
     FROM promotions
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [id],
  );

  return rows[0] ? mapPromotionRow(rows[0]) : null;
};

export const findPromotionByCode = async (
  code: string,
  excludePromotionId?: number,
  connection: PoolConnection | null = null,
): Promise<PromotionRecord | null> => {
  const db = getExecutor(connection);
  if (excludePromotionId !== undefined) {
    const [rows] = await db.query<PromotionRow[]>(
      `SELECT ${PROMOTION_LOCK_COLUMNS}
       FROM promotions
       WHERE code = ? AND id <> ?
       LIMIT 1`,
      [code, excludePromotionId],
    );
    return rows[0] ? mapPromotionRow(rows[0]) : null;
  }

  const [rows] = await db.query<PromotionRow[]>(
    `SELECT ${PROMOTION_SELECT_COLUMNS}
     FROM promotions pr
     LEFT JOIN users u ON pr.created_by = u.id
     WHERE pr.code = ?
     LIMIT 1`,
    [code],
  );

  return rows[0] ? mapPromotionRow(rows[0]) : null;
};

export const findPromotionByCodeForUpdate = async (
  code: string,
  connection: PoolConnection,
): Promise<PromotionRecord | null> => {
  const [rows] = await connection.query<PromotionRow[]>(
    `SELECT ${PROMOTION_LOCK_COLUMNS}
     FROM promotions
     WHERE code = ?
     LIMIT 1
     FOR UPDATE`,
    [code],
  );

  return rows[0] ? mapPromotionRow(rows[0]) : null;
};

export const createPromotion = async (
  fields: CreatePromotionFields,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO promotions
      (code, name, discount_type, discount_value, min_subtotal, max_discount, usage_limit, starts_at, expires_at, is_active, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fields.code,
      fields.name,
      fields.discountType,
      fields.discountValue,
      fields.minSubtotal,
      fields.maxDiscount,
      fields.usageLimit,
      fields.startsAt,
      fields.expiresAt,
      fields.isActive ? 1 : 0,
      fields.createdBy,
    ],
  );

  return Number(result.insertId);
};

export const updatePromotionById = async (
  id: number,
  fields: UpdatePromotionFields,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const updates: string[] = [];
  const params: Array<string | number | Date | null> = [];

  if (fields.code !== undefined) {
    updates.push('code = ?');
    params.push(fields.code);
  }
  if (fields.name !== undefined) {
    updates.push('name = ?');
    params.push(fields.name);
  }
  if (fields.discountType !== undefined) {
    updates.push('discount_type = ?');
    params.push(fields.discountType);
  }
  if (fields.discountValue !== undefined) {
    updates.push('discount_value = ?');
    params.push(fields.discountValue);
  }
  if (fields.minSubtotal !== undefined) {
    updates.push('min_subtotal = ?');
    params.push(fields.minSubtotal);
  }
  if (fields.maxDiscount !== undefined) {
    updates.push('max_discount = ?');
    params.push(fields.maxDiscount);
  }
  if (fields.usageLimit !== undefined) {
    updates.push('usage_limit = ?');
    params.push(fields.usageLimit);
  }
  if (fields.startsAt !== undefined) {
    updates.push('starts_at = ?');
    params.push(fields.startsAt);
  }
  if (fields.expiresAt !== undefined) {
    updates.push('expires_at = ?');
    params.push(fields.expiresAt);
  }
  if (fields.isActive !== undefined) {
    updates.push('is_active = ?');
    params.push(fields.isActive ? 1 : 0);
  }

  if (updates.length === 0) {
    return 0;
  }

  params.push(id);

  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE promotions
     SET ${updates.join(', ')}
     WHERE id = ?`,
    params,
  );

  return result.affectedRows;
};

export const updatePromotionStatusById = async (
  id: number,
  isActive: boolean,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE promotions
     SET is_active = ?
     WHERE id = ?`,
    [isActive ? 1 : 0, id],
  );

  return result.affectedRows;
};

export const incrementPromotionUsedCount = async (
  id: number,
  connection: PoolConnection,
): Promise<number> => {
  const [result] = await connection.execute<ResultSetHeader>(
    `UPDATE promotions
     SET used_count = used_count + 1
     WHERE id = ?`,
    [id],
  );

  return result.affectedRows;
};

export const decrementPromotionUsedCount = async (
  id: number,
  connection: PoolConnection,
): Promise<number> => {
  const [result] = await connection.execute<ResultSetHeader>(
    `UPDATE promotions
     SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END
     WHERE id = ?`,
    [id],
  );

  return result.affectedRows;
};

export const hasPromotionReferencedSales = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<boolean> => {
  const db = getExecutor(connection);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id
     FROM sales
     WHERE promotion_id = ?
     LIMIT 1`,
    [id],
  );
  return rows.length > 0;
};

export const deletePromotionById = async (
  id: number,
  connection: PoolConnection | null = null,
): Promise<number> => {
  const db = getExecutor(connection);
  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM promotions WHERE id = ?',
    [id],
  );

  return result.affectedRows;
};

export const promotionsModel = {
  findPromotions,
  findPromotionById,
  findPromotionByIdForUpdate,
  findPromotionByCode,
  findPromotionByCodeForUpdate,
  createPromotion,
  updatePromotionById,
  updatePromotionStatusById,
  incrementPromotionUsedCount,
  decrementPromotionUsedCount,
  hasPromotionReferencedSales,
  deletePromotionById,
};

export default promotionsModel;
