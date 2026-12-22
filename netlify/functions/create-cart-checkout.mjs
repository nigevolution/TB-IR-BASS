import { getCartParentProductId, resolveServerCartQuote } from './lib/cart-catalog.mjs';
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

const syncedWebhookProducts = new Set();

const ALLOWED_TRACKING_KEYS = new Set([
  'gclid',
  'gbraid',
  'wbraid',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'sck',
  'ga_client_id',
  'ga_session_id'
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
    if (trimmed && !target.searchParams.has(key)) {
      target.searchParams.set(key, trimmed);
    }
  }
  return target.toString();
}

function buildDynamicOfferMetadata(quote) {
  const labels = quote.items.map((item) => item.nome.replace(/\s+IR$/i, ''));
  const summary = labels.join(' + ');
  const name = `Kit Personalizado TB-BASS IR (${quote.count} IRs - ${quote.discountPercent}% OFF): ${summary}`.slice(0, 255);
  return {
    parentProductId: getCartParentProductId(),
    name,
    price: quote.finalTotal
  };
}

export async function createCartCheckoutHandler(req, deps = {}) {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  let body;
  try {
    body = await req.json();
  } catch (_err) {
    return jsonResponse({ error: 'JSON inválido' }, 400);
  }

  let quote;
  try {
    quote = resolveServerCartQuote(body?.irIds, { now: deps.now });
  } catch (err) {
    return jsonResponse({ error: err.message }, 400);
  }

  if (quote.mode === 'single') {
    return jsonResponse({
      mode: quote.mode,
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
  const getToken = deps.getAccessToken || getCaktoAccessToken;
  const createOffer = deps.createOffer || deps.createProduct || createCaktoDynamicOffer;
  const syncWebhook = deps.syncWebhook || syncProductToWebhook;
  const webhookId = deps.webhookId || getEnv('CAKTO_WEBHOOK_ID', '88233');

  const sql = getSql();
  await ensureSchema(sql);

  const cached = await findCached(sql, quote.cartKey, quote.priceCents);
  if (cached?.checkout_url) {
    return jsonResponse({
      mode: 'dynamic',
      cached: true,
      discountPercent: quote.discountPercent,
      total: quote.finalTotal,
      checkoutUrl: appendTrackingParams(cached.checkout_url, body?.tracking)
    }, 200);
  }

  const rlResult = await evaluateCheckoutRateLimit(req, sql, 'checkout-brl', deps.checkRateLimit);
  if (!rlResult.allowed) {
    return new Response(JSON.stringify({ error: 'Muitas tentativas de checkout. Tente novamente em alguns minutos.' }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(rlResult.retryAfterSeconds || DEFAULT_CHECKOUT_RL_WINDOW_SECONDS)
      }
    });
  }

  const token = await getToken();
  const meta = buildDynamicOfferMetadata(quote);
  const created = await createOffer(token, meta);
  const syncKey = `${webhookId}:${created.productId}`;
  if (deps.syncWebhook || !syncedWebhookProducts.has(syncKey)) {
    await syncWebhook(token, webhookId, created.productId);
    if (!deps.syncWebhook) {
      syncedWebhookProducts.add(syncKey);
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
    cached: false,
    discountPercent: quote.discountPercent,
    total: quote.finalTotal,
    checkoutUrl: appendTrackingParams(persistedUrl, body?.tracking)
  }, 200);
}

export default async function handler(req) {
  try {
    return await createCartCheckoutHandler(req);
  } catch (err) {
    console.error('[create-cart-checkout]', err?.message || err);
    return jsonResponse({ error: 'Erro interno ao gerar checkout' }, 500);
  }
}
