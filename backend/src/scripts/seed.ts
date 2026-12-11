import bcrypt from 'bcryptjs';
import { closeDB, connectDB, withTransaction } from '../config/db.config';
import type { RowDataPacket } from '../config/db.config';
import env from '../config/env.config';
import logger from '../utils/logger.util';

const BCRYPT_SALT_ROUNDS = 10;
const MIN_SEED_PASSWORD_LENGTH = 8;
const DEFAULT_DEV_OWNER_PASSWORD = 'Admin@123456';
const USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,50}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DEFAULT_PAYMENT_METHODS: ReadonlyArray<{
  name: string;
  type: 'cash' | 'qr' | 'card' | 'other';
}> = [{ name: 'Cash', type: 'cash' }];

const DEFAULT_CATEGORIES: ReadonlyArray<{
  name: string;
  description: string;
}> = [{ name: 'General', description: 'Default product category' }];

interface SettingsIdRow extends RowDataPacket {
  id: number;
}

interface OwnerLookupRow extends RowDataPacket {
  id: number;
  username: string;
}

interface UserConflictRow extends RowDataPacket {
  id: number;
  username: string;
  email: string | null;
}

interface IdRow extends RowDataPacket {
  id: number;
}

export interface SeedOptions {
  sourceEnv?: NodeJS.ProcessEnv;
  isProduction?: boolean;
}

export interface SeedConfig {
  ownerFullName: string;
  ownerUsername: string;
  ownerEmail: string;
  ownerPassword: string | null;
  usingDefaultPassword: boolean;
  shopName: string;
  shopPhone: string | null;
  shopAddress: string | null;
  exchangeRate: number;
  receiptFooter: string;
}

export interface SeedResult {
  settings: 'created' | 'skipped';
  owner: {
    status: 'created' | 'skipped';
    username: string;
    usingDefaultPassword: boolean;
  };
  paymentMethods: {
    created: string[];
    skipped: string[];
  };
  categories: {
    created: string[];
    skipped: string[];
  };
}

const getTrimmedEnv = (source: NodeJS.ProcessEnv, key: string): string | undefined => {
  const value = source[key]?.trim();
  return value && value.length > 0 ? value : undefined;
};

export const resolveSeedConfig = (options: SeedOptions = {}): SeedConfig => {
  const source = options.sourceEnv ?? process.env;
  const isProduction = options.isProduction ?? env.isProduction;

  const ownerFullName = getTrimmedEnv(source, 'SEED_OWNER_FULL_NAME') ?? 'Store Owner';
  if (ownerFullName.length > 100) {
    throw new Error('SEED_OWNER_FULL_NAME must not exceed 100 characters');
  }

  const ownerUsername = (getTrimmedEnv(source, 'SEED_OWNER_USERNAME') ?? 'admin').toLowerCase();
  if (!USERNAME_REGEX.test(ownerUsername)) {
    throw new Error(
      'SEED_OWNER_USERNAME must be 3-50 characters and contain only letters, numbers, dots, underscores, or hyphens',
    );
  }

  const ownerEmail = (getTrimmedEnv(source, 'SEED_OWNER_EMAIL') ?? 'admin@retailpos.com').toLowerCase();
  if (ownerEmail.length > 100 || !EMAIL_REGEX.test(ownerEmail)) {
    throw new Error('SEED_OWNER_EMAIL must be a valid email address not exceeding 100 characters');
  }

  const configuredPassword = getTrimmedEnv(source, 'SEED_OWNER_PASSWORD');
  const ownerPassword = configuredPassword ?? (isProduction ? null : DEFAULT_DEV_OWNER_PASSWORD);
  if (
    ownerPassword !== null &&
    (ownerPassword.length < MIN_SEED_PASSWORD_LENGTH || ownerPassword.length > 100)
  ) {
    throw new Error(
      `SEED_OWNER_PASSWORD must be between ${MIN_SEED_PASSWORD_LENGTH} and 100 characters long`,
    );
  }

  const shopName = getTrimmedEnv(source, 'SEED_SHOP_NAME') ?? 'Retail POS Store';
  if (shopName.length > 150) {
    throw new Error('SEED_SHOP_NAME must not exceed 150 characters');
  }

  const shopPhone = getTrimmedEnv(source, 'SEED_SHOP_PHONE') ?? null;
  if (shopPhone && shopPhone.length > 50) {
    throw new Error('SEED_SHOP_PHONE must not exceed 50 characters');
  }

  const shopAddress = getTrimmedEnv(source, 'SEED_SHOP_ADDRESS') ?? null;

  const rawExchangeRate = getTrimmedEnv(source, 'SEED_EXCHANGE_RATE') ?? '4100.00';
  const exchangeRate = Number(rawExchangeRate);
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    throw new Error(`SEED_EXCHANGE_RATE must be a positive number, received "${rawExchangeRate}"`);
  }

  const receiptFooter =
    getTrimmedEnv(source, 'SEED_RECEIPT_FOOTER') ?? 'Thank you! Please come again.';
  if (receiptFooter.length > 255) {
    throw new Error('SEED_RECEIPT_FOOTER must not exceed 255 characters');
  }

  return {
    ownerFullName,
    ownerUsername,
    ownerEmail,
    ownerPassword,
    usingDefaultPassword: !configuredPassword && ownerPassword !== null,
    shopName,
    shopPhone,
    shopAddress,
    exchangeRate: Math.round(exchangeRate * 100) / 100,
    receiptFooter,
  };
};

