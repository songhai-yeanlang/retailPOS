import type { PoolConnection } from 'mysql2/promise';
import { withTransaction } from '../../config/db.config';
import type { RequestMetadata } from '../../types/common.types';
import ApiError from '../../utils/api-error';
import { isDuplicateEntryError, normalizeNullableText } from '../../utils/sql.util';
import auditLogsService from '../audit-logs/audit-logs.service';
import settingsModel from './settings.model';
import type { SettingsRecord, UpdateSettingsFields } from './settings.model';

export const DEFAULT_EXCHANGE_RATE = 4100;
const DEFAULT_RECEIPT_FOOTER = 'Thank you! Please come again.';

export interface UpdateSettingsInput {
  shopName?: string;
  phone?: string | null;
  address?: string | null;
  exchangeRate?: number;
  receiptFooter?: string | null;
}

export interface UpdateExchangeRateInput {
  exchangeRate: number;
}

const toAuditSnapshot = (settings: SettingsRecord): Record<string, unknown> => ({
  shopName: settings.shopName,
  phone: settings.phone,
  address: settings.address,
  exchangeRate: settings.exchangeRate,
  receiptFooter: settings.receiptFooter,
});

export const getEffectiveExchangeRate = async (
  connection: PoolConnection | null = null,
): Promise<number> => {
  const settings = await settingsModel.findSettings(connection);
  return settings?.exchangeRate ?? DEFAULT_EXCHANGE_RATE;
};

export const getSettings = async (): Promise<SettingsRecord> => {
  const settings = await settingsModel.findSettings();
  if (!settings) {
    throw ApiError.notFound('Shop settings have not been configured yet');
  }

  return settings;
};

export const updateSettings = async (
  userId: number,
  input: UpdateSettingsInput,
  meta: RequestMetadata,
): Promise<SettingsRecord> => {
  const normalizedShopName = input.shopName !== undefined ? input.shopName.trim() : undefined;
  const normalizedPhone = normalizeNullableText(input.phone);
  const normalizedAddress = normalizeNullableText(input.address);
  const normalizedReceiptFooter = normalizeNullableText(input.receiptFooter);

  if (normalizedShopName !== undefined && normalizedShopName.length === 0) {
    throw ApiError.badRequest('Shop name cannot be empty');
  }

  return withTransaction(async (connection) => {
    const existing = await settingsModel.findSettingsForUpdate(connection);

    if (!existing) {
      if (!normalizedShopName) {
        throw ApiError.badRequest('Shop name is required when initializing shop settings');
      }

      let newId: number;
      try {
        newId = await settingsModel.createSettings(
          {
            shopName: normalizedShopName,
            phone: normalizedPhone ?? null,
            address: normalizedAddress ?? null,
            exchangeRate: input.exchangeRate ?? DEFAULT_EXCHANGE_RATE,
            receiptFooter:
              normalizedReceiptFooter !== undefined
                ? normalizedReceiptFooter
                : DEFAULT_RECEIPT_FOOTER,
          },
          connection,
        );
      } catch (error: unknown) {
        if (isDuplicateEntryError(error)) {
          throw ApiError.conflict('Shop settings were already initialized concurrently. Please retry.');
        }
        throw error;
      }

      const created = await settingsModel.findSettingsById(newId, connection);
      if (!created) {
        throw ApiError.internal('Failed to retrieve created shop settings');
      }

      await auditLogsService.recordAuditLog(
        {
          userId,
          action: 'CREATE_SETTINGS',
          tableName: 'settings',
          recordId: created.id,
          oldValues: null,
          newValues: toAuditSnapshot(created),
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        connection,
      );

      return created;
    }

    const fieldsToUpdate: UpdateSettingsFields = {};

    if (normalizedShopName !== undefined && normalizedShopName !== existing.shopName) {
      fieldsToUpdate.shopName = normalizedShopName;
    }
    if (normalizedPhone !== undefined && normalizedPhone !== existing.phone) {
      fieldsToUpdate.phone = normalizedPhone;
    }
    if (normalizedAddress !== undefined && normalizedAddress !== existing.address) {
      fieldsToUpdate.address = normalizedAddress;
    }
    if (input.exchangeRate !== undefined && input.exchangeRate !== existing.exchangeRate) {
      fieldsToUpdate.exchangeRate = input.exchangeRate;
    }
    if (normalizedReceiptFooter !== undefined && normalizedReceiptFooter !== existing.receiptFooter) {
      fieldsToUpdate.receiptFooter = normalizedReceiptFooter;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      return existing;
    }

    await settingsModel.updateSettingsById(existing.id, fieldsToUpdate, connection);

    const updated = await settingsModel.findSettingsById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated shop settings');
    }

    await auditLogsService.recordAuditLog(
      {
        userId,
        action: 'UPDATE_SETTINGS',
        tableName: 'settings',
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

export const updateExchangeRate = async (
  userId: number,
  input: UpdateExchangeRateInput,
  meta: RequestMetadata,
): Promise<SettingsRecord> => {
  return withTransaction(async (connection) => {
    const existing = await settingsModel.findSettingsForUpdate(connection);
    if (!existing) {
      throw ApiError.notFound('Shop settings have not been configured yet');
    }

    if (existing.exchangeRate === input.exchangeRate) {
      return existing;
    }

    await settingsModel.updateExchangeRateById(existing.id, input.exchangeRate, connection);

    const updated = await settingsModel.findSettingsById(existing.id, connection);
    if (!updated) {
      throw ApiError.internal('Failed to retrieve updated shop settings');
    }

    await auditLogsService.recordAuditLog(
      {
        userId,
        action: 'UPDATE_EXCHANGE_RATE',
        tableName: 'settings',
        recordId: updated.id,
        oldValues: { exchangeRate: existing.exchangeRate },
        newValues: { exchangeRate: updated.exchangeRate },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      connection,
    );

    return updated;
  });
};

export const settingsService = {
  getEffectiveExchangeRate,
  getSettings,
  updateSettings,
  updateExchangeRate,
};

export default settingsService;
