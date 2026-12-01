CREATE DATABASE IF NOT EXISTS retail_pos_db
CHARACTER SET utf8mb4
COLLATE utf8mb4_unicode_ci;

USE retail_pos_db;

-- ==========================================
-- 1. Settings Table (Shop Information & Exchange Rate)
-- ==========================================
CREATE TABLE IF NOT EXISTS settings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    shop_name VARCHAR(150) NOT NULL,
    phone VARCHAR(50),
    address TEXT,
    exchange_rate DECIMAL(12, 2) NOT NULL DEFAULT 4100.00,
    receipt_footer VARCHAR(255) DEFAULT 'Thank you! Please come again.',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT chk_settings_exchange_rate CHECK (exchange_rate > 0)
) ENGINE=InnoDB;

-- ==========================================
-- 2. Users Table (Staff / System Accounts)
-- ==========================================
CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    username VARCHAR(50) NOT NULL UNIQUE,
    email VARCHAR(100) UNIQUE NULL,
    password VARCHAR(255) NOT NULL,
    role ENUM('owner', 'manager', 'cashier') NOT NULL DEFAULT 'cashier',
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    token_version INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_users_role_active (role, is_active)
) ENGINE=InnoDB;

-- ==========================================
-- 3. Refresh Tokens Table (JWT Auth Sessions)
-- ==========================================
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    token VARCHAR(500) NOT NULL UNIQUE,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_refresh_tokens_user_expires (user_id, expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ==========================================
-- 4. Password Resets Table (OTP Verification & Reset Tokens)
-- ==========================================
CREATE TABLE IF NOT EXISTS password_resets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL UNIQUE,
    otp_hash VARCHAR(255) NULL,
    reset_token_hash VARCHAR(255) NULL UNIQUE,
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL,
    verified_at DATETIME NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_password_resets_expires (expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ==========================================
-- 5. Categories Table (Product Categories)
-- ==========================================
CREATE TABLE IF NOT EXISTS categories (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ==========================================
-- 6. Suppliers Table (Vendors / Distributors)
-- ==========================================
CREATE TABLE IF NOT EXISTS suppliers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL UNIQUE,
    phone VARCHAR(50),
    address TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ==========================================
-- 7. Products Table (Inventory / Items)
-- ==========================================
CREATE TABLE IF NOT EXISTS products (
    id INT AUTO_INCREMENT PRIMARY KEY,
    category_id INT,
    barcode VARCHAR(100) UNIQUE,
    name VARCHAR(150) NOT NULL,
    cost_price DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    sell_price DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    stock_qty INT NOT NULL DEFAULT 0,
    alert_qty INT NOT NULL DEFAULT 5,
    unit VARCHAR(50) NOT NULL DEFAULT 'pcs',
    image VARCHAR(255),
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_products_name (name),
    INDEX idx_products_active_category_created (is_active, category_id, created_at),
    INDEX idx_products_active_stock (is_active, stock_qty, alert_qty),
    CONSTRAINT chk_products_non_negative CHECK (
        cost_price >= 0 AND sell_price >= 0 AND stock_qty >= 0 AND alert_qty >= 0
    ),
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ==========================================
-- 8. Customers Table (Buyers / Members)
-- ==========================================
CREATE TABLE IF NOT EXISTS customers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    phone VARCHAR(50) NULL UNIQUE,
    address TEXT,
    points INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_customers_points (points),
    INDEX idx_customers_created_at (created_at),
    CONSTRAINT chk_customers_points CHECK (points >= 0)
) ENGINE=InnoDB;

-- ==========================================
-- 9. Payment Methods Table (Cash, ABA KHQR, ACLEDA KHQR, etc.)
-- ==========================================
CREATE TABLE IF NOT EXISTS payment_methods (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(50) NOT NULL UNIQUE,
    type ENUM('cash', 'qr', 'card', 'other') NOT NULL DEFAULT 'cash',
    account_name VARCHAR(100) NULL,
    account_number VARCHAR(50) NULL,
    qr_image VARCHAR(255) NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ==========================================
-- 10. Promotions Table (Owner-Managed Promo Codes)
-- ==========================================
CREATE TABLE IF NOT EXISTS promotions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(50) NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL,
    discount_type ENUM('percent', 'fixed') NOT NULL DEFAULT 'percent',
    discount_value DECIMAL(12, 2) NOT NULL,
    min_subtotal DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    max_discount DECIMAL(12, 2) NULL,
    usage_limit INT UNSIGNED NULL,
    used_count INT UNSIGNED NOT NULL DEFAULT 0,
    starts_at DATETIME NULL,
    expires_at DATETIME NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by INT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_promotions_active_dates (is_active, starts_at, expires_at),
    CONSTRAINT chk_promotions_values CHECK (
        discount_value > 0
        AND min_subtotal >= 0
        AND (max_discount IS NULL OR max_discount > 0)
        AND (usage_limit IS NULL OR usage_limit > 0)
        AND (discount_type <> 'percent' OR discount_value <= 100)
    ),
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ==========================================
-- 11. Sales Table (Sales Invoices / POS Headers)
-- ==========================================
CREATE TABLE IF NOT EXISTS sales (
    id INT AUTO_INCREMENT PRIMARY KEY,
    invoice_no VARCHAR(50) NOT NULL UNIQUE,
    user_id INT NOT NULL,
    customer_id INT,
    payment_method_id INT NOT NULL,
    payment_ref VARCHAR(100) NULL,
    promotion_id INT NULL,
    promo_code VARCHAR(50) NULL,
    subtotal DECIMAL(12, 2) NOT NULL,
    discount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    tax DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    total_amount DECIMAL(12, 2) NOT NULL,
    paid_amount DECIMAL(12, 2) NOT NULL,
    change_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    exchange_rate DECIMAL(12, 2) NOT NULL DEFAULT 4100.00,
    points_earned INT NOT NULL DEFAULT 0,
    status ENUM('completed', 'cancelled', 'refunded') NOT NULL DEFAULT 'completed',
    note TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sales_created_at (created_at),
    INDEX idx_sales_status_created (status, created_at),
    INDEX idx_sales_customer_status (customer_id, status),
    INDEX idx_sales_payment_status_created (payment_method_id, status, created_at),
    INDEX idx_sales_user_status_created (user_id, status, created_at),
    INDEX idx_sales_promotion (promotion_id),
    CONSTRAINT chk_sales_amounts CHECK (
        subtotal >= 0 AND discount >= 0 AND tax >= 0 AND total_amount >= 0 AND paid_amount >= 0 AND change_amount >= 0 AND exchange_rate > 0 AND points_earned >= 0
    ),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods(id) ON DELETE RESTRICT,
    FOREIGN KEY (promotion_id) REFERENCES promotions(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ==========================================
-- 12. Sale Items Table (Line Items per Invoice)
-- ==========================================
CREATE TABLE IF NOT EXISTS sale_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    sale_id INT NOT NULL,
    product_id INT NOT NULL,
    qty INT NOT NULL,
    cost_price DECIMAL(12, 2) NOT NULL,
    unit_price DECIMAL(12, 2) NOT NULL,
    subtotal DECIMAL(12, 2) NOT NULL,
    CONSTRAINT chk_sale_items_values CHECK (
        qty > 0 AND cost_price >= 0 AND unit_price >= 0 AND subtotal >= 0
    ),
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ==========================================
-- 13. Purchases Table (Stock-In Headers)
-- ==========================================
CREATE TABLE IF NOT EXISTS purchases (
    id INT AUTO_INCREMENT PRIMARY KEY,
    reference_no VARCHAR(50) UNIQUE,
    supplier_id INT,
    user_id INT NOT NULL,
    total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    status ENUM('received', 'pending', 'cancelled') NOT NULL DEFAULT 'received',
    note TEXT,
    purchase_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_purchases_date (purchase_date),
    INDEX idx_purchases_status_date (status, purchase_date),
    INDEX idx_purchases_supplier_status_date (supplier_id, status, purchase_date),
    CONSTRAINT chk_purchases_total_amount CHECK (total_amount >= 0),
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ==========================================
-- 14. Purchase Items Table (Line Items per Purchase)
-- ==========================================
CREATE TABLE IF NOT EXISTS purchase_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    purchase_id INT NOT NULL,
    product_id INT NOT NULL,
    qty INT NOT NULL,
    cost_price DECIMAL(12, 2) NOT NULL,
    previous_cost_price DECIMAL(12, 2) NULL,
    subtotal DECIMAL(12, 2) NOT NULL,
    CONSTRAINT chk_purchase_items_values CHECK (
        qty > 0 AND cost_price >= 0 AND (previous_cost_price IS NULL OR previous_cost_price >= 0) AND subtotal >= 0
    ),
    FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ==========================================
-- 15. Audit Logs Table (Track Critical User Actions)
-- ==========================================
CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    action VARCHAR(50) NOT NULL,
    table_name VARCHAR(50) NOT NULL,
    record_id INT NULL,
    old_values JSON NULL,
    new_values JSON NULL,
    ip_address VARCHAR(45) NULL,
    user_agent VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_audit_user (user_id),
    INDEX idx_audit_table_record (table_name, record_id),
    INDEX idx_audit_created_at (created_at),
    INDEX idx_audit_action_created (action, created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