export const seedDatabase = async (options: SeedOptions = {}): Promise<SeedResult> => {
  const config = resolveSeedConfig(options);

  return withTransaction(async (connection) => {
    // 1. Singleton Store Settings (id = 1)
    let settingsStatus: 'created' | 'skipped' = 'skipped';
    const [existingSettings] = await connection.execute<SettingsIdRow[]>(
      'SELECT id FROM settings ORDER BY id ASC LIMIT 1 FOR UPDATE',
    );
    if (existingSettings.length === 0) {
      await connection.execute(
        `
          INSERT INTO settings (id, shop_name, phone, address, exchange_rate, receipt_footer)
          VALUES (1, ?, ?, ?, ?, ?)
        `,
        [
          config.shopName,
          config.shopPhone,
          config.shopAddress,
          config.exchangeRate,
          config.receiptFooter,
        ],
      );
      settingsStatus = 'created';
    }

    // 2. Initial Owner Account (idempotent — skips if any owner already exists)
    let ownerResult: SeedResult['owner'];
    const [existingOwners] = await connection.execute<OwnerLookupRow[]>(
      `SELECT id, username FROM users WHERE role = 'owner' ORDER BY id ASC LIMIT 1 FOR UPDATE`,
    );
    const existingOwner = existingOwners[0];

    if (existingOwner) {
      ownerResult = {
        status: 'skipped',
        username: existingOwner.username,
        usingDefaultPassword: false,
      };
    } else {
      const [conflicts] = await connection.execute<UserConflictRow[]>(
        `
          SELECT id, username, email
          FROM users
          WHERE LOWER(username) = ? OR LOWER(email) = ?
          LIMIT 1
          FOR UPDATE
        `,
        [config.ownerUsername, config.ownerEmail],
      );
      const conflict = conflicts[0];
      if (conflict) {
        throw new Error(
          `Cannot seed initial owner because username "${config.ownerUsername}" or email "${config.ownerEmail}" is already used by user #${conflict.id}. Configure SEED_OWNER_USERNAME / SEED_OWNER_EMAIL.`,
        );
      }

      if (!config.ownerPassword) {
        throw new Error(
          'SEED_OWNER_PASSWORD must be explicitly configured when seeding an initial owner in production',
        );
      }

      const passwordHash = await bcrypt.hash(config.ownerPassword, BCRYPT_SALT_ROUNDS);
      await connection.execute(
        `
          INSERT INTO users (full_name, username, email, password, role, is_active)
          VALUES (?, ?, ?, ?, 'owner', 1)
        `,
        [config.ownerFullName, config.ownerUsername, config.ownerEmail, passwordHash],
      );

      ownerResult = {
        status: 'created',
        username: config.ownerUsername,
        usingDefaultPassword: config.usingDefaultPassword,
      };
    }

    // 3. Default Payment Methods
    const createdPaymentMethods: string[] = [];
    const skippedPaymentMethods: string[] = [];
    for (const method of DEFAULT_PAYMENT_METHODS) {
      const [existing] = await connection.execute<IdRow[]>(
        'SELECT id FROM payment_methods WHERE name = ? LIMIT 1 FOR UPDATE',
        [method.name],
      );
      if (existing.length === 0) {
        await connection.execute(
          'INSERT INTO payment_methods (name, type, is_active) VALUES (?, ?, 1)',
          [method.name, method.type],
        );
        createdPaymentMethods.push(method.name);
      } else {
        skippedPaymentMethods.push(method.name);
      }
    }

    // 4. Default Product Categories
    const createdCategories: string[] = [];
    const skippedCategories: string[] = [];
    for (const category of DEFAULT_CATEGORIES) {
      const [existing] = await connection.execute<IdRow[]>(
        'SELECT id FROM categories WHERE name = ? LIMIT 1 FOR UPDATE',
        [category.name],
      );
      if (existing.length === 0) {
        await connection.execute(
          'INSERT INTO categories (name, description) VALUES (?, ?)',
          [category.name, category.description],
        );
        createdCategories.push(category.name);
      } else {
        skippedCategories.push(category.name);
      }
    }

    return {
      settings: settingsStatus,
      owner: ownerResult,
      paymentMethods: {
        created: createdPaymentMethods,
        skipped: skippedPaymentMethods,
      },
      categories: {
        created: createdCategories,
        skipped: skippedCategories,
      },
    };
  });
};

const runSeedCli = async (): Promise<void> => {
  try {
    await connectDB();
    const result = await seedDatabase();

    logger.info('Database seed completed', {
      settings: result.settings,
      owner: { status: result.owner.status, username: result.owner.username },
      paymentMethods: result.paymentMethods,
      categories: result.categories,
    });

    if (result.owner.status === 'created' && result.owner.usingDefaultPassword) {
      logger.warn(
        `Initial owner "${result.owner.username}" was created with the default development password. Change it immediately after first login.`,
      );
    }
  } catch (error: unknown) {
    logger.error('Database seed failed', error);
    process.exitCode = 1;
  } finally {
    try {
      await closeDB();
    } catch (closeError: unknown) {
      logger.error('Failed to close MySQL pool after seed', closeError);
      process.exitCode = 1;
    }
  }
};

if (require.main === module) {
  void runSeedCli();
}

export default seedDatabase;
