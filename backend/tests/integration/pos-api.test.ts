import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import dotenv from 'dotenv';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';

// Load local .env for DB credentials, then isolate test execution into a dedicated temporary DB.
dotenv.config();

const TEST_DB_NAME = `retail_pos_test_${process.pid}_${Date.now()}`;
const DB_HOST = process.env.DB_HOST?.trim() || 'localhost';
const DB_PORT = Number(process.env.DB_PORT?.trim() || '3306');
const DB_USER = process.env.DB_USER?.trim() || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD ?? '';

process.env.NODE_ENV = 'test';
process.env.DB_NAME = TEST_DB_NAME;
process.env.API_RATE_LIMIT = '10000';
if (!process.env.JWT_SECRET?.trim()) {
  process.env.JWT_SECRET = 'test_access_secret_key_for_automated_suite_32chars';
}
if (!process.env.JWT_REFRESH_SECRET?.trim() || process.env.JWT_REFRESH_SECRET === process.env.JWT_SECRET) {
  process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_for_automated_suite_32chars';
}

interface ApiEnvelope<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
}

interface CountRow extends RowDataPacket {
  cnt: number;
}

interface TzRow extends RowDataPacket {
  tz: string;
}

interface AuditLogRow extends RowDataPacket {
  action: string;
  new_values: string | Record<string, unknown> | null;
}

let server: Server | null = null;
let baseUrl = '';
let closeDBFn: (() => Promise<void>) | null = null;
let poolRef: typeof import('../../src/config/db.config').pool | null = null;
let withTransactionFn: typeof import('../../src/config/db.config').withTransaction | null = null;
let envRef: typeof import('../../src/config/env.config').env | null = null;
let seedDatabaseFn: typeof import('../../src/scripts/seed').seedDatabase | null = null;
let releasePromoCodeInTxFn: typeof import('../../src/modules/promotions/promotions.service').releasePromoCodeInTx | null = null;

const apiRequest = async <T = unknown>(
  endpoint: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    token?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; body: ApiEnvelope<T> }> => {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const body = (await response.json()) as ApiEnvelope<T>;
  return { status: response.status, body };
};

