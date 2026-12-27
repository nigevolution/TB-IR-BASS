import { createHash } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { getDatabase } from '@netlify/database';
import pg from 'pg';
import { getEnv } from './env.mjs';
import { makeTaggedPgSql, parseLocalPgConfig, resolveDatabaseBackend } from './oracle-local-sql.mjs';

export { getEnv } from './env.mjs';

let cachedSql = null;
let cachedPool = null;
let cachedKey = null;
let schemaReadyBySql = new WeakMap();

function hashUrl(url) {
  return createHash('sha256').update(String(url)).digest('hex');
}

function resolveOraclePoolMax() {
  const parsed = Number.parseInt(getEnv('TB_ORACLE_PG_POOL_MAX', ''), 10);
  if (!Number.isFinite(parsed)) return 3;
  return Math.min(4, Math.max(1, parsed));
}

function invalidateCache(nextKey = null) {
  const prevPool = cachedPool;
  cachedSql = null;
  cachedPool = null;
  cachedKey = nextKey;
  schemaReadyBySql = new WeakMap();
  prevPool?.end?.().catch(() => {});
}

export async function closeSqlClient() {
  const prevPool = cachedPool;
  cachedSql = null;
  cachedPool = null;
  cachedKey = null;
  schemaReadyBySql = new WeakMap();
  if (prevPool && typeof prevPool.end === 'function') {
    await prevPool.end().catch(() => {});
  }
}

export function resetSchemaReadyCache(sql) {
  if (sql) {
    schemaReadyBySql.delete(sql);
    return;
  }
  schemaReadyBySql = new WeakMap();
}

export function getSqlClient({ allowLocalPg = false, backend: selectedBackend } = {}) {
  const backend = resolveDatabaseBackend(selectedBackend ?? getEnv('TB_SQL_BACKEND'));
  if (backend === 'oracle-local') {
    if (!allowLocalPg && (getEnv('TB_ORACLE_SERVICE_URL') || getEnv('NETLIFY'))) {
      invalidateCache(`${backend}:rpc-required`);
      throw new Error('oracle-local requires authenticated HTTPS RPC on Netlify; local PostgreSQL pool is only allowed inside oracle-rpc-daemon');
    }
    const rawUrl = getEnv('TB_ORACLE_PG_URL');
    const nextKey = rawUrl ? `${backend}:${hashUrl(rawUrl)}` : `${backend}:none`;
    if (cachedSql && cachedKey === nextKey) return cachedSql;
    invalidateCache(nextKey);
    const config = parseLocalPgConfig(rawUrl);
    const pool = new pg.Pool({
      ...config,
      max: resolveOraclePoolMax(),
      connectionTimeoutMillis: 3000,
      query_timeout: 6000,
      statement_timeout: 5500,
      lock_timeout: 3000,
      idle_in_transaction_session_timeout: 10000,
      idleTimeoutMillis: 10000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 5000,
      allowExitOnIdle: true
    });
    pool.on('error', (err) => {
      console.error('[oracle-local-pg] idle connection error', String(err?.code || 'connection_error').replace(/[^a-zA-Z0-9_-]/g, ''));
    });
    cachedPool = pool;
    cachedSql = makeTaggedPgSql(pool);
    cachedKey = nextKey;
    return cachedSql;
  }
  const netlifyDbUrl = getEnv('NETLIFY_DB_URL');
  const dbUrl = netlifyDbUrl || getEnv('NETLIFY_DATABASE_URL');
  if (!dbUrl) {
    invalidateCache(`${backend}:none`);
    throw new Error('NETLIFY_DB_URL or NETLIFY_DATABASE_URL not configured');
  }
  const nextKey = `${backend}:${hashUrl(dbUrl)}`;
  if (cachedSql && cachedKey === nextKey) return cachedSql;
  invalidateCache(nextKey);
  cachedSql = netlifyDbUrl
    ? getDatabase({ connectionString: netlifyDbUrl }).sql
    : neon(dbUrl);
  cachedKey = nextKey;
  return cachedSql;
}

/**
 * Ensures cache and webhook idempotency tables exist idempotently.
 */
export async function ensureCartSchema(sql) {
  const existing = schemaReadyBySql.get(sql);
  if (existing) return existing;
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
    await sql`
      CREATE TABLE IF NOT EXISTS cakto_buyer_directory (
        order_id TEXT PRIMARY KEY,
        customer_email TEXT NOT NULL,
        customer_phone TEXT,
        phone_last8 TEXT,
        customer_name TEXT,
        product_name TEXT,
        order_status TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_cakto_buyer_directory_last8
      ON cakto_buyer_directory (phone_last8)
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS checkout_rate_limits (
        bucket_key TEXT PRIMARY KEY,
        window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        request_count INTEGER NOT NULL DEFAULT 1
      )
    `;
  };
  const promise = run().catch((err) => {
    schemaReadyBySql.delete(sql);
    throw err;
  });
  schemaReadyBySql.set(sql, promise);
  return promise;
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
      AND (enrollment_status IS NULL OR COALESCE(enrollment_status->>'status', '') = 'processing')
  `;
}

export async function upsertBuyerDirectoryRecord(sql, record) {
  if (!sql || !record?.orderId) return;
  await sql`
    INSERT INTO cakto_buyer_directory (
      order_id,
      customer_email,
      customer_phone,
      phone_last8,
      customer_name,
      product_name,
      order_status,
      updated_at
    )
    VALUES (
      ${record.orderId},
      ${String(record.customerEmail || '').trim().toLowerCase()},
      ${record.customerPhone || null},
      ${record.phoneLast8 || null},
      ${record.customerName || null},
      ${record.productName || null},
      ${String(record.orderStatus || 'unknown').trim().toLowerCase()},
      NOW()
    )
    ON CONFLICT (order_id)
    DO UPDATE SET
      order_status = EXCLUDED.order_status,
      customer_phone = COALESCE(EXCLUDED.customer_phone, cakto_buyer_directory.customer_phone),
      phone_last8 = COALESCE(EXCLUDED.phone_last8, cakto_buyer_directory.phone_last8),
      customer_name = COALESCE(EXCLUDED.customer_name, cakto_buyer_directory.customer_name),
      product_name = COALESCE(EXCLUDED.product_name, cakto_buyer_directory.product_name),
      updated_at = NOW()
  `;
}
