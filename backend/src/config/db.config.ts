import mysql from 'mysql2/promise';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import env from './env.config';
import logger from '../utils/logger.util';
import { isDeadlockError } from '../utils/sql.util';

const DEFAULT_DEADLOCK_RETRIES = 2;
const DEADLOCK_BASE_DELAY_MS = 25;

export interface TransactionOptions {
  maxDeadlockRetries?: number;
}

export const pool: Pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.name,
  charset: 'utf8mb4',
  timezone: env.db.timezone,
  waitForConnections: true,
  connectionLimit: env.db.connectionLimit,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
});

// Synchronize MySQL session @@time_zone with mysql2 pool timezone on every new physical connection
pool.on('connection', (connection) => {
  void connection.query('SET time_zone = ?', [env.db.sqlTimezone]);
});

export type DbExecutor = Pool | PoolConnection;

export const getExecutor = (connection: PoolConnection | null = null): DbExecutor => {
  return connection ?? pool;
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const withTransaction = async <T>(
  callback: (connection: PoolConnection) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> => {
  const maxRetries = Math.max(0, options.maxDeadlockRetries ?? DEFAULT_DEADLOCK_RETRIES);

  for (let attempt = 0; ; attempt++) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error: unknown) {
      try {
        await connection.rollback();
      } catch (rollbackError: unknown) {
        logger.warn('Failed to rollback MySQL transaction cleanly', rollbackError);
      }

      if (isDeadlockError(error) && attempt < maxRetries) {
        const delayMs = DEADLOCK_BASE_DELAY_MS * Math.pow(3, attempt) + Math.floor(Math.random() * 20);
        logger.warn(`MySQL deadlock detected (attempt ${attempt + 1}/${maxRetries + 1}); retrying in ${delayMs}ms`);
        await sleep(delayMs);
        continue;
      }

      throw error;
    } finally {
      connection.release();
    }
  }
};

export const connectDB = async (): Promise<void> => {
  const connection = await pool.getConnection();
  try {
    await connection.ping();
    logger.info(
      `MySQL connected to "${env.db.name}" at ${env.db.host}:${env.db.port} (timezone: ${env.db.sqlTimezone})`,
    );
  } finally {
    connection.release();
  }
};

export interface DatabaseHealthStatus {
  ok: boolean;
  latencyMs: number;
}

export const checkDBHealth = async (): Promise<DatabaseHealthStatus> => {
  const startedAt = Date.now();
  let connection: PoolConnection | null = null;

  try {
    connection = await pool.getConnection();
    await connection.ping();
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error: unknown) {
    logger.warn('Database health check failed', error);
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    connection?.release();
  }
};

export const closeDB = async (): Promise<void> => {
  await pool.end();
  logger.info('MySQL connection pool closed');
};

export type { Pool, PoolConnection, ResultSetHeader, RowDataPacket };

export default pool;
