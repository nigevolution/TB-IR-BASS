import { getUsdCartParentProductId, resolveUsdServerCartQuote } from './lib/cart-catalog-usd.mjs';
import {
  ensureCartSchema,
  findCachedCheckout,
  getEnv,
  getSqlClient,
  saveCachedCheckout
} from './lib/db.mjs';
import {
  createCaktoDynamicOffer,
  getCaktoAccessToken,
  syncProductToWebhook
} from './lib/cakto-client.mjs';
import {
  DEFAULT_CHECKOUT_RL_WINDOW_SECONDS,
  evaluateCheckoutRateLimit
} from './lib/rate-limit.mjs';

const syncedUsdWebhookProducts = new Set();

const ALLOWED_TRACKING_KEYS = new Set([
  'gclid', 'gbraid', 'wbraid',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'sck', 'ga_client_id', 'ga_session_id'
]);

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function appendTrackingParams(rawUrl, rawTracking) {
  if (!rawTracking || typeof rawTracking !== 'object') return rawUrl;
  const target = new URL(rawUrl);
  for (const [key, value] of Object.entries(rawTracking)) {
    if (!ALLOWED_TRACKING_KEYS.has(key) || typeof value !== 'string') continue;
    const trimmed = value.trim().slice(0, 200);
    if (trimmed && !target.searchParams.has(key)) target.searchParams.set(key, trimmed);
  }
  return target.toString();
}

function buildUsdDynamicOfferMetadata(quote) {
  const labels = quote.items.map((item) => item.nome.replace(/\s+IR$/i, ''));
  const name = `Custom Bundle TB-BASS IR USD (${quote.count} IRs - ${quote.discountPercent}% OFF): ${labels.join(' + ')}`.slice(0, 255);
  return {
    parentProductId: getUsdCartParentProductId(),
    name,
    price: quote.finalTotal,
    currency: 'USD'
  };
}

export async function createUsdCartCheckoutHandler(req, deps = {}) {
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  let body;
  try {
    body = await req.json();
  } catch (_err) {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  let quote;
  try {
    quote = resolveUsdServerCartQuote(body?.irIds);
  } catch (err) {
    return jsonResponse({ error: err.message }, 400);
  }

  if (quote.mode === 'single') {
    return jsonResponse({
      mode: 'single',
      currency: 'USD',
      cached: true,
      discountPercent: quote.discountPercent,
      total: quote.finalTotal,
      checkoutUrl: appendTrackingParams(quote.directCheckoutUrl, body?.tracking)
    }, 200);
  }

  const getSql = deps.getSql || getSqlClient;
  const ensureSchema = deps.ensureSchema || ensureCartSchema;
  const findCached = deps.findCached || findCachedCheckout;
  const saveCached = deps.saveCached || saveCachedCheckout;
  const createOffer = deps.createOffer || createCaktoDynamicOffer;
  const syncWebhook = deps.syncWebhook || syncProductToWebhook;
  const webhookId = deps.webhookId ?? getEnv('CAKTO_USD_WEBHOOK_ID', '');

  const clientId = deps.clientId || getEnv('CAKTO_USD_CLIENT_ID', '');
  const clientSecret = deps.clientSecret || getEnv('CAKTO_USD_CLIENT_SECRET', '');
  const getToken = deps.getAccessToken || ((fetchFn) => {
    if (!clientId || !clientSecret) {
      throw new Error('CAKTO_USD_CLIENT_ID / CAKTO_USD_CLIENT_SECRET not configured');
    }
    return getCaktoAccessToken(fetchFn, { clientId, clientSecret });
  });

  const sql = getSql();
  await ensureSchema(sql);

  const cached = await findCached(sql, quote.cartKey, quote.priceCents);
  if (cached?.checkout_url) {
    return jsonResponse({
      mode: 'dynamic',
      currency: 'USD',
      cached: true,
      discountPercent: quote.discountPercent,
      total: quote.finalTotal,
      checkoutUrl: appendTrackingParams(cached.checkout_url, body?.tracking)
    }, 200);
  }

  const rlResult = await evaluateCheckoutRateLimit(req, sql, 'checkout-usd', deps.checkRateLimit);
  if (!rlResult.allowed) {
    return new Response(JSON.stringify({ error: 'Too many checkout requests. Please try again later.' }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(rlResult.retryAfterSeconds || DEFAULT_CHECKOUT_RL_WINDOW_SECONDS)
      }
    });
  }

  const token = await getToken();
  const meta = buildUsdDynamicOfferMetadata(quote);
  const created = await createOffer(token, meta);

  if (webhookId) {
    const syncKey = `${webhookId}:${created.productId}`;
    if (deps.syncWebhook || !syncedUsdWebhookProducts.has(syncKey)) {
      await syncWebhook(token, webhookId, created.productId);
      if (!deps.syncWebhook) syncedUsdWebhookProducts.add(syncKey);
    }
  }

  const saved = await saveCached(sql, {
    cartKey: quote.cartKey,
    priceCents: quote.priceCents,
    caktoProductId: created.productId,
    caktoOfferId: created.offerId,
    checkoutUrl: created.checkoutUrl,
    itemIds: quote.itemIds
  });

  const persistedUrl = saved?.checkout_url || saved?.checkoutUrl || created.checkoutUrl;
  return jsonResponse({
    mode: 'dynamic',
    currency: 'USD',
    cached: false,
    discountPercent: quote.discountPercent,
    total: quote.finalTotal,
    checkoutUrl: appendTrackingParams(persistedUrl, body?.tracking)
  }, 200);
}

export default async function handler(req) {
  try {
    return await createUsdCartCheckoutHandler(req);
  } catch (err) {
    console.error('[create-cart-checkout-usd]', err?.message || err);
    return jsonResponse({ error: 'USD bundle checkout not configured or temporarily unavailable' }, 503);
  }
}
