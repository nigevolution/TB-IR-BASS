CREATE TABLE IF NOT EXISTS cart_checkouts (
  id BIGSERIAL PRIMARY KEY,
  cart_key TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  cakto_product_id TEXT NOT NULL,
  cakto_offer_id TEXT,
  checkout_url TEXT NOT NULL,
  item_ids JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cart_key, price_cents)
);

CREATE INDEX IF NOT EXISTS idx_cart_checkouts_product
  ON cart_checkouts (cakto_product_id);

CREATE TABLE IF NOT EXISTS cakto_webhook_orders (
  order_id TEXT PRIMARY KEY,
  customer_email TEXT NOT NULL,
  cakto_product_id TEXT,
  item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  enrollment_status JSONB,
  ga4_sent BOOLEAN NOT NULL DEFAULT FALSE,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
