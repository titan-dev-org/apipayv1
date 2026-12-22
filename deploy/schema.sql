-- Skema Database KHUSUS Layanan Pembayaran OpenPath Pay (pay.openpath.web.id)
-- PENTING: Jalankan di database PostgreSQL terpisah, BUKAN database New API.

CREATE TABLE IF NOT EXISTS topup_orders (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  amount_idr INTEGER NOT NULL CHECK (amount_idr >= 10000),
  order_id VARCHAR(100) UNIQUE NOT NULL,
  idempotency_key VARCHAR(128) UNIQUE,
  kasera_payreq_id VARCHAR(100),
  qr_string TEXT,
  checkout_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_topup_orders_email ON topup_orders (email);
CREATE INDEX IF NOT EXISTS idx_topup_orders_status ON topup_orders (status);
CREATE INDEX IF NOT EXISTS idx_topup_orders_kasera_id ON topup_orders (kasera_payreq_id);

CREATE TABLE IF NOT EXISTS topup_log (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  amount_idr INTEGER NOT NULL,
  order_id VARCHAR(100) NOT NULL,
  event_id VARCHAR(100) UNIQUE,
  status VARCHAR(20),
  ip_address VARCHAR(45),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_topup_log_order_id ON topup_log (order_id);
CREATE INDEX IF NOT EXISTS idx_topup_log_created_at ON topup_log (created_at DESC);

CREATE TABLE IF NOT EXISTS processed_webhooks (
  event_id VARCHAR(100) PRIMARY KEY,
  processed_at TIMESTAMP NOT NULL DEFAULT NOW()
);
