import type { Server } from 'node:http';
import app from './app';
import { closeDB, connectDB } from './config/db.config';
import env from './config/env.config';
import logger from './utils/logger.util';
import { verifyMailer } from './utils/mailer.util';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let server: Server | null = null;
let isShuttingDown = false;

export const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  logger.info(`Received ${signal}. Shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing process exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  if (server) {
    server.closeIdleConnections?.();
    await new Promise<void>((resolve) => {
      server?.close(() => resolve());
    });
  }

  try {
    await closeDB();
  } catch (error: unknown) {
    logger.error('Error closing MySQL pool during shutdown', error);
  } finally {
    clearTimeout(forceExitTimer);
  }

  process.exit(exitCode);
};

export const startServer = async (): Promise<void> => {
  try {
    if (env.jwt.isRefreshSecretDerived) {
      logger.warn('JWT_REFRESH_SECRET is not set or matches JWT_SECRET; using a derived development secret. Set a distinct JWT_REFRESH_SECRET in .env.');
    }
    if (env.jwt.isWeakSecret) {
      logger.warn('JWT_SECRET is shorter than 32 characters; use a stronger random secret before production.');
    }

    await connectDB();
    await verifyMailer();

    server = app.listen(env.port, () => {
      logger.info(`Server is running at http://localhost:${env.port} (${env.nodeEnv})`);
    });

    process.once('SIGINT', () => {
      void shutdown('SIGINT', 0);
    });
    process.once('SIGTERM', () => {
      void shutdown('SIGTERM', 0);
    });
    process.once('unhandledRejection', (reason: unknown) => {
      logger.error('Unhandled promise rejection', reason);
      void shutdown('unhandledRejection', 1);
    });
    process.once('uncaughtException', (error: Error) => {
      logger.error('Uncaught exception', error);
      void shutdown('uncaughtException', 1);
    });
  } catch (error: unknown) {
    logger.error('Failed to start server', error);
    process.exit(1);
  }
};

if (env.nodeEnv !== 'test') {
  void startServer();
}

export default startServer;