const loginAs = async (username: string, password: string): Promise<{ accessToken: string; refreshToken: string; userId: number }> => {
  const res = await apiRequest<{
    accessToken: string;
    refreshToken: string;
    user: { id: number };
  }>('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(res.status, 200, `Expected login 200 for ${username}, got ${res.status}: ${res.body.message}`);
  assert.ok(res.body.data?.accessToken && res.body.data?.refreshToken);
  return {
    accessToken: res.body.data.accessToken,
    refreshToken: res.body.data.refreshToken,
    userId: res.body.data.user.id,
  };
};

describe('Retail POS Backend — Live MySQL & HTTP Integration Suite', () => {
  before(async () => {
    const adminConn = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      multipleStatements: true,
    });

    try {
      const schemaPath = path.resolve(__dirname, '..', '..', 'src', 'database', 'db.sql');
      const rawSchema = fs.readFileSync(schemaPath, 'utf8');
      const isolatedSchema = rawSchema.replace(/\bretail_pos_db\b/g, TEST_DB_NAME);
      await adminConn.query(isolatedSchema);
    } finally {
      await adminConn.end();
    }

    const [dbModule, envModule, seedModule, promotionsModule, appModule] = await Promise.all([
      import('../../src/config/db.config.js'),
      import('../../src/config/env.config.js'),
      import('../../src/scripts/seed.js'),
      import('../../src/modules/promotions/promotions.service.js'),
      import('../../src/app.js'),
    ]);

    poolRef = dbModule.pool;
    closeDBFn = dbModule.closeDB;
    withTransactionFn = dbModule.withTransaction;
    envRef = envModule.env;
    seedDatabaseFn = seedModule.seedDatabase;
    releasePromoCodeInTxFn = promotionsModule.releasePromoCodeInTx;

    const listeningServer = appModule.app.listen(0);
    server = listeningServer;
    await new Promise<void>((resolve) => {
      listeningServer.once('listening', () => resolve());
    });
    const addr = listeningServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      server.closeIdleConnections?.();
      await new Promise<void>((resolve) => {
        server?.close(() => resolve());
      });
      server = null;
    }

    if (closeDBFn) {
      await closeDBFn();
      closeDBFn = null;
    }

    const adminConn = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
    });
    try {
      await adminConn.query(`DROP DATABASE IF EXISTS \`${TEST_DB_NAME}\``);
    } finally {
      await adminConn.end();
    }
  });

  it('1. Health endpoint reports DB up & MySQL session timezone matches DB_TIMEZONE', async () => {
    assert.ok(poolRef && envRef);

    const healthRes = await apiRequest<{
      status: string;
      database: string;
      dbLatencyMs: number;
      uptimeSeconds: number;
    }>('/api/health');

    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.success, true);
    assert.equal(healthRes.body.data?.status, 'ok');
    assert.equal(healthRes.body.data?.database, 'up');
    assert.equal(typeof healthRes.body.data?.uptimeSeconds, 'number');

    const [tzRows] = await poolRef.query<TzRow[]>('SELECT @@session.time_zone AS tz');
    assert.equal(tzRows[0]?.tz, envRef.db.sqlTimezone);
  });

  it('2. Seed script enforces production password guard and is strictly idempotent across re-runs', async () => {
    assert.ok(seedDatabaseFn && poolRef);

    // Production without SEED_OWNER_PASSWORD must fail on an empty database
    await assert.rejects(
      () => seedDatabaseFn!({ isProduction: true, sourceEnv: {} }),
      /SEED_OWNER_PASSWORD must be explicitly configured/i,
    );

    // First seed populates settings, owner, Cash payment method, and General category
    const firstRun = await seedDatabaseFn({
      isProduction: false,
      sourceEnv: {
        SEED_OWNER_USERNAME: 'owner_seed',
        SEED_OWNER_EMAIL: 'owner@retailpos.com',
        SEED_OWNER_PASSWORD: 'OwnerPassword!123',
        SEED_SHOP_NAME: 'Test Retail Mart',
        SEED_EXCHANGE_RATE: '4100',
      },
    });
    assert.equal(firstRun.settings, 'created');
    assert.equal(firstRun.owner.status, 'created');
    assert.equal(firstRun.owner.username, 'owner_seed');
    assert.deepEqual(firstRun.paymentMethods.created, ['Cash']);
    assert.deepEqual(firstRun.categories.created, ['General']);

    // Second seed (even in production without SEED_OWNER_PASSWORD) skips everything cleanly
    const secondRun = await seedDatabaseFn({ isProduction: true, sourceEnv: {} });
    assert.equal(secondRun.settings, 'skipped');
    assert.equal(secondRun.owner.status, 'skipped');
    assert.deepEqual(secondRun.paymentMethods.created, []);
    assert.deepEqual(secondRun.paymentMethods.skipped, ['Cash']);
    assert.deepEqual(secondRun.categories.created, []);
    assert.deepEqual(secondRun.categories.skipped, ['General']);

    const [settingsCount] = await poolRef.query<CountRow[]>('SELECT COUNT(*) AS cnt FROM settings');
    const [ownersCount] = await poolRef.query<CountRow[]>(
      `SELECT COUNT(*) AS cnt FROM users WHERE role = 'owner'`,
    );
    assert.equal(settingsCount[0]?.cnt, 1);
    assert.equal(ownersCount[0]?.cnt, 1);
  });

  it('3. Auth lifecycle: login, refresh rotation/reuse block, instant token_version revocation, logout, self-reset guard', async () => {
    // Wrong password & unknown user both return 401
    const badPwd = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { username: 'owner_seed', password: 'WrongPassword!' },
    });
    assert.equal(badPwd.status, 401);

    const unknownUser = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { username: 'nobody_here', password: 'WrongPassword!' },
    });
    assert.equal(unknownUser.status, 401);

    // Valid owner login
    const session1 = await loginAs('owner_seed', 'OwnerPassword!123');

    // Refresh token must NOT be accepted as an access Bearer token
    const refreshAsBearer = await apiRequest('/api/auth/me', { token: session1.refreshToken });
    assert.equal(refreshAsBearer.status, 401);

    // GET & PATCH /api/auth/me succeed with access token
    const meRes = await apiRequest<{ username: string; role: string }>('/api/auth/me', {
      token: session1.accessToken,
    });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data?.username, 'owner_seed');

    const patchMe = await apiRequest<{ fullName: string }>('/api/auth/me', {
      method: 'PATCH',
      token: session1.accessToken,
      body: { fullName: 'Updated Owner Name' },
    });
    assert.equal(patchMe.status, 200);
    assert.equal(patchMe.body.data?.fullName, 'Updated Owner Name');

    // Refresh rotation succeeds once; reusing rotated refresh token fails 401
    const refreshRes = await apiRequest<{ accessToken: string; refreshToken: string }>(
      '/api/auth/refresh',
      {
        method: 'POST',
        body: { refreshToken: session1.refreshToken },
      },
    );
    assert.equal(refreshRes.status, 200);
    const rotatedRefresh = refreshRes.body.data!.refreshToken;
    const rotatedAccess = refreshRes.body.data!.accessToken;

    const reuseRes = await apiRequest('/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: session1.refreshToken },
    });
    assert.equal(reuseRes.status, 401);

    // Owner cannot self-reset password via adminResetPassword
    const selfReset = await apiRequest(`/api/users/${session1.userId}/reset-password`, {
      method: 'PATCH',
      token: rotatedAccess,
      body: { newPassword: 'AnotherPassword!1' },
    });
    assert.equal(selfReset.status, 400);

    // Changing password immediately invalidates old access token via token_version
    const changePwdRes = await apiRequest('/api/auth/change-password', {
      method: 'PUT',
      token: rotatedAccess,
      body: {
        currentPassword: 'OwnerPassword!123',
        newPassword: 'OwnerPassword!456',
      },
    });
    assert.equal(changePwdRes.status, 200);

    const revokedAccessCheck = await apiRequest('/api/auth/me', { token: rotatedAccess });
    assert.equal(revokedAccessCheck.status, 401);

    const revokedRefreshCheck = await apiRequest('/api/auth/refresh', {
      method: 'POST',
      body: { refreshToken: rotatedRefresh },
    });
    assert.equal(revokedRefreshCheck.status, 401);

    // Re-login with new password and test allDevices logout revocation
    const session2 = await loginAs('owner_seed', 'OwnerPassword!456');
    const logoutAllRes = await apiRequest('/api/auth/logout', {
      method: 'POST',
      token: session2.accessToken,
      body: { allDevices: true },
    });
    assert.equal(logoutAllRes.status, 200);

    const afterLogoutMe = await apiRequest('/api/auth/me', { token: session2.accessToken });
    assert.equal(afterLogoutMe.status, 401);
  });

  it('4. RBAC, Owner Promo Codes, Cashier restrictions, Refund/WAC Accounting & Report parity', async () => {
    assert.ok(poolRef);

    const owner = await loginAs('owner_seed', 'OwnerPassword!456');

    // Owner creates manager, cashier1, and cashier2
    const createManager = await apiRequest<{ id: number }>('/api/users', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        fullName: 'Store Manager',
        username: 'manager1',
        email: 'manager1@retailpos.com',
        password: 'ManagerPassword!1',
        role: 'manager',
      },
    });
    assert.equal(createManager.status, 201);

    const createCashier1 = await apiRequest<{ id: number }>('/api/users', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        fullName: 'Cashier One',
        username: 'cashier1',
        email: 'cashier1@retailpos.com',
        password: 'CashierPassword!1',
        role: 'cashier',
      },
    });
    assert.equal(createCashier1.status, 201);

    const createCashier2 = await apiRequest<{ id: number }>('/api/users', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        fullName: 'Cashier Two',
        username: 'cashier2',
        email: 'cashier2@retailpos.com',
        password: 'CashierPassword!2',
        role: 'cashier',
      },
    });
    assert.equal(createCashier2.status, 201);

    const manager = await loginAs('manager1', 'ManagerPassword!1');
    const cashier1 = await loginAs('cashier1', 'CashierPassword!1');
    const cashier2 = await loginAs('cashier2', 'CashierPassword!2');

    // Fetch seeded Cash payment method and General category
    const paymentsRes = await apiRequest<Array<{ id: number; name: string }>>('/api/payments', {
      token: owner.accessToken,
    });
    assert.equal(paymentsRes.status, 200);
    const cashPaymentId = paymentsRes.body.data![0]!.id;

    const categoriesRes = await apiRequest<Array<{ id: number; name: string }>>('/api/categories', {
      token: owner.accessToken,
    });
    assert.equal(categoriesRes.status, 200);
    const generalCategoryId = categoriesRes.body.data![0]!.id;

    // Duplicate category name returns 409 Conflict
    const dupCat = await apiRequest('/api/categories', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'General' },
    });
    assert.equal(dupCat.status, 409);

    // Owner creates supplier, product (cost=4, sell=10, stock=20), and customer
    const supplierRes = await apiRequest<{ id: number }>('/api/suppliers', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'Main Distributor', phone: '012345678' },
    });
    assert.equal(supplierRes.status, 201);
    const supplierId = supplierRes.body.data!.id;

    const productRes = await apiRequest<{ id: number; barcode: string; costPrice: number }>('/api/products', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        categoryId: generalCategoryId,
        barcode: 'POS-BARCODE-001',
        name: 'Premium Coffee',
        costPrice: 4,
        sellPrice: 10,
        stockQty: 20,
        alertQty: 5,
      },
    });
    assert.equal(productRes.status, 201);
    const productId = productRes.body.data!.id;

    const customerRes = await apiRequest<{ id: number }>('/api/customers', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'Loyal Member', phone: '098765432' },
    });
    assert.equal(customerRes.status, 201);
    const customerId = customerRes.body.data!.id;

    // Cashier cannot see costPrice on product endpoints and cannot sort by costPrice
    const cashierProduct = await apiRequest<Record<string, unknown>>(`/api/products/${productId}`, {
      token: cashier1.accessToken,
    });
    assert.equal(cashierProduct.status, 200);
    assert.equal('costPrice' in (cashierProduct.body.data ?? {}), false);

    const cashierSortCost = await apiRequest('/api/products?sortBy=costPrice', {
      token: cashier1.accessToken,
    });
    assert.equal(cashierSortCost.status, 403);

    // Only Owner can create promotions; Manager and Cashier are blocked with 403
    const promoPayload = {
      code: 'SAVE10',
      name: '10% Off Capped at $3',
      discountType: 'percent',
      discountValue: 10,
      minSubtotal: 15,
      maxDiscount: 3,
      usageLimit: 1,
    };
    const mgrPromo = await apiRequest('/api/promotions', {
      method: 'POST',
      token: manager.accessToken,
      body: promoPayload,
    });
    assert.equal(mgrPromo.status, 403);

    const cashierPromo = await apiRequest('/api/promotions', {
      method: 'POST',
      token: cashier1.accessToken,
      body: promoPayload,
    });
    assert.equal(cashierPromo.status, 403);

    const ownerPromo = await apiRequest<{ id: number; code: string }>('/api/promotions', {
      method: 'POST',
      token: owner.accessToken,
      body: promoPayload,
    });
    assert.equal(ownerPromo.status, 201);
    const promoId = ownerPromo.body.data!.id;

    // Cashier validates promo code (capped at $3 on $40 subtotal)
    const validatePromo = await apiRequest<{ discountAmount: number; finalSubtotal: number }>(
      '/api/promotions/validate',
      {
        method: 'POST',
        token: cashier1.accessToken,
        body: { code: 'save10', subtotal: 40 },
      },
    );
    assert.equal(validatePromo.status, 200);
    assert.equal(validatePromo.body.data?.discountAmount, 3);
    assert.equal(validatePromo.body.data?.finalSubtotal, 37);

    // Cashier is blocked (403) from manual discount without promoCode
    const cashierManualDiscount = await apiRequest('/api/sales', {
      method: 'POST',
      token: cashier1.accessToken,
      body: {
        paymentMethodId: cashPaymentId,
        discount: 2,
        paidAmount: 20,
        items: [{ productId, qty: 2 }],
      },
    });
    assert.equal(cashierManualDiscount.status, 403);

    // Combining manual discount and promoCode is rejected (400) even for owner
    const combinedDiscount = await apiRequest('/api/sales', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        paymentMethodId: cashPaymentId,
        discount: 1,
        promoCode: 'SAVE10',
        paidAmount: 40,
        items: [{ productId, qty: 4 }],
      },
    });
    assert.equal(combinedDiscount.status, 400);

    // Cashier completes sale using Owner promoCode SAVE10 (4 x $10 = $40, discount = $3, total = $37)
    const cashierSaleRes = await apiRequest<{
      id: number;
      invoiceNo: string;
      subtotal: number;
      discount: number;
      totalAmount: number;
      promoCode: string | null;
      pointsEarned: number;
      items: Array<Record<string, unknown>>;
    }>('/api/sales', {
      method: 'POST',
      token: cashier1.accessToken,
      body: {
        customerId,
        paymentMethodId: cashPaymentId,
        promoCode: 'SAVE10',
        paidAmount: 40,
        items: [{ productId, qty: 4 }],
      },
    });
    assert.equal(cashierSaleRes.status, 201);
    const sale = cashierSaleRes.body.data!;
    assert.equal(sale.subtotal, 40);
    assert.equal(sale.discount, 3);
    assert.equal(sale.totalAmount, 37);
    assert.equal(sale.promoCode, 'SAVE10');
    assert.equal(sale.pointsEarned, 37);
    assert.equal('costPrice' in (sale.items[0] ?? {}), false);

    // Promo usageLimit (1) blocks a second sale using SAVE10
    const overLimitSale = await apiRequest('/api/sales', {
      method: 'POST',
      token: cashier1.accessToken,
      body: {
        paymentMethodId: cashPaymentId,
        promoCode: 'SAVE10',
        paidAmount: 40,
        items: [{ productId, qty: 2 }],
      },
    });
    assert.equal(overLimitSale.status, 400);

    // Cashier2 cannot view Cashier1's sale by ID or invoiceNo, and listSales is scoped
    const crossCashierById = await apiRequest(`/api/sales/${sale.id}`, {
      token: cashier2.accessToken,
    });
    assert.equal(crossCashierById.status, 403);

    const crossCashierByInv = await apiRequest(`/api/sales/invoice/${sale.invoiceNo}`, {
      token: cashier2.accessToken,
    });
    assert.equal(crossCashierByInv.status, 403);

    const cashier2List = await apiRequest<unknown[]>('/api/sales', {
      token: cashier2.accessToken,
    });
    assert.equal(cashier2List.status, 200);
    assert.equal(cashier2List.body.data?.length, 0);

    // Reports: top-products net revenue & grossProfit match dashboard and sales-summary to the cent
    const [dashboardRes, summaryRes, topProductsRes] = await Promise.all([
      apiRequest<{ sales: { netSales: number; grossProfit: number; cost: number } }>(
        '/api/reports/dashboard',
        { token: owner.accessToken },
      ),
      apiRequest<{ summary: { netSales: number; grossProfit: number; cost: number } }>(
        '/api/reports/sales-summary',
        { token: owner.accessToken },
      ),
      apiRequest<{ items: Array<{ productId: number; revenue: number; cost: number; grossProfit: number }> }>(
        '/api/reports/top-products',
        { token: owner.accessToken },
      ),
    ]);
    assert.equal(dashboardRes.status, 200);
    assert.equal(summaryRes.status, 200);
    assert.equal(topProductsRes.status, 200);

    // Net sales = $40 - $3 = $37; Cost = 4 * $4 = $16; Gross profit = $21
    assert.equal(dashboardRes.body.data?.sales.netSales, 37);
    assert.equal(dashboardRes.body.data?.sales.grossProfit, 21);
    assert.equal(summaryRes.body.data?.summary.netSales, 37);
    assert.equal(summaryRes.body.data?.summary.grossProfit, 21);
    assert.equal(topProductsRes.body.data?.items[0]?.revenue, 37);
    assert.equal(topProductsRes.body.data?.items[0]?.cost, 16);
    assert.equal(topProductsRes.body.data?.items[0]?.grossProfit, 21);

    // Customer spends 20 of their 37 points before refund so refund audits pointsShortfall = 20
    const deductPointsRes = await apiRequest(`/api/customers/${customerId}/points`, {
      method: 'PATCH',
      token: owner.accessToken,
      body: { action: 'deduct', points: 20, reason: 'Redeemed voucher' },
    });
    assert.equal(deductPointsRes.status, 200);

    // Owner refunds sale -> stock restores 16 -> 20, promo usedCount 1 -> 0, pointsShortfall audited
    const refundRes = await apiRequest(`/api/sales/${sale.id}/status`, {
      method: 'PATCH',
      token: owner.accessToken,
      body: { status: 'refunded', reason: 'Customer returned item' },
    });
    assert.equal(refundRes.status, 200);

    const productAfterRefund = await apiRequest<{ stockQty: number; costPrice: number }>(
      `/api/products/${productId}`,
      { token: owner.accessToken },
    );
    assert.equal(productAfterRefund.body.data?.stockQty, 20);

    const promoAfterRefund = await apiRequest<{ usedCount: number }>(`/api/promotions/${promoId}`, {
      token: owner.accessToken,
    });
    assert.equal(promoAfterRefund.body.data?.usedCount, 0);

    // Releasing an already-zero INT UNSIGNED used_count must stay 0 without MySQL ER_DATA_OUT_OF_RANGE
    assert.ok(withTransactionFn && releasePromoCodeInTxFn);
    const releasedAtZero = await withTransactionFn((connection) =>
      releasePromoCodeInTxFn!(promoId, connection),
    );
    assert.equal(releasedAtZero, true);

    const promoAfterZeroRelease = await apiRequest<{ usedCount: number }>(`/api/promotions/${promoId}`, {
      token: owner.accessToken,
    });
    assert.equal(promoAfterZeroRelease.body.data?.usedCount, 0);

    const [auditRows] = await poolRef.query<AuditLogRow[]>(
      `SELECT action, new_values FROM audit_logs WHERE table_name = 'sales' AND record_id = ? ORDER BY id DESC LIMIT 1`,
      [sale.id],
    );
    const refundAuditDetails =
      typeof auditRows[0]?.new_values === 'string'
        ? (JSON.parse(auditRows[0].new_values) as Record<string, unknown>)
        : (auditRows[0]?.new_values ?? {});
    assert.equal(refundAuditDetails.pointsRequested, 37);
    assert.equal(refundAuditDetails.pointsReversed, 17);
    assert.equal(refundAuditDetails.pointsShortfall, 20);
    assert.equal(refundAuditDetails.promoUsageReleased, true);

    // Purchases: duplicate productId rejected 400
    const dupPurchase = await apiRequest('/api/purchases', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        supplierId,
        status: 'received',
        items: [
          { productId, qty: 5, costPrice: 6 },
          { productId, qty: 5, costPrice: 6 },
        ],
      },
    });
    assert.equal(dupPurchase.status, 400);

    // Purchase received computes Weighted-Average Cost: (20 * $4 + 20 * $6) / 40 = $5.00
    const purchaseRes = await apiRequest<{ id: number }>('/api/purchases', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        supplierId,
        status: 'received',
        items: [{ productId, qty: 20, costPrice: 6 }],
      },
    });
    assert.equal(purchaseRes.status, 201);
    const purchaseId = purchaseRes.body.data!.id;

    const productAfterPurchase = await apiRequest<{ stockQty: number; costPrice: number }>(
      `/api/products/${productId}`,
      { token: owner.accessToken },
    );
    assert.equal(productAfterPurchase.body.data?.stockQty, 40);
    assert.equal(productAfterPurchase.body.data?.costPrice, 5);

    // Cancelling received purchase restores stock 40 -> 20 and reverses WAC back to $4.00
    const cancelPurchase = await apiRequest(`/api/purchases/${purchaseId}/status`, {
      method: 'PATCH',
      token: owner.accessToken,
      body: { status: 'cancelled', reason: 'Supplier invoice mistake' },
    });
    assert.equal(cancelPurchase.status, 200);

    const productAfterCancel = await apiRequest<{ stockQty: number; costPrice: number }>(
      `/api/products/${productId}`,
      { token: owner.accessToken },
    );
    assert.equal(productAfterCancel.body.data?.stockQty, 20);
    assert.equal(productAfterCancel.body.data?.costPrice, 4);

    // Receive PO (20 @ $10 -> 40 @ $7), sell 15 units (25 @ $7), then cancel PO -> stock=5, cost restores to $4 (not distorted to -$1 or $1)
    const purchaseBeforeSale = await apiRequest<{ id: number }>('/api/purchases', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        supplierId,
        status: 'received',
        items: [{ productId, qty: 20, costPrice: 10 }],
      },
    });
    assert.equal(purchaseBeforeSale.status, 201);
    const purchaseBeforeSaleId = purchaseBeforeSale.body.data!.id;

    const midSale = await apiRequest<{ id: number }>('/api/sales', {
      method: 'POST',
      token: owner.accessToken,
      body: {
        paymentMethodId: cashPaymentId,
        paidAmount: 200,
        items: [{ productId, qty: 15 }],
      },
    });
    assert.equal(midSale.status, 201);

    const cancelAfterMidSale = await apiRequest(`/api/purchases/${purchaseBeforeSaleId}/status`, {
      method: 'PATCH',
      token: owner.accessToken,
      body: { status: 'cancelled', reason: 'Invoice voided after partial sales' },
    });
    assert.equal(cancelAfterMidSale.status, 200);

    const productAfterMidSaleCancel = await apiRequest<{ stockQty: number; costPrice: number }>(
      `/api/products/${productId}`,
      { token: owner.accessToken },
    );
    assert.equal(productAfterMidSaleCancel.body.data?.stockQty, 5);
    assert.equal(productAfterMidSaleCancel.body.data?.costPrice, 4);
  });

  it('5. Database CHECK constraints and withTransaction automatic deadlock retry', async () => {
    assert.ok(poolRef && withTransactionFn);

    // MySQL 8 CHECK constraint enforces non-negative stock_qty at DB level
    await assert.rejects(
      () =>
        poolRef!.execute(
          `INSERT INTO products (name, cost_price, sell_price, stock_qty) VALUES ('Invalid Negative Stock', 1.00, 2.00, -1)`,
        ),
      (err: unknown) => {
        const mysqlErr = err as { code?: string; errno?: number };
        return mysqlErr.code === 'ER_CHECK_CONSTRAINT_VIOLATED' || mysqlErr.errno === 3819;
      },
    );

    // withTransaction retries ER_LOCK_DEADLOCK automatically and returns callback value
    let attempts = 0;
    const retryResult = await withTransactionFn(
      async (connection) => {
        attempts += 1;
        if (attempts === 1) {
          const deadlockErr = Object.assign(new Error('Deadlock found when trying to get lock'), {
            code: 'ER_LOCK_DEADLOCK',
            errno: 1213,
          });
          throw deadlockErr;
        }
        const [rows] = await connection.query<CountRow[]>('SELECT 1 AS cnt');
        return rows[0]?.cnt ?? 0;
      },
      { maxDeadlockRetries: 2 },
    );

    assert.equal(attempts, 2);
    assert.equal(retryResult, 1);
  });
});
