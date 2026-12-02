import { neon } from '@neondatabase/serverless';
import { getDatabase } from '@netlify/database';

let cachedSql = null;
let schemaReadyPromise = null;

export function getEnv(name, fallback = '') {
  if (typeof globalThis.Netlify !== 'undefined' && globalThis.Netlify?.env?.get) {
    const val = globalThis.Netlify.env.get(name);
    if (val !== undefined && val !== '') return val;
  }
  return process.env[name] || fallback;
}

export function getSqlClient() {
  if (cachedSql) return cachedSql;
  const netlifyDbUrl = getEnv('NETLIFY_DB_URL');
  if (netlifyDbUrl) {
    cachedSql = getDatabase({ connectionString: netlifyDbUrl }).sql;
    return cachedSql;
  }
  const dbUrl = getEnv('NETLIFY_DATABASE_URL');
  if (!dbUrl) {
    throw new Error('NETLIFY_DB_URL or NETLIFY_DATABASE_URL not configured');
  }
  cachedSql = neon(dbUrl);
  return cachedSql;
}

/**
 * Ensures cache and webhook idempotency tables exist idempotently.
 */
export async function ensureCartSchema(sql) {
  if (schemaReadyPromise && sql === cachedSql) {
    return schemaReadyPromise;
  }
  const run = async () => {
    await sql`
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
      )
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_cart_checkouts_product
      ON cart_checkouts (cakto_product_id)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_cart_checkouts_offer
      ON cart_checkouts (cakto_offer_id)
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS cakto_webhook_orders (
        order_id TEXT PRIMARY KEY,
        customer_email TEXT NOT NULL,
        cakto_product_id TEXT,
        item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        enrollment_status JSONB,
        ga4_sent BOOLEAN NOT NULL DEFAULT FALSE,
        processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
  };
  if (sql === cachedSql) {
    schemaReadyPromise = run().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
    return schemaReadyPromise;
  }
  return run();
}

export async function findCachedCheckout(sql, cartKey, priceCents) {
  const rows = await sql`
    SELECT cart_key, price_cents, cakto_product_id, cakto_offer_id, checkout_url, item_ids
    FROM cart_checkouts
    WHERE cart_key = ${cartKey} AND price_cents = ${priceCents}
    LIMIT 1
  `;
  return rows[0] || null;
}

export async function saveCachedCheckout(sql, record) {
  const rows = await sql`
    INSERT INTO cart_checkouts (cart_key, price_cents, cakto_product_id, cakto_offer_id, checkout_url, item_ids)
    VALUES (
      ${record.cartKey},
      ${record.priceCents},
      ${record.caktoProductId},
      ${record.caktoOfferId || null},
      ${record.checkoutUrl},
      ${JSON.stringify(record.itemIds)}::jsonb
    )
    ON CONFLICT (cart_key, price_cents)
    DO UPDATE SET checkout_url = cart_checkouts.checkout_url
    RETURNING cart_key, price_cents, cakto_product_id, cakto_offer_id, checkout_url, item_ids
  `;
  return rows[0] || record;
}

export async function findOrderItemsByProductId(sql, caktoProductId) {
  if (!caktoProductId) return [];
  const rows = await sql`
    SELECT item_ids
    FROM cart_checkouts
    WHERE cakto_product_id = ${caktoProductId}
    ORDER BY id DESC
    LIMIT 1
  `;
  if (!rows[0] || !Array.isArray(rows[0].item_ids)) return [];
  return rows[0].item_ids;
}

/**
 * Resolves the exact IR item IDs associated with a dynamic checkout offer.
 */
export async function findOrderItemsByOfferId(sql, caktoOfferId) {
  if (!caktoOfferId) return [];
  const rows = await sql`
    SELECT item_ids
    FROM cart_checkouts
    WHERE cakto_offer_id = ${caktoOfferId}
    ORDER BY id DESC
    LIMIT 1
  `;
  if (!rows[0] || !Array.isArray(rows[0].item_ids)) return [];
  return rows[0].item_ids;
}

export async function claimWebhookOrder(sql, { orderId, customerEmail, caktoProductId, itemIds }) {
  const rows = await sql`
    INSERT INTO cakto_webhook_orders (order_id, customer_email, cakto_product_id, item_ids)
    VALUES (
      ${orderId},
      ${customerEmail},
      ${caktoProductId || null},
      ${JSON.stringify(itemIds || [])}::jsonb
    )
    ON CONFLICT (order_id) DO NOTHING
    RETURNING order_id
  `;
  return rows.length > 0;
}

export async function markWebhookOrderResult(sql, orderId, { enrollmentStatus, ga4Sent }) {
  await sql`
    UPDATE cakto_webhook_orders
    SET enrollment_status = ${JSON.stringify(enrollmentStatus || [])}::jsonb,
        ga4_sent = ${Boolean(ga4Sent)},
        processed_at = NOW()
    WHERE order_id = ${orderId}
  `;
}

export async function releaseWebhookOrderClaim(sql, orderId) {
  if (!orderId) return;
  await sql`
    DELETE FROM cakto_webhook_orders
    WHERE order_id = ${orderId}
  `;
}
