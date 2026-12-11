import path from 'node:path';
import cors from 'cors';
import express from 'express';
import type { Request, Response } from 'express';
import helmet from 'helmet';
import { checkDBHealth } from './config/db.config';
import env from './config/env.config';
import errorHandler from './middlewares/error-handler';
import notFound from './middlewares/not-found';
import { apiRateLimiter } from './middlewares/rate-limiter';

// Feature Routes
import auditLogsRoutes from './modules/audit-logs/audit-logs.route';
import authRoutes from './modules/auth/auth.route';
import categoriesRoutes from './modules/categories/categories.route';
import customersRoutes from './modules/customers/customers.route';
import paymentsRoutes from './modules/payments/payments.route';
import productsRoutes from './modules/products/products.route';
import promotionsRoutes from './modules/promotions/promotions.route';
import purchasesRoutes from './modules/purchases/purchases.route';
import reportsRoutes from './modules/reports/reports.route';
import salesRoutes from './modules/sales/sales.route';
import settingsRoutes from './modules/settings/settings.route';
import suppliersRoutes from './modules/suppliers/suppliers.route';
import usersRoutes from './modules/users/users.route';

export const app = express();

// Trust first proxy (for accurate client IP & rate limiting behind reverse proxies)
app.set('trust proxy', 1);

// Core Security & Parsing Middlewares
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);
app.use(
  cors({
    origin: env.cors.origin,
    credentials: env.cors.origin !== '*',
  }),
);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Static Uploaded Assets
app.use('/uploads', express.static(path.resolve(process.cwd(), env.upload.dir)));

// Health Check Endpoint (registered before rate limiter so health probes never hit 429)
app.get('/api/health', async (_req: Request, res: Response): Promise<void> => {
  const dbHealth = await checkDBHealth();
  const payload = {
    status: dbHealth.ok ? 'ok' : 'degraded',
    database: dbHealth.ok ? 'up' : 'down',
    dbLatencyMs: dbHealth.latencyMs,
    uptimeSeconds: Math.floor(process.uptime()),
    environment: env.nodeEnv,
    timestamp: new Date().toISOString(),
  };

  if (!dbHealth.ok) {
    res.status(503).json({
      success: false,
      message: 'Retail POS API database connection unavailable',
      data: payload,
    });
    return;
  }

  res.status(200).json({
    success: true,
    message: 'Retail POS API is running',
    data: payload,
  });
});

// Global API Rate Limiter
app.use('/api', apiRateLimiter);

// Register Feature Endpoints
app.use('/api/auth', authRoutes);
app.use('/api', auditLogsRoutes);
app.use('/api', settingsRoutes);
app.use('/api', usersRoutes);
app.use('/api', categoriesRoutes);
app.use('/api', suppliersRoutes);
app.use('/api', customersRoutes);
app.use('/api', paymentsRoutes);
app.use('/api', promotionsRoutes);
app.use('/api', productsRoutes);
app.use('/api', purchasesRoutes);
app.use('/api', salesRoutes);
app.use('/api', reportsRoutes);

// 404 & Global Error Handlers
app.use(notFound);
app.use(errorHandler);

export default app;
